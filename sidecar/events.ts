import { execFile, spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { AgentEvent, Answer, Image, SubAgent } from './protocol.ts';
import type { Calls } from './tools.ts';

/** How an agent's CLI starts, from settings: the program, its arguments, extra environment. */
export type Launch = { cwd: string; exe: string; args: string[]; env?: Record<string, string> };

/** What agent.ts asks of a session, whichever agent runs it. */
export interface AgentSession {
  readonly cwd: string;
  readonly calls: Calls;
  send(text: string, images?: Image[], priority?: 'next'): void;
  interrupt(): void;
  btw(question: string): void;
  stopTask(task: string): void;
  answer(request: string, a: Answer): void;
  mode(mode: string): void;
  model(model: string): void;
  effort(effort: string | null): void;
  rename(title: string): void;
  rewind(to: string): unknown;
  wake(): unknown;
  sleep(): void;
  subagents(): Promise<SubAgent[]>;
  agentChat(agent: string): Promise<AgentEvent[]>;
  /** OpenCode only. */
  shell?(command: string): void;
  redo?(): void;
  manage?(what: string, args: Record<string, any>): Promise<unknown>;
  close(): unknown;
}

/** ATC passes npm's script or program, not its .cmd shim; a shim given by path only starts
 *  through cmd.exe, so each argument is quoted for it. */
export function spawnCli(exe: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; windowsHide: boolean }): ChildProcessWithoutNullStreams {
  if (exe.endsWith('.js')) return spawn(process.execPath, [exe, ...args], opts);
  const shim = /\.(cmd|bat)$/i.test(exe);
  // ponytail: cmd.exe still expands %VAR% inside quotes; resolve the shim if that matters.
  const quote = (a: string) => `"${a.replace(/"/g, '""')}"`;
  return spawn(shim ? quote(exe) : exe, shim ? args.map(quote) : args, { ...opts, shell: shim });
}

/** Ends a program and what it started. On Windows kill() ends only the script host (or cmd.exe),
 *  which never forwards it to the real program. */
export function killTree(p: ChildProcess) {
  if (process.platform !== 'win32' || !p.pid) return void p.kill();
  spawn('taskkill', ['/T', '/F', '/PID', String(p.pid)], { windowsHide: true }).on('error', () => p.kill());
}

/** One line to Go, which routes it to the session's channel. */
const exec = promisify(execFile);

// ponytail: capped list, filtered in the box; ask the CLI's own file search if repos outgrow it.
const MAX_FILES = 20000;
const SKIP = new Set(['node_modules', '.git', '.venv', 'target', 'dist']);
/** Files under `cwd` for the `@` menu: git's view of the repo (tracked and new, nothing
 *  ignored), or a walk that skips dependency and VCS folders outside one. */
export async function listFiles(cwd: string): Promise<string[]> {
  try {
    // A repo's own fsmonitor would run a command it names.
    const { stdout } = await exec('git', ['-c', 'core.fsmonitor=false', 'ls-files', '--cached', '--others', '--exclude-standard'], { cwd, maxBuffer: 64 << 20, windowsHide: true });
    return stdout.split('\n').filter(Boolean).slice(0, MAX_FILES);
  } catch {
    const files: string[] = [];
    const walk = async (dir: string) => {
      const entries = await readdir(join(cwd, dir), { withFileTypes: true }).catch(() => []);
      for (const d of entries) {
        if (files.length >= MAX_FILES) return;
        const path = dir ? `${dir}/${d.name}` : d.name;
        // Links are skipped too, so a junction can't loop.
        if (d.isDirectory()) !SKIP.has(d.name) && (await walk(path));
        else if (d.isFile()) files.push(path);
      }
    };
    await walk('');
    return files;
  }
}

/** What an event says in the log: how a session is doing, never what is said in it. */
function noted(ev: AgentEvent): string | undefined {
  switch (ev.t) {
    case 'exit':
    case 'error':
      return `${ev.t}${ev.message ? `: ${ev.message}` : ''}`;
    case 'session':
      return `session ${ev.id}`;
    case 'process':
      return `process ${ev.pid}`;
    case 'request':
      return `asks: ${ev.request.kind} ${ev.request.tool}`;
    case 'call':
      return `calls ${ev.tool}`;
    case 'model':
      return `model ${ev.model}`;
    case 'mode':
      return `mode ${ev.mode}`;
    case 'working':
      return ev.on ? 'working' : 'turn over';
    case 'ready':
    case 'dormant':
    case 'limited':
    case 'resolved':
    case 'rewound':
      return ev.t;
  }
}

export function emit(id: string, ev: AgentEvent) {
  const note = noted(ev);
  if (note) log(id, note);
  process.stdout.write(JSON.stringify({ id, ev }) + '\n');
}

/** Goes to Go's sidecar.log. */
export function log(...parts: unknown[]) {
  process.stderr.write(`${new Date().toLocaleString('sv')} ` + parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ') + '\n');
}

/** Messages waiting for an async consumer, here the SDK's streaming prompt. */
export class Inbox<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private wake: (() => void) | null = null;
  private done = false;
  push(v: T) {
    this.items.push(v);
    this.wake?.();
  }
  end() {
    this.done = true;
    this.wake?.();
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.items.length) yield this.items.shift()!;
      if (this.done) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

import { clip, firstLine } from './clip.ts';
export { clip, firstLine };

/** A page `show_html` may draw, in characters. */
export const HTML_CAP = 512_000;

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Text of a string or of an array of content blocks, one block per line. */
export function textOf(v: unknown): string {
  if (typeof v === 'string') return v;
  if (!Array.isArray(v)) return '';
  return v.map((b) => str(b?.text)).filter(Boolean).join('\n');
}

const diff = (old: string, next: string) =>
  [...old.split('\n').map((l) => '-' + l), ...next.split('\n').map((l) => '+' + l)].join('\n');

/** A tool call's one-line summary and the body shown when it is opened. Edits become
 *  -/+ lines, so one renderer draws them and Codex's patches. */
export function summarize(tool: string, input: Record<string, unknown>): { input: string; body: string } {
  switch (tool) {
    case 'Bash':
    case 'Shell':
      return { input: firstLine(str(input.command)), body: clip(str(input.command)) };
    case 'Edit':
      return { input: str(input.file_path), body: clip(diff(str(input.old_string), str(input.new_string))) };
    case 'MultiEdit': {
      const edits = Array.isArray(input.edits) ? input.edits : [];
      return { input: str(input.file_path), body: clip(edits.map((e) => diff(str(e?.old_string), str(e?.new_string))).join('\n')) };
    }
    case 'Write':
      return { input: str(input.file_path), body: clip(str(input.content)) };
    case 'AskUserQuestion': {
      const qs = Array.isArray(input.questions) ? input.questions : [];
      return { input: firstLine(str(qs[0]?.question)), body: qs.map((q) => [str(q?.question), ...(q?.options ?? []).map((o: { label?: string }) => `- ${str(o?.label)}`)].join('\n')).join('\n\n') };
    }
    case 'ExitPlanMode':
      return { input: 'Plan', body: clip(str(input.plan), 64 * 1024) };
    // The chat draws the page, so it stays whole.
    case 'show_html':
      return { input: str(input.title), body: str(input.html).slice(0, HTML_CAP) };
    case 'run_as_admin':
      return { input: firstLine(str(input.command)), body: str(input.command) };
    case 'atc_send':
      return { input: firstLine(str(input.message)), body: clip(str(input.message)) };
    case 'TaskCreate':
      return { input: str(input.subject), body: str(input.description) };
    case 'TaskUpdate':
      return { input: [`#${str(input.taskId)}`, str(input.status).replace('_', ' '), str(input.subject)].filter((s) => s.trim()).join(' '), body: '' };
    case 'TodoWrite': {
      const todos = Array.isArray(input.todos) ? input.todos : [];
      const mark = (s: string) => (s === 'completed' ? '[x]' : s === 'in_progress' ? '[~]' : '[ ]');
      return { input: `${todos.length} todos`, body: todos.map((t) => `${mark(str(t?.status))} ${str(t?.content)}`).join('\n') };
    }
  }
  const keys = ['command', 'file_path', 'path', 'pattern', 'url', 'description', 'query', 'prompt', 'skill'];
  const first = keys.map((k) => str(input[k])).find(Boolean) ?? Object.values(input).map(str).find(Boolean) ?? '';
  return { input: firstLine(first), body: Object.keys(input).length ? clip(JSON.stringify(input, null, 2)) : '' };
}
