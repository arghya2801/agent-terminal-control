/**
 * How a turn's work reads at a glance, after t3code's work log: runs of tool calls fold
 * into one sentence ("Read 3 files and ran 2 commands"), paths show relative to the
 * workspace, and the status line says what the agent is doing now.
 */
import type { ChatItem } from '../../sidecar/protocol';

export type Action = 'read' | 'edit' | 'command' | 'code-search' | 'web' | 'agent' | 'tasks' | 'other';

export function toolAction(tool = ''): Action {
  if (/^(Read|NotebookRead|view_image)$/.test(tool)) return 'read';
  if (/^(Edit|MultiEdit|Write|NotebookEdit|apply_patch)$/.test(tool)) return 'edit';
  if (/^(Bash|BashOutput|KillShell|Shell|exec|PowerShell)$/.test(tool)) return 'command';
  if (/^(Grep|Glob|LS)$/.test(tool)) return 'code-search';
  if (/^(WebSearch|WebFetch)$/.test(tool)) return 'web';
  if (/^(Task|Agent)$/.test(tool)) return 'agent';
  if (/^(TaskCreate|TaskUpdate|TaskList|TaskGet|TodoWrite)$/.test(tool)) return 'tasks';
  return 'other';
}

/** Calls the user acts on or reads as conversation; never folded into a group. */
export const STANDALONE = /^(AskUserQuestion|ExitPlanMode|TodoWrite|Question|Compact|show_html)$/;

/** What a call did, then what it is doing: "Ran npm test", "Running npm test". */
const VERBS: Record<string, [string, string]> = {
  Write: ['Wrote', 'Writing'],
  Grep: ['Searched for', 'Searching for'],
  Glob: ['Looked for', 'Looking for'],
  LS: ['Listed', 'Listing'],
  WebFetch: ['Fetched', 'Fetching'],
  WebSearch: ['Searched the web for', 'Searching the web for'],
  AskUserQuestion: ['Asked', 'Asking'],
  Question: ['Asked', 'Asking'],
  ExitPlanMode: ['Proposed a plan', 'Proposing a plan'],
  TaskCreate: ['Added a task', 'Adding a task'],
  TaskUpdate: ['Updated task', 'Updating task'],
  TodoWrite: ['Updated the task list', 'Updating the task list'],
  Skill: ['Used the skill', 'Using the skill'],
  ToolSearch: ['Loaded tools', 'Loading tools'],
  Compact: ['Compacted', 'Compacting'],
  show_html: ['Drew', 'Drawing'],
  atc_info: ['Read about ATC', 'Reading about ATC'],
  atc_tabs: ['Listed the open tabs', 'Listing the open tabs'],
  atc_read: ['Read the chat in', 'Reading the chat in'],
  atc_start: ['Started an agent', 'Starting an agent'],
  atc_send: ['Messaged a tab', 'Messaging a tab'],
  atc_wait: ['Waited for tabs', 'Waiting for tabs'],
  request_secret: ['Asked for the secret', 'Asking for the secret'],
  run_as_admin: ['Ran as administrator', 'Running as administrator'],
  // Codex, with its subagents.
  wait: ['Waited for subagents', 'Waiting for subagents'],
  sendInput: ['Wrote to a subagent', 'Writing to a subagent'],
  sendMessage: ['Wrote to a subagent', 'Writing to a subagent'],
  followupTask: ['Gave a subagent more to do', 'Giving a subagent more to do'],
  resumeAgent: ['Resumed a subagent', 'Resuming a subagent'],
  closeAgent: ['Closed a subagent', 'Closing a subagent'],
};
const ACTION_VERBS: Partial<Record<Action, [string, string]>> = {
  read: ['Read', 'Reading'],
  edit: ['Edited', 'Editing'],
  command: ['Ran', 'Running'],
  'code-search': ['Searched', 'Searching'],
  web: ['Searched the web', 'Searching the web'],
  agent: ['Delegated', 'Delegating'],
};
export function toolVerb(tool = '', running = false): string {
  const pair = VERBS[tool] ?? ACTION_VERBS[toolAction(tool)];
  return pair ? pair[running ? 1 : 0] : tool.replace(/^mcp__/, '').replace(/__/g, ' / ');
}

const norm = (p: string) => p.replace(/^\/([a-z])\//i, '$1:/').replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();
/** A shell call as it was meant: without the `pwsh -Command '...'` wrapper Codex adds, or
 *  a leading `cd` into the workspace. */
export function cleanCommand(command: string, cwd: string | null): string {
  let out = command.trim();
  const wrapped = /^(?:"[^"]*?(?:pwsh|powershell|bash|cmd)(?:\.exe)?"|\S*?(?:pwsh|powershell|bash|cmd)(?:\.exe)?)\s+(?:-\w+\s+)*?-(?:Command|c)\s+(['"])([\s\S]*)\1$/i.exec(out);
  if (wrapped) out = wrapped[1] === "'" ? wrapped[2].replaceAll("''", "'") : wrapped[2];
  const cd = /^cd\s+(?:"([^"]+)"|(\S+))\s*(?:&&|;)\s*/.exec(out);
  if (cd && cwd && norm(cd[1] ?? cd[2]) === norm(cwd)) out = out.slice(cd[0].length);
  return out;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const PHRASES: Record<Action, (n: number) => string> = {
  read: (n) => `read ${plural(n, 'file')}`,
  edit: (n) => `changed ${plural(n, 'file')}`,
  command: (n) => `ran ${plural(n, 'command')}`,
  'code-search': (n) => `searched the code ${times(n)}`,
  web: (n) => `searched the web ${times(n)}`,
  agent: (n) => `ran ${plural(n, 'subagent')}`,
  tasks: () => 'updated the task list',
  other: (n) => `used ${plural(n, 'tool')}`,
};

/** One sentence for a run of calls, in the order their kinds first appear. Edits count
 *  distinct files, so three edits to one file read "changed 1 file". Calls that failed
 *  or were declined are left out, since the group's badge reports them; a run where
 *  every call failed reads as all of them. A call still running counts; one left
 *  unfinished by a stop never does. */
export function summarize(items: ChatItem[], live = true): string {
  const counts = new Map<Action, Set<string> | number>();
  const tried = live ? items : items.filter((it) => it.done);
  const ok = tried.filter((it) => !it.error && !it.declined);
  for (const it of ok.length ? ok : tried.length ? tried : items) {
    const a = toolAction(it.tool);
    if (a === 'edit') {
      const files = (counts.get(a) as Set<string>) ?? new Set<string>();
      for (const f of (it.input ?? '').split(', ')) files.add(f);
      counts.set(a, files);
    } else counts.set(a, ((counts.get(a) as number) ?? 0) + 1);
  }
  const parts = [...counts].map(([a, c]) => PHRASES[a](typeof c === 'number' ? c : c.size));
  const sentence = parts.length < 3 ? parts.join(' and ') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

export type Block = { kind: 'step'; item: ChatItem } | { kind: 'group'; id: string; items: ChatItem[] };

/** A turn's steps as blocks: two or more tool calls in a row, from the same agent, become
 *  one group; everything else stays a step. */
export function blocks(steps: ChatItem[]): Block[] {
  const out: Block[] = [];
  let run: ChatItem[] = [];
  const flush = () => {
    if (run.length > 1) out.push({ kind: 'group', id: run[0].id, items: run });
    else if (run.length) out.push({ kind: 'step', item: run[0] });
    run = [];
  };
  for (const it of steps) {
    const groupable = it.kind === 'tool' && !STANDALONE.test(it.tool ?? '');
    if (groupable && (!run.length || run[0].parent === it.parent)) run.push(it);
    else {
      flush();
      if (groupable) run.push(it);
      else out.push({ kind: 'step', item: it });
    }
  }
  flush();
  return out;
}

/** `text` with the workspace path taken off any path inside it, either slash. */
export function relativePaths(text: string, cwd: string | null): string {
  if (!cwd || !text) return text;
  const pattern = cwd.replace(/[\\/]+$/, '').split(/[\\/]+/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]');
  return text.replace(new RegExp(`${pattern}[\\\\/]`, 'gi'), '');
}

/** What the agent is doing now, from its newest step: the call it runs, or the reply it
 *  writes. A thought has its own row, so it is not said twice. */
export function activity(steps: ChatItem[], cwd: string | null): string {
  const last = steps.at(-1);
  if (!last) return 'Thinking';
  if (last.kind === 'tool' && !last.done) {
    const input = toolAction(last.tool) === 'command' ? cleanCommand(last.input ?? '', cwd) : relativePaths(last.input ?? '', cwd);
    return `${toolVerb(last.tool, true)} ${input}`.trim();
  }
  if (last.kind === 'thinking') return 'Thinking';
  if (last.kind === 'assistant') return 'Writing';
  return 'Working';
}

/** A message as it is sent: the quotes in front as Markdown, then the text (#413). */
export const withQuotes = (quotes: string[], text: string): string =>
  [...quotes.map((q) => q.trim().split(/\r?\n/).map((l) => `> ${l}`.trimEnd()).join('\n')), text].filter(Boolean).join('\n\n');

/** A message in order, its quotes apart from the rest and without their `>`. */
export function quoteParts(message: string): { quote: boolean; text: string }[] {
  const parts: { quote: boolean; lines: string[] }[] = [];
  for (const line of message.split(/\r?\n/)) {
    const quote = /^>( |$)/.test(line);
    if (parts.at(-1)?.quote !== quote) parts.push({ quote, lines: [] });
    parts.at(-1)!.lines.push(quote ? line.slice(2) : line);
  }
  return parts.map((p) => ({ quote: p.quote, text: p.lines.join('\n').replace(/^\n+|\s+$/g, '') })).filter((p) => p.text);
}

/** A sent message back in the box: the quotes it starts with, and the rest as it was. */
export function splitQuotes(message: string): { quotes: string[]; text: string } {
  const quotes: string[] = [];
  let text = message;
  for (let m; (m = /^(?:>(?: .*)?(?:\r?\n|$))+(?:\r?\n)*/.exec(text)); text = text.slice(m[0].length)) quotes.push(quoteParts(m[0])[0]?.text ?? '');
  return { quotes: quotes.filter(Boolean), text };
}

/** A thought short enough to show whole, as the agent's running comments are (#338). */
export const isComment = (markdown: string) => markdown.trim().length <= 500;

/** A thought's bold heading, or else its first sentence, as plain text. */
export function thoughtLine(markdown: string): string {
  const heading = /^\s*\*\*([^*\r\n]+)\*\*/.exec(markdown)?.[1];
  const text = (heading ?? markdown).replace(/`+|\*\*|~~|^#+\s*/gm, '').replace(/\s+/g, ' ').trim();
  if (heading) return text;
  const end = /[.?!](?=\s|$)/.exec(text);
  return (end ? text.slice(0, end.index + 1) : text).slice(0, 140);
}

/** A textarea gives LF; put back CRLF when most of the file's lines had it. */
export function restoreEol(original: string, edited: string): string {
  const crlf = original.match(/\r\n/g)?.length ?? 0;
  const lf = (original.match(/\n/g)?.length ?? 0) - crlf;
  return crlf > lf ? edited.replace(/\r?\n/g, '\r\n') : edited.replace(/\r\n/g, '\n');
}

export const langOf = (path: string) => /\.(\w+)$/.exec(path)?.[1]?.toLowerCase() ?? null;

/** The parse error for JSON that would not load, else ''. Blank is allowed: a new file. */
export function jsonError(text: string): string {
  if (!text.trim()) return '';
  try {
    JSON.parse(text);
    return '';
  } catch (e) {
    return String(e instanceof Error ? e.message : e);
  }
}
