import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { OpenCode, type OpenCodeClient } from '@opencode/client';
import { Service } from '@opencode/client/service';
import { mint } from './ids.ts';
import { clip, emit, firstLine, log, summarize, textOf, type AgentSession, type Launch } from './events.ts';
import { list, manage, runCli } from './manage.ts';
import type { AgentEvent, Answer, BackgroundTask, ChatItem, Command, Image, Model, Question, SubAgent, Tokens } from './protocol.ts';
import { bareName, Calls, serveTools } from './tools.ts';

type Obj = Record<string, any>;
type Open = Launch & { resume?: string; model?: string; effort?: string; tools?: boolean; chat?: boolean };

/** OpenCode's tools under the names the chat knows. */
const TOOLS: Record<string, string> = { shell: 'Shell', edit: 'Edit', patch: 'Edit', apply_patch: 'Edit', write: 'Write', read: 'Read', glob: 'Glob', grep: 'Grep', webfetch: 'WebFetch', websearch: 'WebSearch', subagent: 'Agent', question: 'Question', skill: 'Skill' };
const toolName = (name: string) => TOOLS[name] ?? bareName(name);

const rejected = (e: Obj | undefined) => e?.type === 'permission.rejected' || undefined;

/** A call as a chat item, from the live events and from history alike. */
export function toolItem(id: string, name: string, state: Obj): ChatItem {
  const tool = toolName(name);
  const i: Obj = state.input ?? {};
  const input = tool === 'Edit' || tool === 'Write' || tool === 'Read' ? { ...i, file_path: i.path, old_string: i.oldString, new_string: i.newString } : tool === 'Question' ? { question: i.questions?.[0]?.question } : i;
  const files: Obj[] = tool === 'Edit' ? (state.metadata?.files ?? []).filter((f: Obj) => f.patch) : [];
  const said = summarize(tool, input);
  return {
    id,
    kind: 'tool',
    tool,
    input: said.input || files.map((f) => f.path ?? f.file).join(', '),
    body: files.length ? clip(files.map((f) => f.patch).join('\n')) : said.body,
    output: clip(state.error?.message ?? textOf(state.content)),
    done: state.status === 'completed' || state.status === 'error',
    error: state.status === 'error' || (tool === 'Shell' && !!state.metadata?.exit),
    declined: rejected(state.error),
    ...(tool === 'Agent' ? { agentId: state.metadata?.sessionID } : {}),
  };
}

const none = (): Tokens => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
const add = (a: Tokens, t: Obj | undefined): Tokens => (t ? { input: a.input + t.input, cacheRead: a.cacheRead + (t.cache?.read ?? 0), cacheWrite: a.cacheWrite + (t.cache?.write ?? 0), output: a.output + t.output + (t.reasoning ?? 0) } : a);
/** The other files sent with a message. One named in its text with `@` already shows there. */
const papers = (files: Obj[] | undefined) => (files ?? []).filter((f) => !f.mention && !f.mime?.startsWith('image/')).map((f) => f.name ?? 'File');
const pictures = (files: Obj[] | undefined) => (files ?? []).filter((f) => f.data && f.mime?.startsWith('image/')).map((f) => `data:${f.mime};base64,${f.data}`);

/** A command the user ran with `!`, from the live event and from history. */
const shellItem = (id: string, command: string, status: string, exit?: unknown, output = ''): ChatItem =>
  toolItem(id, 'shell', { input: { command }, metadata: { exit }, ...(status === 'killed' || status === 'timeout' ? { status: 'error', error: { message: status === 'killed' ? 'Stopped' : 'Timed out' } } : { status: status === 'running' ? 'running' : 'completed', content: output }) });

/** A prompt an automation sent, which the user didn't type. */
const automated = (id: string, m: Obj): ChatItem | null => (m.metadata?.source === 'automation' ? { id, kind: 'message', from: `Automation: ${m.metadata.automation?.name ?? ''}`, text: m.text } : null);

const MAX_MENTION = 1 << 20;
/** The project's files and folders a message names with `@`, to send with it: @src/a.ts, or
 *  @src/a.ts#20-45 for some of its lines. A name may hold spaces, so the longest that exists wins. */
export async function mentioned(text: string, cwd: string): Promise<Obj[]> {
  const out: Obj[] = [];
  for (const m of text.matchAll(/(?<!\S)@(\S[^\n@]*)/g)) {
    const parts = m[1].split(' ').slice(0, 8);
    next: for (let n = parts.length; n; n--) {
      const whole = parts.slice(0, n).join(' ');
      // Windows would find `a.ts` under `a.ts ` and `a.ts.` too.
      if (!parts[n - 1]) continue;
      for (const said of new Set([whole.replace(/[.,;:!?)\]}'"]+$/, ''), whole])) {
        const [, path, start, end] = /^(.*?)(?:#(\d+)(?:-(\d+))?)?$/.exec(said)!;
        const full = resolve(cwd, path);
        const inside = relative(cwd, full);
        if (!inside || inside.startsWith('..') || isAbsolute(inside)) continue;
        const st = await stat(full).catch(() => null);
        if (!st || (!st.isDirectory() && (!st.isFile() || st.size > MAX_MENTION))) continue;
        const uri = pathToFileURL(full);
        if (start) uri.search = `?start=${start}&end=${end ?? start}`;
        out.push({ uri: uri.href, name: path, mention: { start: m.index, end: m.index + said.length + 1, text: `@${said}` } });
        break next;
      }
    }
  }
  return out;
}

/** A session's messages as chat history. */
export function historyOf(messages: Obj[]): AgentEvent[] {
  const items: ChatItem[] = [];
  let began = 0;
  let used = none();
  let cost = 0;
  for (const m of messages) {
    const at = m.time?.created;
    if (m.type === 'user') {
      began ||= at;
      const images = pictures(m.files);
      const files = papers(m.files);
      items.push({ id: m.id, kind: 'user', text: m.text, turn: m.id, at, ...(images.length ? { images } : {}), ...(files.length ? { files } : {}) });
    } else if (m.type === 'synthetic') {
      const item = automated(m.id, m);
      if (item) items.push(item);
    } else if (m.type === 'assistant') {
      began ||= at;
      const nth: Obj = {};
      for (const c of m.content ?? []) {
        const n = (nth[c.type] = (nth[c.type] ?? -1) + 1);
        if (c.type === 'text' && c.text) items.push({ id: `${m.id}:t${n}`, kind: 'assistant', text: c.text });
        else if (c.type === 'reasoning' && c.text) items.push({ id: `${m.id}:r${n}`, kind: 'thinking', text: c.text });
        else if (c.type === 'tool') items.push(toolItem(`${m.id}:${c.id}`, c.name, c.state ?? {}));
      }
      if (m.error && !rejected(m.error) && !/interrupt|abort/i.test(m.error.type)) items.push({ id: `${m.id}:e`, kind: 'notice', text: m.error.message, error: true });
      used = add(used, m.tokens);
      cost += m.cost ?? 0;
    } else if (m.type === 'shell') {
      items.push(shellItem(m.shellID ?? m.id, m.command, m.status, m.exit, m.output?.output));
    } else if (m.type === 'skill') {
      items.push({ id: m.id, kind: 'tool', tool: 'Skill', input: m.name, done: true });
    } else if (m.type === 'compaction' && m.status === 'completed') {
      items.push({ id: m.id, kind: 'notice', text: 'Conversation compacted' });
    } else if (m.type === 'idle') {
      if (m.outcome === 'interrupted') items.push({ id: `${m.id}:i`, kind: 'notice', text: 'Interrupted' });
      items.push({ id: m.id, kind: 'turn', at, durationMs: began ? at - began : undefined, ...(used.input + used.output ? { tokens: used, costUsd: cost || undefined } : {}) });
      began = cost = 0;
      used = none();
    }
  }
  return items.map((item) => ({ t: 'item', item }));
}

/** A form's fields as the chat's questions. */
export const questionsOf = (form: Obj): Question[] =>
  (form.fields ?? []).map((f: Obj) => ({
    id: f.key,
    question: f.description || f.title || form.title,
    header: f.title,
    multi: f.type === 'multiselect' || undefined,
    options: f.type === 'boolean' ? [{ label: 'Yes' }, { label: 'No' }] : f.type === 'external' ? [{ label: 'Done', description: f.url }] : (f.options ?? []).map((o: Obj) => ({ label: o.label, description: o.description })),
  }));

/** An answer in words. One that fits neither is refused, so the card stays to answer again. */
function yes(said: string): boolean {
  if (/^\s*(yes|y|true|done)\s*$/i.test(said)) return true;
  if (/^\s*(no|n|false)\s*$/i.test(said)) return false;
  throw new Error('Answer Yes or No');
}
function numberOf(said: string): number {
  const n = said.trim() ? Number(said) : NaN;
  if (!Number.isFinite(n)) throw new Error(`${said} is not a number`);
  return n;
}

/** The picked labels as the form's own values. */
export function formAnswer(form: Obj, answers: Record<string, string[]>): Obj {
  const out: Obj = {};
  for (const f of form.fields ?? []) {
    const picked = (answers[f.key] ?? []).map((l) => f.options?.find((o: Obj) => o.label === l)?.value ?? l);
    if (!picked.length) continue;
    out[f.key] = f.type === 'multiselect' ? picked : f.type === 'boolean' || f.type === 'external' ? yes(picked[0]) : f.type === 'number' || f.type === 'integer' ? numberOf(picked[0]) : picked[0];
  }
  return out;
}

const efforts = (m: Obj): string[] => (m.variants ?? []).map((v: Obj) => v.id).filter((v: string) => v !== 'default');
const idOf = (m: Obj | null | undefined) => (m ? `${m.providerID}/${m.id}` : undefined);

async function modelsOf(api: OpenCodeClient, directory: string): Promise<Model[]> {
  const r: Obj = await api.model.list({ location: { directory } });
  return (r.data as Obj[]).filter((m) => m.enabled && m.status !== 'deprecated').map((m) => ({ id: idOf(m)!, label: m.name, description: m.providerID, efforts: efforts(m) }));
}

async function find(): Promise<OpenCodeClient | undefined> {
  const at = await Service.discover();
  // A connection kept for later would look to Go like a tab that still needs the server.
  return at && OpenCode.make({ baseUrl: at.url, headers: { ...Service.headers(at), connection: 'close' } });
}

/** OpenCode's models, when its server already runs: listing them starts nothing. */
export async function opencodeCatalog(o: Launch): Promise<Model[]> {
  const api = await find();
  if (!api) throw new Error('OpenCode lists its models once a session of it is open');
  const models = await modelsOf(api, o.cwd);
  if (!models.length) throw new Error('OpenCode has no models yet');
  return models;
}

/** `opencode service start` leaves the server running on its own, so neither closing ATC nor
 *  a sidecar crash stops the sessions other programs have in it. */
const startService = (o: Launch) =>
  runCli(o, ['service', 'start'], homedir(), 30).catch((e) => Promise.reject(new Error(`Can't start OpenCode's server. ATC needs OpenCode 2 (npm package @opencode/cli). ${e.message}`)));

let shared: Promise<Server> | undefined;
const CONNECT_MS = 30_000;
/** How often to look for a server that went away, once a second: a restart takes a few. */
const LOOKS = 15;
/** By folder, ATC's tools on their way out of OpenCode: offered again meanwhile, they would go too. */
const removing = new Map<string, Promise<unknown>>();

/** OpenCode's background server, which every OpenCode tab and terminal shares. It holds the
 *  sessions; ATC listens to one event stream and hands each event to its session's tab. */
class Server {
  /** By session, the sessions of subagents included. */
  readonly tabs = new Map<string, OpenCodeChat>();
  readonly chats = new Set<OpenCodeChat>();
  private listening = new AbortController();
  /** It stopped, or its last tab left. */
  private gone = false;
  /** ATC's own tools, which OpenCode offers per folder: to every session in it, so also in a
   *  terminal, where a call says it can't work. */
  private tools?: ReturnType<typeof serveTools>;
  private offered = new Map<string, Promise<unknown>>();
  readonly api: OpenCodeClient;

  private constructor(api: OpenCodeClient) {
    this.api = api;
  }

  /** Joined by each tab as it opens; only here does ATC start the server. */
  static async join(o: Launch, chat: OpenCodeChat): Promise<Server> {
    for (;;) {
      const joining = (shared ??= Server.connect(o).catch((e) => ((shared = undefined), Promise.reject(e))));
      const s = await joining;
      if (!s.gone) return s.chats.add(chat), s;
      if (shared === joining) shared = undefined;
    }
  }

  private static async connect(o: Launch): Promise<Server> {
    let api = await find();
    if (!api) {
      await startService(o);
      api = await find();
    }
    if (!api) throw new Error("OpenCode's server started but doesn't answer");
    const s = new Server(api);
    const late = setTimeout(() => s.listening.abort(), CONNECT_MS);
    await new Promise<void>((up, fail) => void s.listen(up).then(() => fail(new Error("OpenCode's server doesn't answer")), fail)).finally(() => clearTimeout(late));
    return s;
  }

  private async listen(up: () => void) {
    try {
      for await (const e of this.api.event.subscribe({ signal: this.listening.signal }) as AsyncIterable<Obj>) {
        if (e.type === 'server.connected') up();
        else if (/^(model|command|skill|plugin)\.updated$|^mcp\.status\.changed$/.test(e.type)) for (const c of this.chats) c.changed(e.type);
        else this.route(e);
      }
    } catch (e) {
      log('opencode events:', String(e));
    }
    this.gone = true;
    if (!this.chats.size) return;
    const back = Server.returned();
    for (const c of [...this.chats]) c.lost(back);
  }

  /** Whether the server runs again, as after an update. This never starts it. */
  private static async returned() {
    for (let i = 0; i < LOOKS; i++) {
      if (await find().catch(() => undefined)) return true;
      await new Promise((r) => setTimeout(r, 1000));
    }
    return false;
  }

  /** Has OpenCode offer ATC's tools in this folder. A chat works without them. */
  async offer(directory: string) {
    const add = async () => {
      await removing.get(directory);
      this.tools ??= serveTools((session) => this.tabs.get(session)?.calls);
      const { url, headers } = await this.tools;
      const timeout = { execution: 2 * 3_600_000 };
      await this.api.experimental.mcp.add({ server: 'atc', location: { directory }, config: { type: 'remote', url, headers, oauth: false, codemode: false, timeout } });
    };
    if (!this.offered.has(directory)) this.offered.set(directory, add().catch((e) => (this.offered.delete(directory), log("opencode: can't offer ATC's tools:", String(e?.message ?? e)))));
    await this.offered.get(directory);
  }

  private route(e: Obj) {
    const d = e.data ?? {};
    const parent = e.type === 'session.created' ? this.tabs.get(d.parentID) : undefined;
    if (parent) this.tabs.set(d.sessionID, parent);
    const id = d.sessionID ?? d.form?.sessionID;
    try {
      this.tabs.get(id)?.receive(id, e.type, d);
    } catch (err) {
      log('opencode event:', e.type, String((err as Error)?.stack ?? err));
    }
  }

  /** The last tab to go stops listening. Go stops the server once nothing is connected to it. */
  release(chat: OpenCodeChat) {
    this.chats.delete(chat);
    for (const [id, c] of this.tabs) if (c === chat) this.tabs.delete(id);
    if (this.offered.has(chat.cwd) && ![...this.chats].some((c) => c.cwd === chat.cwd)) {
      this.offered.delete(chat.cwd);
      const out = this.api.experimental.mcp.remove({ server: 'atc', location: { directory: chat.cwd } }).catch(() => {}).finally(() => removing.get(chat.cwd) === out && removing.delete(chat.cwd));
      removing.set(chat.cwd, out);
    }
    if (this.chats.size) return;
    this.gone = true;
    this.listening.abort();
    void this.tools?.then((t) => t.close(), () => {});
  }
}

const COMPACT: Command = { name: '/compact', description: 'Summarize the conversation to free up context' };
/** What an agent started as a read-only Chat may use. */
const READ_ONLY = ['read', 'glob', 'grep', 'webfetch', 'websearch', 'question'];
const LABEL = 'Subagent';
/** Events whose outcome the history has, when they came before it was read. */
const PAST = /^session\.(execution|step|text|reasoning|retry|compaction)\./;
const ENDS = /^session\.execution\.(succeeded|failed|interrupted)$/;

/** One OpenCode session. OpenCode keeps the transcript, config and permissions. */
export class OpenCodeChat implements AgentSession {
  private id: string;
  private o: Open;
  readonly cwd: string;
  private server?: Server;
  /** Set once the session exists; a new one is made with the first message. */
  private session = '';
  private making?: Promise<void>;
  /** Joining the server and loading the session, once per `wake`. */
  private starting?: Promise<void>;
  private slept = false;
  private models: Model[] = [];
  private commands: Command[] = [];
  private skills = new Set<string>();
  private agents: string[] = [];
  private chosen?: string;
  /** The model a session gets when none is chosen. */
  private standard?: string;
  private level: string | null;
  /** The agent, such as build or plan, and the one picked here before the session existed. */
  private agent?: string;
  private picked?: string;
  private listing?: ReturnType<typeof setTimeout>;
  /** Events that came while the history was being read. */
  private held: [string, string, Obj][] | null = [];
  private closing = false;
  private n = 0;
  /** This tab's own messages, which it showed when it sent them. */
  private sent = new Set<string>();
  /** Sent commands' items, in order: their messages get their ids from the server. */
  private commanded: { id: string; text: string }[] = [];
  /** Messages that wait for the server. */
  private waiting = new Set<ChatItem>();
  /** Message id -> the item that shows it, where the two differ. */
  private shown = new Map<string, string>();
  /** The turn: whether it runs, this tab started it, and Stop came before it did. */
  private began = 0;
  private mine = false;
  private stop = false;
  private used = none();
  private cost = 0;
  private running = new Map<string, { session: string; name: string; input: Obj }>();
  private asked = new Map<string, { session: string; form?: Obj }>();
  /** The subagents of this chat by session, and the ones in a turn. */
  private names = new Map<string, string>();
  private busy = new Map<string, BackgroundTask>();
  /** The `!` commands that run, until they are worth a line of their own. */
  private shells = new Map<string, ReturnType<typeof setTimeout>>();
  private shellsRun = 0;
  /** After a rewind, the first message it took back; the next message makes that final. */
  private undone = '';

  constructor(id: string, o: Open) {
    this.id = id;
    this.o = o;
    this.cwd = o.cwd;
    this.chosen = o.model || undefined;
    this.level = o.effort || null;
    void this.wake();
  }

  private live = (ev: AgentEvent) => emit(this.id, ev);
  /** Its calls of ATC's own tools, which come in through `serveTools`. */
  readonly calls = new Calls((ev) => this.live(ev));
  private get api(): OpenCodeClient {
    if (!this.server) throw new Error('OpenCode is not running');
    return this.server.api;
  }
  private get location() {
    return { directory: this.cwd };
  }
  private failed = (what: string) => (e: any) => this.live({ t: 'error', message: `${what}: ${e?.message ?? e}` });

  ended(message?: string) {
    this.server?.release(this);
    this.server = undefined;
    clearTimeout(this.listing);
    for (const item of this.waiting) this.unsent(item);
    this.live({ t: 'exit', message: this.closing ? undefined : message });
  }

  private unsent(item: ChatItem) {
    this.live({ t: 'item', item: { ...item, turn: '', error: true } });
  }

  /** The server stopped. When it is back, as after an update, the chat loads again. */
  lost(back: Promise<boolean>) {
    const message = "OpenCode's server stopped";
    if (this.held) return this.ended(message);
    this.letGo();
    for (const id of [...this.asked.keys()]) this.settled(id);
    for (const t of this.shells.values()) clearTimeout(t);
    this.shells.clear();
    this.running.clear();
    this.names.clear();
    this.busy.clear();
    this.commanded = [];
    this.began = 0;
    this.mine = this.stop = false;
    this.live({ t: 'background', tasks: [] });
    this.live({ t: 'working', on: false });
    this.starting = back.then((on) => (this.closing ? undefined : on ? this.start() : this.ended(message))).catch((e) => this.ended(String(e?.message ?? e)));
  }

  private letGo() {
    this.server?.release(this);
    this.server = this.starting = this.making = undefined;
    this.held = [];
    if (!this.session) return;
    this.o = { ...this.o, resume: this.session };
    this.slept = true;
  }

  private async start() {
    const server = await Server.join(this.o, this);
    if (this.closing) return server.release(this);
    this.server = server;
    if (this.o.tools) await server.offer(this.cwd);
    const id = this.o.resume;
    if (id) await this.load(id);
    // A server that has just started finds its models and agents a moment later.
    for (let i = 0; !(await this.list(i < 20)) && !this.closing; i++) await new Promise((r) => setTimeout(r, 200));
    const held = this.held ?? [];
    this.held = null;
    // An end the history already shows would add a second line for the turn.
    for (const [session, type, d] of held) if (this.began || session !== this.session || !ENDS.test(type)) this.receive(session, type, d);
  }

  private async load(id: string) {
    this.server!.tabs.set(id, this);
    const info: Obj | null = await this.api.session.get({ sessionID: id }).catch((e) => (e?._tag === 'SessionNotFoundError' ? null : Promise.reject(e)));
    // Deleted since: start over.
    if (!info) return this.server!.tabs.delete(id), this.make();
    this.session = id;
    this.chosen ??= idOf(info.model);
    if (info.model) this.level = info.model.variant && info.model.variant !== 'default' ? info.model.variant : null;
    this.agent = info.agent;
    this.undone = info.revert?.messageID ?? '';
    for (const c of await this.children(id)) {
      this.server!.tabs.set(c.id, this);
      this.names.set(c.id, c.title ?? LABEL);
    }
    this.held = (this.held ?? []).filter(([s, type]) => s !== id || !PAST.test(type));
    const [events, active] = await Promise.all([this.history(id, this.undone), this.api.session.active() as Promise<Obj>]);
    if (this.slept) this.live({ t: 'clear' });
    this.shows(events);
    this.live({ t: 'session', id });
    this.context();
    if (info.title) this.live({ t: 'title', title: info.title });
    if ((active.data ?? active)[id]) this.turnStarts();
    for (const s of [id, ...this.names.keys()]) {
      if (s !== id && (active.data ?? active)[s]) this.childRuns(s, true);
      const [asks, forms] = await Promise.all([this.api.permission.list({ sessionID: s }), this.api.session.form.list({ sessionID: s })]);
      for (const p of list(asks)) this.permission(s, p);
      for (const f of list(forms)) this.form(s, f);
    }
  }

  private shows(events: AgentEvent[]) {
    // History shows every message under its own id.
    this.shown.clear();
    if (events.length) this.live({ t: 'history', events });
    if (this.undone) this.live({ t: 'rewound', to: this.undone, redo: true });
    for (const e of events) if (e.t === 'item' && e.item.tool === 'Shell' && !e.item.done && e.item.id.startsWith('sh_')) this.runs(e.item.id, e.item.input ?? '');
  }

  /** The conversation again from the server, after a rewind was taken back or moved. */
  private async reload() {
    const events = await this.history(this.session, this.undone);
    this.live({ t: 'clear' });
    this.shows(events);
    this.context();
  }

  /** `until`: the message a rewind went back to before. */
  private async history(id: string, until = ''): Promise<AgentEvent[]> {
    const all: Obj[] = [];
    let cursor: string | undefined;
    do {
      const r: Obj = await this.api.message.list(cursor ? { sessionID: id, limit: 200, cursor } : { sessionID: id, limit: 200, order: 'asc' });
      all.push(...r.data);
      cursor = r.data.length ? r.cursor?.next : undefined;
    } while (cursor);
    for (const m of all) for (const c of m.type === 'assistant' ? (m.content ?? []) : []) if (c.type === 'tool' && c.state?.status !== 'completed' && c.state?.status !== 'error') this.running.set(`${m.id}:${c.id}`, { session: id, name: c.name, input: c.state?.input ?? {} });
    const end = until ? all.findIndex((m) => m.id === until) : -1;
    return historyOf(end < 0 ? all : all.slice(0, end));
  }

  /** The sessions `id` started, at any depth. */
  private async children(id: string): Promise<Obj[]> {
    const mine = list(await this.api.session.list({ parentID: id, limit: 100, order: 'asc' }));
    return [...mine, ...(await Promise.all(mine.map((c) => this.children(c.id)))).flat()];
  }

  /** What the pickers offer. False, and nothing sent, while `wait` and there is nothing yet. */
  private async list(wait = false) {
    const location = this.location;
    const [models, first, agents, commands, skills] = await Promise.all([modelsOf(this.api, this.cwd), this.api.model.default({ location }), this.api.agent.list({ location }), this.api.command.list({ location }), this.api.skill.list({ location })]);
    this.models = models;
    this.standard = idOf((first as Obj)?.data);
    if (wait && !(models.length && list(agents).length)) return false;
    const named = list(agents).filter((a) => !a.hidden && a.mode !== 'subagent');
    this.agents = named.map((a) => a.id);
    this.agent ??= this.agents[0];
    this.commands = [COMPACT, ...list(commands).map((c) => ({ name: `/${c.name}`, description: c.description ?? '' }))];
    const taken = new Set(this.commands.map((c) => c.name));
    const more = list(skills).filter((k) => !taken.has(`/${k.id}`));
    this.skills = new Set(more.map((k) => k.id));
    this.commands.push(...more.map((k) => ({ name: `/${k.id}`, description: `(skill) ${k.description ?? ''}` })));
    this.live({ t: 'ready', commands: this.commands, models, model: this.chosen ?? this.standard, mode: this.agent, modes: this.agents, effort: this.variant() ?? null });
    return true;
  }

  changed(type: string) {
    if (type !== 'model.updated') this.live({ t: 'tools' });
    if (/^(plugin|mcp)/.test(type)) return;
    clearTimeout(this.listing);
    this.listing = setTimeout(() => this.server && !this.held && void this.list().catch((e) => log(this.id, 'models:', String(e))), 300);
  }

  /** The effort, if the model has it. */
  private variant() {
    const m = this.models.find((x) => x.id === (this.chosen ?? this.standard));
    return this.level && (!m || m.efforts?.includes(this.level)) ? this.level : undefined;
  }

  /** The model to ask for; none leaves it to OpenCode, but an effort needs one named. */
  private ref() {
    const variant = this.variant();
    if (variant) this.chosen ??= this.standard;
    if (!this.chosen) return undefined;
    const at = this.chosen.indexOf('/');
    return { providerID: this.chosen.slice(0, at), id: this.chosen.slice(at + 1), variant };
  }

  /** The server picks the id: OpenCode's free models refuse a session with any other. */
  private make(): Promise<void> {
    this.making ??= (async () => {
      const permissions = [{ action: '*', resource: '*', effect: 'deny' as const }, ...READ_ONLY.map((action) => ({ action, resource: '*', effect: 'allow' as const }))];
      const { id }: Obj = await this.api.session.create({ agent: this.picked, model: this.ref(), location: this.location, ...(this.o.chat ? { permissions } : this.o.tools ? { permissions: [{ action: 'atc_*', resource: '*', effect: 'allow' }] } : {}) } as any);
      this.server!.tabs.set(id, this);
      this.session = id;
      this.live({ t: 'session', id });
    })().catch((e) => ((this.making = undefined), Promise.reject(e)));
    return this.making;
  }

  /** How full the context is, as OpenCode counts it. */
  private context() {
    void this.api.experimental.session.contextUsage({ sessionID: this.session }).then(
      ({ window: w }: Obj) => w.measured && w.limit && this.live({ t: 'context', used: w.measured, window: w.limit }),
      (e: unknown) => log(this.id, 'context:', String(e)),
    );
  }

  private turnStarts() {
    this.began = Date.now();
    this.used = none();
    this.cost = 0;
    this.live({ t: 'working', on: true });
    if (this.stop) this.interrupt();
  }

  private turnEnds(why: string, d: Obj) {
    this.stop = this.mine = false;
    this.callsEnd(this.session);
    this.live({ t: 'working', on: false });
    if (why === 'interrupted') this.live({ t: 'item', item: { id: `i${++this.n}`, kind: 'notice', text: 'Interrupted' } });
    if (why === 'failed') this.live({ t: 'item', item: { id: `i${++this.n}`, kind: 'notice', text: d.error?.message ?? 'The turn failed', error: true } });
    this.live({ t: 'item', item: { id: `turn${++this.n}`, kind: 'turn', durationMs: this.began ? Date.now() - this.began : undefined, ...(this.used.input + this.used.output ? { tokens: this.used, costUsd: this.cost || undefined } : {}) } });
    this.began = 0;
    this.context();
  }

  private callsEnd(session: string) {
    for (const [id, c] of this.running) if (c.session === session) this.running.delete(id);
  }

  /** An event of this session or of one its subagents run in. */
  receive(session: string, type: string, d: Obj) {
    if (this.held && this.o.resume) return void this.held.push([session, type, d]);
    if (type === 'permission.asked') return this.permission(session, d);
    if (type === 'form.created') return this.form(session, d.form);
    if (type === 'permission.replied') return this.settled(d.requestID);
    if (type === 'form.replied' || type === 'form.cancelled') return this.settled(d.id);
    if (session !== this.session) return this.child(session, type, d);
    const at = `${d.assistantMessageID}:`;
    switch (type) {
      case 'session.renamed':
        return this.live({ t: 'title', title: d.title });
      case 'session.model.selected':
        this.chosen = idOf(d.model);
        this.level = d.model.variant === 'default' ? null : (d.model.variant ?? null);
        this.live({ t: 'model', model: this.chosen! });
        return this.live({ t: 'effort', effort: this.level });
      case 'session.agent.selected':
        this.agent = d.agent;
        return this.live({ t: 'mode', mode: d.agent });
      case 'session.execution.started':
        return this.turnStarts();
      case 'session.execution.succeeded':
      case 'session.execution.failed':
      case 'session.execution.interrupted':
        return this.turnEnds(type.slice(18), d);
      case 'session.revert.staged': {
        const to = d.revert.messageID;
        // OpenCode says so again when the rewind becomes final.
        if (to === this.undone) return;
        const back = this.undone && to > this.undone;
        this.undone = to;
        if (back) return void this.reload().catch(this.failed("Can't read the chat again"));
        this.live({ t: 'rewound', to: this.shown.get(to) ?? to, redo: true });
        return this.context();
      }
      case 'session.revert.cleared':
        if (!this.undone) return;
        this.undone = '';
        return void this.reload().catch(this.failed("Can't read the chat again"));
      case 'session.revert.committed':
        this.undone = '';
        return this.live({ t: 'kept' });
      case 'session.shell.started': {
        this.shellsRun++;
        const { id, command } = d.shell;
        this.shells.set(id, setTimeout(() => (this.live({ t: 'item', item: shellItem(id, command, 'running') }), this.runs(id, command)), 300));
        return;
      }
      case 'session.shell.ended': {
        const { id, command, status, exit } = d.shell;
        clearTimeout(this.shells.get(id));
        this.shells.delete(id);
        this.live({ t: 'item', item: shellItem(id, command, status, exit, d.output?.output) });
        if (this.busy.delete(id)) this.live({ t: 'background', tasks: [...this.busy.values()] });
        return;
      }
      case 'session.inbox.enqueued': {
        if (d.item?.type === 'synthetic') {
          const item = automated(d.inboxID, d.item.payload);
          return void (item && this.live({ t: 'item', item }));
        }
        if (d.item?.type !== 'user' || this.sent.delete(d.inboxID)) return;
        const c = this.commanded.shift();
        if (c) this.shown.set(d.inboxID, c.id);
        const images = pictures(d.item.payload.files);
        const files = papers(d.item.payload.files);
        return this.live({ t: 'item', item: { id: c?.id ?? d.inboxID, kind: 'user', text: c?.text ?? d.item.payload.text, turn: d.inboxID, ...(images.length ? { images } : {}), ...(files.length ? { files } : {}) } });
      }
      case 'session.text.delta':
        return this.live({ t: 'delta', id: `${at}t${d.ordinal}`, kind: 'assistant', text: d.delta });
      case 'session.text.ended':
        return this.live({ t: 'item', item: { id: `${at}t${d.ordinal}`, kind: 'assistant', text: d.text } });
      case 'session.reasoning.delta':
        return this.live({ t: 'delta', id: `${at}r${d.ordinal}`, kind: 'thinking', text: d.delta });
      case 'session.reasoning.ended':
        return void (d.text && this.live({ t: 'item', item: { id: `${at}r${d.ordinal}`, kind: 'thinking', text: d.text } }));
      case 'session.tool.input.started':
        return void this.running.set(at + d.id, { session, name: d.name, input: {} });
      case 'session.tool.called':
      case 'session.tool.progress': {
        const c = this.running.get(at + d.id);
        if (!c) return;
        if (d.input) c.input = d.input;
        // Progress matters only for saying which session a subagent got.
        if (type === 'session.tool.called' || d.metadata?.sessionID) this.live({ t: 'item', item: toolItem(at + d.id, c.name, { status: 'running', input: c.input, metadata: d.metadata }) });
        return;
      }
      case 'session.tool.success':
      case 'session.tool.failed': {
        const c = this.running.get(at + d.id);
        if (!c) return;
        this.running.delete(at + d.id);
        const item = toolItem(at + d.id, c.name, { status: type === 'session.tool.success' ? 'completed' : 'error', input: c.input, content: d.content, metadata: d.metadata, error: d.error });
        this.live({ t: 'item', item });
        return this.live({ t: 'result', id: item.id, output: item.output ?? '', error: !!item.error, declined: item.declined });
      }
      case 'session.step.ended':
        this.used = add(this.used, d.tokens);
        this.cost += d.cost ?? 0;
        return;
      case 'session.retry.scheduled':
        return this.live({ t: 'item', item: { id: `i${++this.n}`, kind: 'notice', text: `Retrying: ${d.error?.message ?? 'the model failed'}` } });
      case 'session.compaction.ended':
        return this.live({ t: 'item', item: { id: `i${++this.n}`, kind: 'notice', text: 'Conversation compacted' } });
      case 'session.compaction.failed':
        return this.live({ t: 'item', item: { id: `i${++this.n}`, kind: 'notice', text: `Can't compact: ${d.error?.message ?? 'the model failed'}`, error: true } });
    }
  }

  private child(session: string, type: string, d: Obj) {
    if (type === 'session.created' || type === 'session.renamed') this.names.set(session, d.title || this.names.get(session) || LABEL);
    else if (type === 'session.execution.started') this.childRuns(session, true);
    else if (ENDS.test(type)) this.callsEnd(session), this.childRuns(session, false);
    else if (type === 'session.tool.called') {
      const c = this.running.get(`${d.assistantMessageID}:${d.id}`);
      if (c && d.input) c.input = d.input;
    } else if (type === 'session.tool.success' || type === 'session.tool.failed') this.running.delete(`${d.assistantMessageID}:${d.id}`);
    else if (type === 'session.tool.input.started') {
      this.running.set(`${d.assistantMessageID}:${d.id}`, { session, name: d.name, input: {} });
      const b = this.busy.get(session);
      if (b) Object.assign(b, { tool: toolName(d.name), tools: (b.tools ?? 0) + 1 });
      this.live({ t: 'background', tasks: [...this.busy.values()] });
    }
  }

  private runs(shell: string, command: string) {
    this.busy.set(shell, { id: shell, kind: 'local_bash', description: command, since: Date.now() });
    this.live({ t: 'background', tasks: [...this.busy.values()] });
  }

  private childRuns(session: string, on: boolean) {
    if (on) this.busy.set(session, { id: session, kind: 'local_agent', description: this.names.get(session) ?? LABEL, since: Date.now() });
    else this.busy.delete(session);
    this.live({ t: 'background', tasks: [...this.busy.values()] });
  }

  private permission(session: string, p: Obj) {
    if (this.asked.has(p.id)) return;
    this.asked.set(p.id, { session });
    const c = this.running.get(`${p.source?.messageID}:${p.source?.id ?? p.source?.callID}`);
    const said = c && toolItem('', c.name, { input: c.input });
    const input = said?.input || firstLine((p.resources ?? []).join(', '));
    const why = [session === this.session ? '' : `From the subagent ${this.names.get(session) ?? ''}`.trim(), p.message].filter(Boolean).join('. ');
    this.live({ t: 'request', request: { id: p.id, kind: 'permission', tool: said?.tool ?? toolName(p.action), input, body: said?.body, project: !!p.save?.length, why: why || undefined, note: p.save?.length ? `Always allow covers: ${p.save.join(', ')}` : undefined } });
  }

  private form(session: string, form: Obj) {
    if (this.asked.has(form.id)) return;
    this.asked.set(form.id, { session, form });
    const questions = questionsOf(form);
    this.live({ t: 'request', request: { id: form.id, kind: 'question', tool: 'Question', input: questions[0]?.question ?? form.title, questions } });
  }

  private settled(id: string) {
    if (this.asked.delete(id)) this.live({ t: 'resolved', id });
  }

  answer(request: string, a: Answer) {
    const r = this.asked.get(request);
    if (!r) return;
    const { session: sessionID, form } = r;
    const reply = async (): Promise<unknown> =>
      form
        ? a.allow
          ? this.api.session.form.reply({ sessionID, formID: request, answer: formAnswer(form, a.answers ?? {}) })
          : this.api.session.form.cancel({ sessionID, formID: request })
        : this.api.permission.reply({ sessionID, requestID: request, decision: !a.allow ? 'reject' : a.project ? 'always' : 'once', message: a.allow ? undefined : a.message });
    void reply().then(() => this.settled(request), this.failed("Can't answer"));
  }

  send(text: string, images: Image[] = [], priority?: 'next') {
    const files: Obj[] = images.map((i, n) => ({ uri: `data:${i.mediaType};base64,${i.data}`, name: i.name ?? `image-${n + 1}` }));
    const names = images.flatMap((i, n) => (i.mediaType.startsWith('image/') ? [] : [files[n].name as string]));
    const id = mint();
    const item: ChatItem = { id, kind: 'user', text, ...(images.length ? { sentImages: images.length } : {}), ...(names.length ? { files: names } : {}) };
    // Until the history is in, showing it would take the message away again.
    if (!this.server || (this.held && this.o.resume)) {
      this.live({ t: 'working', on: true });
      this.waiting.add(item);
      return void this.wake().then(() => this.waiting.delete(item) && this.server && this.send(text, images, priority));
    }
    const [, name, args = ''] = /^\/(\S+)\s*([\s\S]*)$/.exec(text.trim()) ?? [];
    const skill = name && this.skills.has(name) ? name : undefined;
    const command = !skill && this.commands.some((c) => c.name === `/${name}`) ? name : undefined;
    const busy = !!this.began;
    this.stop = false;
    this.mine = true;
    this.live({ t: 'item', item: command ? item : { ...item, turn: id } });
    this.live({ t: 'working', on: true });
    const asked = { id, text };
    let told = false;
    void (async () => {
      if (!this.session) await this.make();
      const sessionID = this.session;
      if (command === 'compact') return this.api.session.compact({ sessionID });
      files.push(...(await mentioned(command ? args : text, this.cwd)));
      if (command) {
        this.commanded.push(asked);
        told = true;
        return this.api.session.command({ sessionID, name: command, text: args, files: files as any });
      }
      this.sent.add(id);
      told = true;
      const skills = skill ? [{ id: skill, mention: { start: 0, end: skill.length + 1, text: `/${skill}` } }] : undefined;
      // After a `!command`, a queued message waits until the model has answered the command alone.
      return this.api.session.prompt({ sessionID, id, text: skill ? text.trim() : text, files: files as any, skills, delivery: priority || !busy ? 'steer' : 'queue' });
    })().catch((e) => {
      const waits = this.sent.delete(id) || this.commanded.includes(asked);
      this.commanded = this.commanded.filter((c) => c !== asked);
      // The server had it already when it said so before the call failed.
      if (waits || !told) this.unsent({ ...item, sentImages: undefined });
      if (!this.began) {
        this.stop = this.mine = false;
        this.live({ t: 'working', on: false });
      }
      this.live({ t: 'error', message: String(e?.message ?? e) });
    });
  }

  /** Before the turn starts, Stop waits for it. A message the server has not had yet stays unsent. */
  interrupt() {
    if (this.waiting.size) {
      for (const item of this.waiting) this.unsent(item);
      this.waiting.clear();
      if (!this.began) this.live({ t: 'working', on: false });
    }
    this.stop = !this.began && this.mine;
    if (this.began) void this.api.session.interrupt({ sessionID: this.session }).catch(this.failed("Can't stop"));
  }

  /** Answered from the conversation so far, also during a turn, and kept out of it. */
  btw(question: string) {
    this.live({ t: 'btw', question });
    void this.wake()
      .then(() => {
        if (!this.session) throw new Error('Nothing has been said yet');
        return this.api.session.generate({ sessionID: this.session, prompt: question });
      })
      .then(
        (r) => this.live({ t: 'btw', question, answer: r.text || 'No answer' }),
        (e) => this.live({ t: 'btw', question, error: String(e?.message ?? e) }),
      );
  }

  shell(command: string) {
    this.call("Can't run it", async (api) => {
      if (!this.session) await this.make();
      // Run while a rewind can still be undone, it would go with what was taken back.
      if (this.undone) await api.session.revert.commit({ sessionID: this.session });
      const before = this.shellsRun;
      // Answers when the command ends. A long one outlasts the request, which is no failure.
      await api.session.shell({ sessionID: this.session, command }).catch((e) => (this.shellsRun === before ? Promise.reject(e) : undefined));
    });
  }

  stopTask(task: string) {
    if (task.startsWith('sh_')) return void this.api.shell.remove({ id: task, location: this.location }).catch(this.failed("Can't stop it"));
    void this.api.session.interrupt({ sessionID: task }).catch(this.failed("Can't stop the agent"));
  }

  mode(mode: string) {
    if (!this.agents.includes(mode)) return;
    this.agent = this.picked = mode;
    this.live({ t: 'mode', mode });
    if (this.session) this.call("Can't switch", (api) => api.session.switchAgent({ sessionID: this.session, agent: mode }));
  }

  private switchModel() {
    const model = this.ref();
    if (this.session && model) this.call("Can't switch the model", (api) => api.session.switchModel({ sessionID: this.session, model } as any));
  }

  model(model: string) {
    this.chosen = model;
    this.live({ t: 'model', model });
    this.switchModel();
  }

  effort(effort: string | null) {
    this.level = effort;
    this.live({ t: 'effort', effort });
    this.switchModel();
  }

  rename(title: string) {
    if (this.session) this.call("Can't rename", (api) => api.session.update({ sessionID: this.session, title }));
  }

  /** Back to before a message, with the files as they were then. The next message makes it
   *  final; until then `redo` undoes it. */
  rewind(messageID: string) {
    this.call("Can't rewind", (api) => api.session.revert.stage({ sessionID: this.session, messageID, files: true }));
  }

  redo() {
    this.call("Can't redo", (api) => api.session.revert.clear({ sessionID: this.session }));
  }

  async manage(what: string, a: Obj): Promise<unknown> {
    await this.wake();
    const { api } = this;
    if (what === 'fork' || what === 'export') {
      if (!this.session) throw new Error('Nothing has been said yet');
      if (what === 'export') return JSON.stringify(await api.experimental.session.export({ sessionID: this.session }), null, 2);
      const s = await api.session.fork({ sessionID: this.session, before: a.before || this.undone || undefined });
      return { id: s.id, title: s.title };
    }
    return manage(api, this.o, async () => (this.session || (await this.make()), this.session), what, a, () => this.server?.api !== api);
  }

  private call(what: string, f: (api: OpenCodeClient) => Promise<unknown>) {
    void this.wake().then(() => this.server && f(this.api).catch(this.failed(what)));
  }

  /** Joins the server, starting it if need be. Once a tab is awake this does nothing. */
  wake(): Promise<void> {
    return (this.starting ??= this.start().catch((e) => this.ended(String(e?.message ?? e))));
  }

  /** Lets go of the server, which stops when no tab needs it. */
  sleep() {
    if (!this.server || !this.session || this.held || this.began || this.asked.size || this.busy.size || this.closing) return;
    this.letGo();
    this.live({ t: 'dormant' });
  }

  async subagents(): Promise<SubAgent[]> {
    await this.wake();
    if (!this.session) return [];
    return (await this.children(this.session)).map((c) => ({
      id: c.id,
      parent: c.parentID === this.session ? null : c.parentID,
      title: c.title ?? LABEL,
      role: c.agent,
      model: c.model?.id,
      state: this.busy.has(c.id) ? 'running' : c.outcome === 'succeeded' ? 'done' : 'stopped',
      tokens: c.tokens ? c.tokens.input + c.tokens.output : undefined,
      since: c.time.created,
      updated: c.time.updated,
    }));
  }

  async agentChat(agent: string) {
    await this.wake();
    return this.history(agent);
  }

  async close() {
    this.closing = true;
    // A turn started elsewhere, in a terminal, goes on.
    if (this.server && this.mine && this.began) await this.api.session.interrupt({ sessionID: this.session }).catch(() => {});
    this.ended();
  }
}
