import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { relative } from 'node:path';
import { getSubagentMessages, query, renameSession, type ModelInfo, type PermissionResult, type PermissionUpdate, type Query, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { clip, emit, Inbox, log, summarize, textOf, type AgentSession } from './events.ts';
import type { AgentEvent, AgentRequest, Answer, BackgroundTask, ChatItem, Image, Model, Step, SubAgent } from './protocol.ts';
import { claudeSubagents } from './subagents.ts';
import { sessionMessages } from './transcript.ts';
import { ALLOWED, bareName, Calls } from './tools.ts';

/** How a Claude process starts, from settings: the CLI, its arguments, extra environment. */
type Launch = { cwd: string; exe: string; args: string[]; env?: Record<string, string> };

function launchOptions(id: string, o: Launch) {
  return {
    cwd: o.cwd,
    pathToClaudeCodeExecutable: o.exe,
    executable: o.exe.endsWith('.js') ? (process.versions.bun ? ('bun' as const) : ('node' as const)) : undefined,
    settingSources: ['user' as const, 'project' as const, 'local' as const],
    extraArgs: extraArgs(o.args),
    // The host sets CLAUDE_CODE_ENTRYPOINT=atc unless Settings turns it off; without it the
    // SDK labels requests `sdk-ts` (#205).
    env: { ...process.env, ...o.env, CLAUDE_AGENT_SDK_CLIENT_APP: 'atc' },
    stderr: (d: string) => log(id, 'claude:', d.trimEnd()),
  };
}

const toModel = (m: ModelInfo): Model => ({
  id: m.value,
  label: m.displayName,
  description: m.description || undefined,
  resolved: m.resolvedModel,
  efforts: m.supportsEffort ? m.supportedEffortLevels : undefined,
});

/** Claude's models without a session: start the CLI, ask, stop it. Nothing is written. */
export async function claudeCatalog(id: string, o: Launch): Promise<Model[]> {
  const inbox = new Inbox<SDKUserMessage>();
  const q = query({ prompt: inbox, options: launchOptions(id, o) });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("Claude didn't list its models within 30 seconds")), 30_000)));
  try {
    return (await Promise.race([q.initializationResult(), late])).models.map(toModel);
  } finally {
    clearTimeout(timer);
    inbox.end();
    q.close();
  }
}

type Out = (ev: AgentEvent) => void;
type Block = Record<string, any>;

/** How long Send now waits for a running command to finish by itself, in ms. */
const GRACE = 2000;
const MODES = ['default', 'acceptEdits', 'plan', 'auto'];
/** How a refused call's result starts: ATC's own denial, or the CLI's. History has no other mark. */
const DECLINED = /^(The user declined this|The user doesn't want to proceed)/;
const STATUS: Record<string, Step['status']> = { pending: 'pending', in_progress: 'active', completed: 'done' };

/** The variables that change how Claude reaches the API, by name: a proxy's value can hold a password. */
export const networkNames = (env: Record<string, string | undefined>) => Object.keys(env).filter((k) => env[k] && /proxy|cert|ssl|tls|_CA$|^ANTHROPIC_BASE_URL$/i.test(k)).sort();

/** The size of each image in a message, tool results included, in KB. */
const imageSizes = (blocks: Block[]): number[] =>
  blocks.flatMap((b) => (b.type === 'image' ? [Math.round(((b.source?.data?.length ?? 0) * 3) / 4096)] : b.type === 'tool_result' && Array.isArray(b.content) ? imageSizes(b.content) : []));

/** Claude Code turns a proxy's 403 block page into `authentication_failed`, with `API Error: 403 ...`
 *  as the synthetic reply (#459). */
export const blocked403 = (error: string | undefined, status: number | null | undefined, text: string) =>
  error === 'authentication_failed' && (status === 403 || /\bAPI Error:\s*403\b/i.test(text));

/** Settings arguments as the SDK's extraArgs: `--flag value`, `--flag=value` or `--flag`. */
export function extraArgs(args: string[]): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 0) out[a.slice(2, eq)] = a.slice(eq + 1);
    else if (i + 1 < args.length && !args[i + 1].startsWith('--')) out[a.slice(2)] = args[++i];
    else out[a.slice(2)] = null;
  }
  return out;
}

/** What a user record says, if a person said it: commands become `/name args`, and the
 *  context Claude wraps in tags is dropped. */
export function promptOf(text: string): AgentEvent | null {
  const command = /<command-name>(.*?)<\/command-name>/s.exec(text);
  if (command) {
    const args = /<command-args>(.*?)<\/command-args>/s.exec(text)?.[1] ?? '';
    return { t: 'item', item: { id: '', kind: 'user', text: `${command[1]} ${args}`.trim() } };
  }
  const stdout = /<local-command-stdout>(.*?)<\/local-command-stdout>/s.exec(text);
  if (stdout) return stdout[1].trim() ? { t: 'item', item: { id: '', kind: 'notice', text: clip(stdout[1].trim()) } } : null;
  if (text.startsWith('This session is being continued from a previous conversation')) return { t: 'item', item: { id: '', kind: 'tool', tool: 'Compact', input: 'Summary of the earlier conversation', body: text, done: true } };
  if (text.startsWith('[Request interrupted')) return { t: 'item', item: { id: '', kind: 'notice', text: 'Interrupted' } };
  // A skill's body arrives as a user message; history leaves it out (#256).
  if (!text.trim() || text.trimStart().startsWith('<') || text.startsWith('Caveat:') || text.startsWith('[SYSTEM NOTIFICATION') || text.startsWith('Base directory for this skill:')) return null;
  return { t: 'item', item: { id: '', kind: 'user', text } };
}

/** A transcript as chat history. It has no turn ends, so each prompt's work gets one, timed
 *  from the records. Time after a finished reply is waiting (a background task), not work. */
export function timedHistory<M extends { type: string; message?: unknown }>(messages: M[], read: (m: M, out: Out) => void): AgentEvent[] {
  const history: AgentEvent[] = [];
  let last = 0;
  let finished = 0;
  let ms = 0;
  let worked = false;
  let rested = true;
  const end = () => {
    if (worked && ms) history.push({ t: 'item', item: { id: `turn:${history.length}`, kind: 'turn', at: finished, durationMs: ms } });
    ms = 0;
    worked = false;
  };
  for (const m of messages) {
    const at = Date.parse((m as { timestamp?: string }).timestamp ?? '') || 0;
    const events: AgentEvent[] = [];
    read(m, (ev) => events.push(ev));
    const prompt = events.find((ev) => ev.t === 'item' && ev.item.kind === 'user');
    if (prompt?.t === 'item') {
      end();
      if (at) prompt.item.at = at;
    } else if (at && last && !rested) ms += Math.max(0, at - last);
    history.push(...events);
    if (at) last = at;
    // A record that shows nothing, after the reply, is not when the turn finished.
    if (events.length) finished = last;
    if (m.type === 'assistant') worked = true;
    rested = m.type === 'assistant' && (m.message as { stop_reason?: string } | undefined)?.stop_reason === 'end_turn';
  }
  end();
  return history;
}

/** One Claude Code session through the Agent SDK: the same CLI, settings, hooks, skills
 *  and session files as in a terminal, without the TUI. */
export class Claude implements AgentSession {
  private id: string;
  private o: Launch & { resume?: string; model?: string; effort?: string; subagents?: boolean; suggestions?: boolean; tools?: boolean };
  private inbox!: Inbox<SDKUserMessage>;
  private q?: Query;
  private session = '';
  /** The chain entry before each prompt, where a rewind resumes; null for the first. */
  private before = new Map<string, string | null>();
  private last: string | null = null;
  /** Claude's task list by task number, and TaskCreate calls waiting for their number. */
  private tasks = new Map<string, Step>();
  private creating = new Map<string, string>();
  private waiting = new Map<string, (a: Answer) => void>();
  /** Content blocks seen per assistant message, so a block matches the stream that drew it. */
  private blocks = new Map<string, number>();
  /** The message streaming now, per subagent (null is the main thread). */
  private streaming = new Map<string | null, string>();
  private bg = new Map<string, BackgroundTask>();
  /** The main thread's calls without a result yet. */
  private running = new Set<string>();
  private n = 0;
  /** The CLI ran and was stopped for being idle, so the next one resumes this session. */
  private slept = false;
  /** A wakeup or cron the agent set lives in its CLI, which then must not be stopped. */
  private scheduled = false;
  /** "Allow for session" answers, which a new CLI would not know. */
  private allowed: string[] = [];
  private dirs: string[] = [];
  /** The end of the CLI's stderr, for the error when it fails. */
  private stderr = '';
  /** The plan limit refused this turn, and when that limit resets. */
  private refused = false;
  private resetsAt?: number;
  private closing = false;
  /** The current query's loop has finished and said exit. */
  private ended = false;
  private rewinding = false;
  /** The permission mode now, and the one an approved plan returns to. */
  private current = 'default';
  private beforePlan = 'default';
  /** The CLI's cost so far: its results carry the running total, not the turn's. */
  private spent = 0;

  /** The context size picked for this chat, for the next CLI process too. */
  private tokens: number | null = null;

  /** For the log: Claude Code's version, the size in KB of each image in the conversation, and
   *  how many came before each prompt. */
  private version = '';
  private images: number[] = [];
  /** The prompt each image came with, so a blocked turn can rewind past it. */
  private imageAt: string[] = [];
  /** The prompt now running, which a tool result's images belong to. */
  private prompt: string | null = null;
  /** The conversation was compacted, so a rewind can't go back past it. */
  private compacted = false;
  /** A 403 block was reported for this turn, so its result stays quiet. */
  private blocked = false;
  private imagesBefore = new Map<string, number>();

  constructor(id: string, o: Launch & { resume?: string; model?: string; effort?: string; subagents?: boolean; suggestions?: boolean; tools?: boolean }) {
    this.id = id;
    this.o = { ...o };
    this.session = o.resume ?? '';
    this.start(o).catch((e) => this.live({ t: 'exit', message: String(e?.message ?? e) }));
  }

  /** A query on a fresh inbox. A rewind opens a new one at `at` and keeps the mode. */
  private open(resume?: string, at?: string, mode?: string) {
    this.inbox = new Inbox<SDKUserMessage>();
    // Background tasks and the running cost belong to the CLI process; a new one starts with none.
    this.bg.clear();
    this.spent = 0;
    this.live({ t: 'background', tasks: [] });
    return query({
      prompt: this.inbox,
      options: {
        ...launchOptions(this.id, this.o),
        resume: resume || undefined,
        resumeSessionAt: at,
        permissionMode: mode as never,
        model: this.o.model || undefined,
        effort: (this.o.effort || undefined) as never,
        ...(this.tokens ? { settings: { autoCompactWindow: this.tokens } } : {}),
        systemPrompt: { type: 'preset', preset: 'claude_code' },
        includePartialMessages: true,
        forwardSubagentText: !!this.o.subagents,
        promptSuggestions: !!this.o.suggestions,
        enableFileCheckpointing: true,
        // The CLI leaves its task list out of SDK sessions; this puts it back.
        allowedTools: ['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', ...(this.o.tools ? ALLOWED : []), ...this.allowed],
        ...(this.o.tools ? { mcpServers: { atc: this.calls.claude() } } : {}),
        additionalDirectories: this.dirs,
        // As the SDK starts it, but it says which process it is.
        spawnClaudeCodeProcess: (s) => {
          const p = spawn(s.command, s.args, { cwd: s.cwd, env: s.env as NodeJS.ProcessEnv, signal: s.signal, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
          this.stderr = '';
          log(this.id, 'claude process', p.pid, 'network variables:', networkNames(s.env));
          p.stderr.on('data', (d) => {
            this.stderr = (this.stderr + d).slice(-2000);
            log(this.id, 'claude:', String(d).trimEnd());
          });
          p.on('exit', (code, signal) => log(this.id, 'claude process', p.pid, 'ended:', code ?? signal));
          p.on('error', (e) => log(this.id, 'claude process:', String(e)));
          if (p.pid) this.live({ t: 'process', pid: p.pid });
          return p;
        },
        canUseTool: (tool, input, { signal, suggestions, toolUseID }) => this.ask(tool, input, suggestions, signal, toolUseID),
      },
    });
  }

  get cwd() {
    return this.o.cwd;
  }

  private live: Out = (ev) => emit(this.id, ev);
  readonly calls = new Calls((ev) => this.live(ev));

  private task(b: Block, out: Out) {
    const input = b.input ?? {};
    if (b.name === 'TaskCreate') return void this.creating.set(b.id, String(input.subject ?? ''));
    if (b.name === 'TodoWrite') {
      this.tasks = new Map((input.todos ?? []).map((t: Block, i: number) => [String(i), { text: String(t.content), status: STATUS[t.status] ?? 'pending' }]));
    } else if (b.name === 'TaskUpdate') {
      const t = this.tasks.get(String(input.taskId));
      if (!t) return;
      if (input.status === 'deleted') this.tasks.delete(String(input.taskId));
      else Object.assign(t, input.subject ? { text: String(input.subject) } : {}, STATUS[input.status] ? { status: STATUS[input.status] } : {});
    } else return;
    out({ t: 'plan', steps: [...this.tasks.values()] });
  }

  private async start(o: { cwd: string; resume?: string; effort?: string }) {
    if (o.resume) {
      let history: AgentEvent[] = [];
      try {
        history = timedHistory(await sessionMessages(o.resume, o.cwd), (m, out) => this.handle(m as unknown as SDKMessage, out));
      } catch (e) {
        log(this.id, 'history:', String(e));
      }
      this.live({ t: 'history', events: history });
      this.live({ t: 'session', id: o.resume });
    }
    // A resumed tab is often only read. Its history comes from disk, and the CLI, which
    // holds about 370 MB, starts when there is something to send.
    // A mode, model or effort change during the history load may have started it already.
    if (!o.resume) this.wake();
    else if (!this.q) this.live({ t: 'dormant' });
  }

  /** Start the CLI, once. */
  wake(): Query | undefined {
    if (this.q || this.closing) return this.q;
    const q = (this.q = this.slept ? this.open(this.last ? this.session : undefined, undefined, this.current) : this.open(this.o.resume));
    void q
      .initializationResult()
      .then((init) =>
        this.live({
          t: 'ready',
          commands: init.commands.map((c) => ({ name: `/${c.name}`, description: c.description, hint: c.argumentHint || undefined })),
          models: init.models.map(toModel),
          model: this.o.model || undefined,
          mode: (init as { current_permission_mode?: string }).current_permission_mode,
          modes: MODES,
          effort: this.o.effort || null,
        }),
      )
      // A session that fails to start says so in its exit.
      .catch((e) => log(this.id, 'initialize:', String(e?.message ?? e)));
    void this.run(q);
    return q;
  }

  /** Stop the CLI, which holds about 370 MB; the next message resumes the session (#422). */
  sleep() {
    const q = this.q;
    if (!q || this.ended || this.closing || this.rewinding || this.scheduled || this.waiting.size || this.bg.size || this.running.size) return;
    this.q = undefined;
    this.slept = true;
    this.inbox.end();
    q.close();
    this.live({ t: 'dormant' });
  }

  /** Only the current query speaks: one a rewind replaced, or `sleep` stopped, ends quietly. */
  private async run(q: Query) {
    try {
      for await (const m of q) if (q === this.q) this.handle(m, this.live);
      if (q === this.q) this.live({ t: 'exit' });
    } catch (e) {
      if (q === this.q) this.live({ t: 'exit', message: this.closing ? undefined : [String((e as Error)?.message ?? e), this.stderr.trim()].filter(Boolean).join('\n') });
    }
    if (q === this.q) this.ended = true;
  }

  private chain(uuid: string | undefined, parent: string | null, prompt = false) {
    if (!uuid || parent) return;
    if (prompt) {
      this.before.set(uuid, this.last);
      this.imagesBefore.set(uuid, this.images.length);
      this.prompt = uuid;
    }
    this.last = uuid;
  }

  private addImages(blocks: Block[], prompt = this.prompt ?? '') {
    const sizes = imageSizes(blocks);
    this.images.push(...sizes);
    this.imageAt.push(...sizes.map(() => prompt));
  }

  private clearImages() {
    this.images = [];
    this.imageAt = [];
  }

  /** The message a proxy's 403 block is shown as, with a rewind past the last image when there is one. */
  private blockNotice(id: string): ChatItem {
    let to: string | undefined;
    for (let i = this.imageAt.length - 1; i >= 0; i--) {
      if (this.imageAt[i] && this.before.has(this.imageAt[i])) {
        to = this.imageAt[i];
        break;
      }
    }
    const text = [
      'Your company network blocked this message (HTTP 403).',
      'Your sign-in still works. A company proxy blocks uploads such as attached images and files; ask IT to allow uploads to api.anthropic.com.',
      ...(to ? ['Rewind to before the last image, or start a new chat without attachments.'] : this.compacted ? ["Rewind can't go back past a compaction, so start a new chat instead."] : ['Try again without attachments, or start a new chat.']),
    ].join('\n');
    return { id, kind: 'notice', text, error: true, ...(to ? { rewindTo: to } : {}) };
  }

  private handle(m: SDKMessage, out: Out) {
    const parent = 'parent_tool_use_id' in m ? (m.parent_tool_use_id ?? null) : null;
    switch (m.type) {
      case 'system':
        if (m.subtype === 'init') {
          this.session = m.session_id;
          if (m.claude_code_version !== this.version) log(this.id, 'Claude Code', (this.version = m.claude_code_version));
          out({ t: 'session', id: m.session_id });
          out({ t: 'model', model: m.model });
          this.current = m.permissionMode;
          out({ t: 'mode', mode: m.permissionMode });
        } else if (m.subtype === 'compact_boundary') {
          this.clearImages();
          this.compacted = true;
          out({ t: 'item', item: { id: m.uuid, kind: 'notice', text: 'Conversation compacted' } });
        } else if (m.subtype === 'api_retry') log(this.id, 'API retry', m.attempt, 'of', m.max_retries, { status: m.error_status, error: m.error, noResponse: m.no_response }), out({ t: 'item', item: { id: m.uuid, kind: 'notice', text: `API error, retrying (attempt ${m.attempt} of ${m.max_retries})` } });
        else if (m.subtype === 'local_command_output') out({ t: 'item', item: { id: m.uuid, kind: 'notice', text: clip(m.content) } });
        else if (m.subtype === 'background_tasks_changed') {
          const was = this.bg;
          this.bg = new Map(m.tasks.filter((t) => !t.ambient).map((t) => [t.task_id, was.get(t.task_id) ?? { id: t.task_id, kind: t.task_type, description: t.description, since: Date.now() }]));
          out({ t: 'background', tasks: [...this.bg.values()] });
        } else if (m.subtype === 'task_progress' && this.bg.has(m.task_id)) {
          Object.assign(this.bg.get(m.task_id)!, { tool: m.last_tool_name, tools: m.usage.tool_uses, summary: m.summary });
          out({ t: 'background', tasks: [...this.bg.values()] });
        }
        if ((m.subtype === 'task_progress' || m.subtype === 'task_notification') && m.tool_use_id && m.usage) {
          out({ t: 'item', item: { id: m.tool_use_id, kind: 'tool', agentTokens: m.usage.total_tokens, agentMs: m.usage.duration_ms } });
        }
        return;
      case 'stream_event': {
        const e = m.event as Block;
        if (e.type === 'message_start') {
          this.streaming.set(parent, e.message.id);
          if (!parent) out({ t: 'working', on: true });
        }
        else if (e.type === 'content_block_start') {
          const b = e.content_block;
          const id = `${this.streaming.get(parent)}:${e.index}`;
          if (b.type === 'text' || b.type === 'thinking') out({ t: 'item', item: { id, kind: b.type === 'text' ? 'assistant' : 'thinking', text: '', parent } });
          else if (b.type === 'tool_use' || b.type === 'server_tool_use') out({ t: 'item', item: { id: b.id, kind: 'tool', tool: bareName(b.name), input: '', parent } });
        } else if (e.type === 'content_block_delta') {
          const id = `${this.streaming.get(parent)}:${e.index}`;
          if (e.delta.type === 'text_delta') out({ t: 'delta', id, kind: 'assistant', text: e.delta.text, parent });
          else if (e.delta.type === 'thinking_delta') out({ t: 'delta', id, kind: 'thinking', text: e.delta.thinking, parent });
        }
        return;
      }
      case 'assistant': {
        const mid = m.message.id;
        const synthetic = m.message.model === '<synthetic>';
        const raw = synthetic ? textOf(m.message.content) : '';
        const blocked = !parent && blocked403(m.error, (m as { api_error_status?: number | null }).api_error_status, raw);
        if (m.error && out === this.live) {
          // Only the CLI's own words: a reply cut short also has an error.
          const text = synthetic ? raw.replace(/\/\/[^/\s@]+@/g, '//').slice(0, 1000) : undefined;
          log(this.id, 'API error:', { error: m.error, text, request: m.request_id, subagent: !!parent, imagesKB: this.images });
        }
        if (blocked) {
          if (out === this.live) this.blocked = true;
          out({ t: 'item', item: this.blockNotice(m.uuid) });
          this.chain(m.uuid, parent);
          return;
        }
        for (const b of m.message.content as Block[]) {
          const k = this.blocks.get(mid) ?? 0;
          this.blocks.set(mid, k + 1);
          const id = `${mid}:${k}`;
          if (b.type === 'text') out({ t: 'item', item: { id, kind: 'assistant', text: b.text, parent } });
          else if (b.type === 'thinking' && b.thinking) out({ t: 'item', item: { id, kind: 'thinking', text: b.thinking, parent } });
          // How a subagent gives its report to the agent that started it.
          else if (b.name === 'SubagentHandback') out({ t: 'item', item: { id: b.id, kind: 'assistant', text: String(b.input?.message ?? ''), parent } });
          else if (b.type === 'tool_use' || b.type === 'server_tool_use') {
            out({ t: 'item', item: { id: b.id, kind: 'tool', tool: bareName(b.name), ...summarize(bareName(b.name), b.input ?? {}), parent } });
            if (/^(CronCreate|ScheduleWakeup)$/.test(b.name) && out === this.live) this.scheduled = true;
            if (!parent) {
              this.running.add(b.id);
              this.task(b, out);
            }
          }
        }
        if (m.error === 'rate_limit' && !parent) this.refused = true;
        if (m.error) out({ t: 'item', item: { id: m.uuid, kind: 'notice', text: `API error: ${m.error}` } });
        if (parent && m.message.model) out({ t: 'item', item: { id: parent, kind: 'tool', agentModel: m.message.model } });
        this.chain(m.uuid, parent);
        return;
      }
      case 'user': {
        const content = m.message.content;
        if (typeof content === 'string') {
          const ev = promptOf(content);
          if (ev?.t === 'item') out({ t: 'item', item: { ...ev.item, id: m.uuid ?? `u${++this.n}`, parent } });
          // A resumed session has nothing from before its summary to rewind to.
          if (ev?.t === 'item' && ev.item.tool === 'Compact' && out !== this.live) {
            this.before.clear();
            this.clearImages();
            this.compacted = true;
          }
          this.chain(m.uuid, parent, ev?.t === 'item' && ev.item.kind === 'user');
          return;
        }
        const blocks = content as Block[];
        for (const b of blocks) {
          if (b.type !== 'tool_result') continue;
          this.running.delete(b.tool_use_id);
          out({ t: 'result', id: b.tool_use_id, output: clip(textOf(b.content)), error: !!b.is_error, declined: this.denied.has(b.tool_use_id) || DECLINED.test(textOf(b.content)) || undefined });
          const subject = this.creating.get(b.tool_use_id);
          const n = subject !== undefined && /Task #(\d+) created/.exec(textOf(b.content));
          if (n) {
            this.tasks.set(n[1], { text: subject, status: 'pending' });
            out({ t: 'plan', steps: [...this.tasks.values()] });
          }
        }
        // A prompt with pictures: its text blocks and image blocks are one message.
        const images = blocks.filter((b) => b.type === 'image' && b.source?.type === 'base64').map((b) => `data:${b.source.media_type};base64,${b.source.data}`);
        const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
        const ev = text ? promptOf(text) : images.length ? { t: 'item' as const, item: { id: '', kind: 'user' as const, text: '' } } : null;
        if (ev?.t === 'item') out({ t: 'item', item: { ...ev.item, id: m.uuid ?? `u${++this.n}`, parent, ...(images.length && ev.item.kind === 'user' ? { images } : {}) } });
        this.chain(m.uuid, parent, ev?.t === 'item' && ev.item.kind === 'user');
        if (!parent) this.addImages(blocks);
        return;
      }
      case 'rate_limit_event':
        if (m.rate_limit_info.status === 'rejected') this.resetsAt = m.rate_limit_info.resetsAt;
        return;
      case 'prompt_suggestion':
        out({ t: 'suggestion', text: m.suggestion });
        return;
      case 'result':
        this.running.clear();
        out({ t: 'working', on: false });
        if (m.num_turns) {
          const u = m.usage;
          const tokens = { input: u.input_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, output: u.output_tokens };
          out({ t: 'item', item: { id: m.uuid, kind: 'turn', durationMs: m.duration_ms, costUsd: m.total_cost_usd - this.spent, tokens } });
        }
        this.spent = m.total_cost_usd;
        if (m.subtype !== 'success') {
          log(this.id, 'turn failed:', m.subtype, m.errors);
          if (!this.blocked) out({ t: 'item', item: { id: `${m.uuid}:e`, kind: 'notice', text: m.errors.join('\n') || m.subtype } });
        }
        this.blocked = false;
        if (this.refused) out({ t: 'limited', resetsAt: this.resetsAt && this.resetsAt * 1000 });
        this.refused = false;
        this.resetsAt = undefined;
        return;
      case 'tool_progress':
        out({ t: 'progress', id: m.tool_use_id, seconds: m.elapsed_time_seconds });
        return;
    }
  }

  /** Calls the user said no to, so their results read as declined, not failed. */
  private denied = new Set<string>();

  private async ask(tool: string, input: Record<string, unknown>, suggestions: PermissionUpdate[] | undefined, signal: AbortSignal, call: string): Promise<PermissionResult> {
    const id = `r${++this.n}`;
    const kind = tool === 'AskUserQuestion' ? 'question' : tool === 'ExitPlanMode' ? 'plan' : 'permission';
    const asked = Array.isArray(input.questions) ? (input.questions as Block[]) : [];
    const request: AgentRequest = {
      id,
      kind,
      tool,
      ...summarize(tool, input),
      ...(kind === 'plan' ? { body: String(input.plan ?? '') } : {}),
      ...(kind === 'question'
        ? { questions: asked.map((q) => ({ id: q.question, question: q.question, header: q.header, multi: !!q.multiSelect, options: q.options ?? [] })) }
        : {}),
      always: !!suggestions?.length,
      project: !!suggestions?.length,
    };
    this.live({ t: 'request', request });
    const answer = await new Promise<Answer>((resolve) => {
      this.waiting.set(id, resolve);
      signal.addEventListener('abort', () => resolve({ allow: false, message: 'Cancelled' }));
    });
    this.waiting.delete(id);
    this.live({ t: 'resolved', id });
    if (!answer.allow) {
      this.denied.add(call);
      return { behavior: 'deny', message: answer.message ? `The user declined this: ${answer.message}` : 'The user declined this.' };
    }
    if (kind === 'question') {
      const answers = Object.fromEntries(Object.entries(answer.answers ?? {}).map(([q, labels]) => [q, labels.join(', ')]));
      return { behavior: 'allow', updatedInput: { ...input, answers } };
    }
    // An approved plan ends plan mode, back to the mode before it; the CLI says nothing.
    if (kind === 'plan') this.live({ t: 'mode', mode: this.beforePlan });
    const rules = answer.project ? suggestions?.map((s) => ({ ...s, destination: 'localSettings' as const })) : answer.always ? suggestions : undefined;
    if (rules && !answer.project) this.remember(rules);
    return { behavior: 'allow', updatedInput: input, ...(rules ? { updatedPermissions: rules } : {}) };
  }

  private remember(updates: PermissionUpdate[]) {
    for (const u of updates) {
      if (u.type === 'addRules' && u.behavior === 'allow') this.allowed.push(...u.rules.map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName)));
      else if (u.type === 'addDirectories') this.dirs.push(...u.directories);
    }
  }

  send(text: string, images: Image[] = [], priority?: 'next') {
    // `/clear` starts the CLI on a fresh conversation; the view starts over with it.
    if (text.trim() === '/clear') {
      this.clearImages();
      this.compacted = false;
      this.live({ t: 'clear' });
    }
    const uuid = randomUUID();
    this.chain(uuid, null, !priority);
    this.live({ t: 'item', item: { id: uuid, kind: 'user', text, ...(images.length ? { sentImages: images.length } : {}) } });
    this.live({ t: 'working', on: true });
    try {
      this.wake();
    } catch (e) {
      this.live({ t: 'working', on: false });
      return this.live({ t: 'error', message: String((e as Error)?.message ?? e) });
    }
    const content = images.length
      ? [...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } })), ...(text ? [{ type: 'text', text }] : [])]
      : text;
    if (images.length) this.addImages(content as Block[], uuid);
    this.inbox.push({ type: 'user', uuid, message: { role: 'user', content }, parent_tool_use_id: null, session_id: '', ...(priority ? { priority } : {}) } as SDKUserMessage);
    if (priority) this.unblock();
  }

  /** Send now: the message lands at the next step, which a long command or subagent holds up,
   *  so those still running after a moment go to the background, as Ctrl+B does (#411). */
  private unblock() {
    const q = this.q;
    const held = [...this.running];
    setTimeout(() => {
      if (q !== this.q || this.closing) return;
      for (const call of held) if (this.running.has(call)) void q?.backgroundTasks(call).catch((e) => log(this.id, 'background:', String(e?.message ?? e)));
    }, GRACE);
  }

  /** Files go back to how they were before prompt `to`, as Esc Esc does, then the session
   *  resumes at the entry before it, so it and everything after drop out. */
  async rewind(to: string) {
    if (!this.before.has(to)) return this.live({ t: 'error', message: "Can't rewind to that message" });
    const q = this.wake();
    if (!q || this.rewinding) return;
    this.rewinding = true;
    // Working, so the page holds messages until the new query takes them.
    this.live({ t: 'working', on: true });
    try {
      await q.initializationResult();
      // Only a dry run lists the files.
      const preview = await q.rewindFiles(to, { dryRun: true });
      const r = preview.canRewind ? await q.rewindFiles(to) : preview;
      if (!r.canRewind) throw new Error(r.error ?? "its files can't be restored");
      if (!this.closing) this.restart(to, (preview.filesChanged ?? []).map((f) => relative(this.o.cwd, f) || f).join(', '));
    } catch (e) {
      if (!this.closing) this.live({ t: 'error', message: `Can't rewind: ${(e as Error)?.message ?? e}` });
    } finally {
      this.rewinding = false;
      if (!this.closing) this.live({ t: 'working', on: false });
    }
  }

  /** The conversation resumes at the entry before prompt `to`. */
  private restart(to: string, files: string) {
    const old = this.q!;
    const oldInbox = this.inbox;
    const at = this.before.get(to) ?? undefined;
    this.q = this.open(at && this.session, at, this.current);
    for (const resolve of this.waiting.values()) resolve({ allow: false, message: 'Rewound' });
    oldInbox.end();
    old.close();
    void this.run(this.q);
    this.last = at ?? null;
    const kept = Math.min(this.images.length, this.imagesBefore.get(to) ?? 0);
    this.images.length = kept;
    this.imageAt.length = Math.min(this.imageAt.length, kept);
    this.prompt = null;
    this.blocked = false;
    this.live({ t: 'rewound', to });
    this.live({ t: 'item', item: { id: `rw${++this.n}`, kind: 'notice', text: files ? `Rewound. Restored ${files}` : 'Rewound. No files had changed since then' } });
  }

  answer(request: string, a: Answer) {
    this.waiting.get(request)?.(a);
  }

  interrupt() {
    void this.q?.interrupt().catch((e) => log(this.id, 'interrupt:', String(e)));
  }

  /** A side question (/btw, as in Claude Code): answered from the conversation so far,
   *  even mid-turn, without joining it. `askSideQuestion` is on the query but not yet in
   *  the SDK's types. */
  btw(question: string) {
    this.live({ t: 'btw', question });
    const q = this.wake() as (Query & { askSideQuestion?: (q: string) => Promise<{ response: string } | null> }) | undefined;
    if (!q?.askSideQuestion) return this.live({ t: 'btw', question, error: 'This Claude Agent SDK has no side questions' });
    q.askSideQuestion(question).then(
      (r) => this.live({ t: 'btw', question, answer: r?.response || 'No answer' }),
      (e) => this.live({ t: 'btw', question, error: String(e?.message ?? e) }),
    );
  }

  stopTask(task: string) {
    void this.q?.stopTask(task).catch((e) => this.live({ t: 'error', message: `Can't stop the task: ${e?.message ?? e}` }));
  }

  subagents(): Promise<SubAgent[]> {
    return this.session ? claudeSubagents(this.session, new Set([...this.bg.keys(), ...this.running])) : Promise.resolve([]);
  }

  /** A subagent's conversation, from its own transcript. */
  async agentChat(agent: string): Promise<AgentEvent[]> {
    const messages = await getSubagentMessages(this.session, agent);
    // As its messages come in while it runs: `parent` keeps them out of this chat's own
    // state, and the block numbers start over.
    const blocks = this.blocks;
    this.blocks = new Map();
    try {
      return timedHistory(messages, (m, out) =>
        this.handle({ ...m, parent_tool_use_id: agent } as unknown as SDKMessage, (ev) => {
          if (ev.t === 'item' && ev.item.id === agent) return;
          out(ev.t === 'item' ? { t: 'item', item: { ...ev.item, parent: null } } : ev);
        }),
      );
    } finally {
      this.blocks = blocks;
    }
  }

  mode(mode: string) {
    void this.wake()
      ?.setPermissionMode(mode as never)
      .then(() => {
        if (mode === 'plan' && this.current !== 'plan') this.beforePlan = this.current;
        this.current = mode;
        this.live({ t: 'mode', mode });
      })
      .catch((e) => this.live({ t: 'error', message: `Can't switch to ${mode}: ${e?.message ?? e}` }));
  }

  window(tokens: number | null) {
    // The CLI reads it only as it starts, so the next message starts it again.
    this.sleep();
    if (this.q && !this.ended) return this.live({ t: 'error', message: "Can't change the context window while something runs in this chat" });
    this.tokens = tokens;
    this.live({ t: 'window', tokens });
  }

  effort(effort: string | null) {
    void this.wake()
      ?.applyFlagSettings({ effortLevel: effort as never })
      .then(() => ((this.o.effort = effort ?? undefined), this.live({ t: 'effort', effort })))
      .catch((e) => this.live({ t: 'error', message: `Can't set effort to ${effort}: ${e?.message ?? e}` }));
  }

  rename(title: string) {
    if (this.session) void renameSession(this.session, title, { dir: this.o.cwd }).catch((e) => this.live({ t: 'error', message: `Can't rename: ${e?.message ?? e}` }));
  }

  model(model: string) {
    void this.wake()
      ?.setModel(model)
      .then(() => ((this.o.model = model), this.live({ t: 'model', model })))
      .catch((e) => this.live({ t: 'error', message: `Can't switch to ${model}: ${e?.message ?? e}` }));
  }

  close() {
    this.closing = true;
    for (const resolve of this.waiting.values()) resolve({ allow: false, message: 'Session closed' });
    // A session that never started, or whose CLI already ended, has nothing left to say exit.
    if (!this.q || this.ended) return this.live({ t: 'exit' });
    this.inbox.end();
    this.q.close();
  }
}
