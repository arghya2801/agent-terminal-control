import { fromAgent } from './sender';
import type { SubAgent, AgentEvent, AgentRequest, BackgroundTask, ChatItem, Command, Model, Step } from '../../sidecar/protocol';

/** Everything the chat view shows for one session, built only from sidecar events. */
export interface AgentState {
  items: ChatItem[];
  requests: AgentRequest[];
  commands: Command[];
  models: Model[];
  modes: string[];
  model: string | null;
  mode: string | null;
  /** Null is the CLI's default. */
  effort: string | null;
  /** The context size picked for this chat (Claude), or null. */
  window: number | null;
  sessionId: string | null;
  ready: boolean;
  working: boolean;
  /** When the current turn started, for the timer. */
  since: number;
  exited: boolean;
  /** Resumed, with no CLI running yet: sending starts one. */
  dormant: boolean;
  plan: Step[];
  background: BackgroundTask[];
  /** A rewind that can still be undone (OpenCode). */
  undone: boolean;
  /** Goes up when an OpenCode MCP server, skill or plugin changed. */
  toolsAt: number;
  /** The last /btw side question, until dismissed. */
  btw: { question: string; answer?: string; error?: string } | null;
  /** The last turn stopped at the plan limit, which resets at `at` when that is known. */
  limit: { at: number | null } | null;
  /** When to send "Continue", once the limit has reset (#410). */
  resumeAt: number | null;
  /** What Claude expects you to say next, until a turn starts or you dismiss it. */
  suggestion: string | null;
  /** For the `@` menu, as the last `files` answer listed them. */
  files: string[];
  /** The chat's subagents, and the conversation of the one the sidebar shows (#389). */
  subagents: SubAgent[];
  agentChat: { agent: string; items: ChatItem[] } | null;
}

export function emptyState(): AgentState {
  return { items: [], requests: [], commands: [], models: [], modes: [], model: null, mode: null, effort: null, window: null, sessionId: null, ready: false, working: false, since: 0, exited: false, dormant: false, plan: [], background: [], undone: false, toolsAt: 0, btw: null, limit: null, resumeAt: null, suggestion: null, files: [], subagents: [], agentChat: null };
}

/** Its own background agents, which it waits for once its turn is over (#351, #423): `local_agent`,
 *  `local_workflow` or a teammate. Not a command, so a dev server keeps no tab busy. */
export const agentsOf = (s: Pick<AgentState, 'background'>) => s.background.filter((b) => /agent|workflow|teammate/.test(b.kind)).length;

let notices = 0;
/** A notice, unless it repeats the last one: a failed start reports itself as a result,
 *  then again as the exit. */
function notify(s: AgentState, text: string, error = false, extra?: Partial<ChatItem>) {
  const last = s.items.at(-1);
  if (last?.kind === 'notice' && last.text?.includes(text.replace(/^.*?: /, ''))) return;
  s.items.push({ id: `notice-${++notices}`, kind: 'notice', text, error, ...extra });
}

/** How much of a running command's output the page keeps. */
const LIVE_OUTPUT = 8192;

/** The echo of a message the page sent carries only how many images it had (#229): the
 *  first echo takes the oldest images in `sent`, and a repeat of it leaves them alone. */
export function withSentImages(ev: AgentEvent, items: ChatItem[], sent: string[][]): AgentEvent {
  if (ev.t !== 'item' || !ev.item.sentImages) return ev;
  const { sentImages: _, ...item } = ev.item;
  return { ...ev, item: items.some((i) => i.id === item.id) ? item : { ...item, images: (sent.shift() ?? []).filter((u) => u.startsWith('data:image/')) } };
}

/** Apply one event in place. Items are matched by id, so a streamed draft, its final text
 *  and a tool's result all land on the same item. */
export function apply(s: AgentState, ev: AgentEvent, now = Date.now()) {
  // Streamed text and results land on the newest items, so look from the end.
  const find = (id: string) => s.items.findLast((i) => i.id === id);
  switch (ev.t) {
    case 'ready':
      Object.assign(s, { commands: ev.commands, models: ev.models, modes: ev.modes, ready: true, dormant: false });
      if (ev.model) s.model = ev.model;
      if (ev.mode) s.mode = ev.mode;
      if (ev.effort !== undefined) s.effort = ev.effort;
      return;
    case 'session':
      s.sessionId = ev.id;
      return;
    case 'history': {
      // Applied to plain arrays, then assigned once: one event at a time through the
      // reactive state made opening a long transcript slow (#229).
      const draft = { ...s, items: s.items.slice(), requests: s.requests.slice(), plan: s.plan.slice() };
      // No clock: what has no time of its own shows none.
      for (const e of ev.events) apply(draft, e, 0);
      Object.assign(s, draft);
      return;
    }
    case 'clear':
      Object.assign(s, { items: [], requests: [], plan: [], suggestion: null, subagents: [], agentChat: null, undone: false });
      return;
    case 'dormant':
      s.dormant = true;
      return;
    case 'rewound': {
      const at = s.items.findIndex((i) => i.id === ev.to);
      if (at >= 0) s.items.splice(at);
      s.requests = [];
      s.suggestion = null;
      s.undone = !!ev.redo;
      return;
    }
    case 'kept':
      s.undone = false;
      return;
    case 'tools':
      s.toolsAt++;
      return;
    case 'item': {
      const said = ev.item.kind === 'user' ? fromAgent(ev.item.text ?? '') : null;
      const item: ChatItem = said ? { ...ev.item, ...said, kind: 'message' } : ev.item;
      const had = find(item.id);
      if (had) Object.assign(had, item);
      else if (item.kind === 'notice') notify(s, item.text ?? '', item.error, item.rewindTo ? { rewindTo: item.rewindTo } : undefined);
      else s.items.push(now && (item.kind === 'user' || item.kind === 'turn') ? { at: now, ...item } : { ...item });
      return;
    }
    case 'delta': {
      const had = find(ev.id);
      if (had) had.text = (had.text ?? '') + ev.text;
      else s.items.push({ id: ev.id, kind: ev.kind, text: ev.text, parent: ev.parent });
      return;
    }
    case 'output': {
      const had = find(ev.id);
      // The tail is what shows while it runs; the result brings the whole output.
      const out = (had?.output ?? '') + ev.text;
      if (had) had.output = out.length > LIVE_OUTPUT ? `[earlier output cut]\n${out.slice(-LIVE_OUTPUT)}` : out;
      return;
    }
    case 'result': {
      const had = find(ev.id);
      if (had) Object.assign(had, { output: ev.output, error: ev.error, declined: ev.declined, done: true });
      return;
    }
    case 'progress': {
      const had = find(ev.id);
      if (had) had.seconds = ev.seconds;
      return;
    }
    case 'working':
      if (ev.on && !s.working) s.since = now;
      if (ev.on) s.suggestion = s.limit = s.resumeAt = null;
      s.working = ev.on;
      return;
    case 'request':
      s.requests.push(ev.request);
      return;
    case 'resolved':
      s.requests = s.requests.filter((r) => r.id !== ev.id);
      return;
    case 'model':
      s.model = ev.model;
      return;
    case 'mode':
      s.mode = ev.mode;
      return;
    case 'window':
      s.window = ev.tokens;
      break;
    case 'effort':
      s.effort = ev.effort;
      return;
    case 'plan':
      s.plan = ev.steps;
      return;
    case 'background':
      s.background = ev.tasks;
      return;
    case 'btw':
      s.btw = { question: ev.question, answer: ev.answer, error: ev.error };
      return;
    case 'limited':
      // A reset time already past would resume, and fail, in a loop.
      s.limit = { at: ev.resetsAt && ev.resetsAt > now ? ev.resetsAt : null };
      return;
    case 'process':
      // Codex sends no second `ready` when a message starts its CLI again.
      if (s.ready) s.dormant = false;
      return;
    case 'suggestion':
      if (!s.working) s.suggestion = ev.text;
      return;
    case 'files':
      s.files = ev.files;
      return;
    case 'agents':
      s.subagents = ev.agents;
      return;
    case 'agentChat': {
      const chat = emptyState();
      for (const e of ev.events) apply(chat, e, 0);
      s.agentChat = { agent: ev.agent, items: chat.items };
      return;
    }
    case 'error':
      notify(s, ev.message, true);
      return;
    case 'exit':
      Object.assign(s, { exited: true, working: false, requests: [], background: [] });
      if (ev.message) notify(s, ev.message, true);
      return;
  }
}
