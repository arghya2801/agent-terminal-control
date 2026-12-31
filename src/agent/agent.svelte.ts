/**
 * Agent sessions, one per agent tab. A session opens in the sidecar when App opens its tab
 * and closes with the tab. Its state is everything the sidecar has said, run through
 * `apply`; the manager hears only what the tab list shows.
 */
import { agentCatalog, agentClose, agentOpen, agentSend, Channel, servesPort, suggestSessionName } from '../lib/ipc';
import { sessionKey } from '../lib/agents';
import { countOutput, getTab, listTabs, markDone, onClosed, queuePrompt, sendText, setAgentHooks, setAgentState, setAgentTitle } from '../terminal/manager';
import { agentsOf, apply, emptyState, withSentImages, type AgentState } from './apply';
import { runTool } from './tools';
import { fileName } from './files';
import { idleCli, RESET_SLACK, resumeNow, RETRIES } from './idle';
import type { AgentEvent, AgentRequest, Answer, ChatItem, Command, Image, Model } from '../../sidecar/protocol';
import type { AgentProvider, SessionMeta, TabKey } from '../types';
import { planState } from '../lib/limits.svelte';
import { accountFor, appState, refresh } from '../lib/stores.svelte';

/** Each tab's session. `fresh`: nothing sent and nothing resumed, so the tab can still
 *  move to the other provider. `account`: the Claude account it runs as (#252). */
export const agents = $state<Record<string, AgentState & { fresh: boolean; account: string }>>({});

type Start = { session?: string | null; chat?: boolean; task?: string; model?: string; effort?: string; mode?: string; account?: string; resumeAt?: number };
interface Live {
  id: string | null;
  provider: AgentProvider;
  cwd: string;
  chat: boolean;
  channel: Channel<AgentEvent>;
  /** The mode to start in, set once the session is ready. */
  mode?: string;
  /** Sent once the session is ready: a task from the task box, or Reply before then. */
  queued: { text: string; images: string[] }[];
  /** The images of the manager's queued message, as data URLs, sent when it is. */
  images: string[];
  /** Images of sent messages, for their echoes, which carry only a count. */
  sent: string[][];
  /** The CLI's process, and when the session last did or was asked anything. */
  pid?: number;
  at: number;
  /** ATC sent the turn now running, or last run, to go on after a plan limit, and how many
   *  such turns were refused in a row without a new reset time. */
  continued: boolean;
  tries: number;
  /** A new session, titled by the rename model once its first turn ends. */
  unnamed: boolean;
  /** What the user let this chat's agent do with other tabs (#415). */
  granted: Set<string>;
  /** Calls of `ask` still to be answered. */
  asking: Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>;
}
const live = new Map<TabKey, Live>();

const stored = <T,>(k: string, fallback: T): T => {
  try {
    return JSON.parse(localStorage.getItem(k) ?? '') ?? fallback;
  } catch {
    return fallback;
  }
};
const store = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {}
};
/** How long after its last subagent an agent may take to start its closing turn, in ms. Codex
 *  starts none. */
const CLOSING = 3000;
const doing = (s: AgentState) => (s.working ? { activity: 'working' as const } : agentsOf(s) ? { activity: 'working' as const, agents: agentsOf(s) } : { activity: 'idle' as const });
const PREFS = 'atc.agentPrefs';
const prefs = stored<Partial<Record<AgentProvider, { model?: string }>>>(PREFS, {});
function remember(provider: AgentProvider | undefined, p: { model?: string }) {
  if (!provider) return;
  prefs[provider] = { ...prefs[provider], ...p };
  store(PREFS, prefs);
}

const COMMANDS = 'atc.commands';
const commandCache = stored<Record<string, Command[]>>(COMMANDS, {});
export const knownCommands = (provider: AgentProvider, cwd: string) => commandCache[`${provider}:${cwd}`] ?? commandCache[provider] ?? [];

export async function startAgent(key: TabKey, provider: AgentProvider, cwd: string, o: Start = {}) {
  if (live.has(key)) return;
  if (!o.session) o = { ...o, model: o.model ?? prefs[provider]?.model };
  o = { ...o, effort: o.effort ?? (appState.settings?.[provider].defaultEffort || undefined) };
  if (provider === 'claude') o = { ...o, account: o.account ?? accountFor(o.session ? `claude:${o.session}` : null) };
  agents[key] = { ...emptyState(), fresh: !o.session && !o.task, account: o.account ?? '', resumeAt: o.resumeAt ?? null };
  const channel = new Channel<AgentEvent>();
  const l: Live = { id: null, provider, cwd, chat: !!o.chat, channel, mode: o.mode, queued: o.task ? [{ text: o.task, images: [] }] : [], images: [], sent: [], at: Date.now(), continued: false, tries: 0, unnamed: !o.session && provider !== 'opencode', granted: new Set(), asking: new Map() };
  live.set(key, l);
  channel.onmessage = (ev) => receive(key, ev);
  try {
    const id = await agentOpen(provider, cwd, o, channel);
    // The tab closed while its session opened, which then has no tab to close it.
    if (live.get(key) !== l) return void agentClose(id).catch(() => {});
    l.id = id;
  } catch (e) {
    // A switch or resume may have started another session on this tab since.
    if (live.get(key) === l) receive(key, { t: 'exit', message: String(e instanceof Error ? e.message : e) });
  }
}

/** Move a fresh tab to the other provider: its empty session ends and one of the other
 *  CLI starts in its place, on `model`, or on the last one used there. A conversation
 *  cannot change provider. */
export function switchProvider(key: TabKey, provider: AgentProvider, model: string) {
  const l = live.get(key);
  if (!l || !agents[key]?.fresh || l.provider === provider) return;
  end(key);
  if (model) remember(provider, { model });
  setAgentState(key, { provider });
  void startAgent(key, provider, l.cwd, { chat: l.chat, model: model || undefined });
}

const catalogs = new Map<AgentProvider, Promise<Model[]>>();
/** A provider's models, for a fresh tab's picker; asked once. */
export function catalog(provider: AgentProvider): Promise<Model[]> {
  let asked = catalogs.get(provider);
  if (!asked) {
    asked = new Promise<Model[]>((resolve, reject) => {
      const channel = new Channel<AgentEvent>();
      channel.onmessage = (ev) => {
        if (ev.t === 'catalog') resolve(ev.models);
        else if (ev.t === 'exit') {
          channel.dispose();
          reject(new Error(ev.message ?? 'No models'));
        }
      };
      agentCatalog(provider, channel).catch(reject);
    });
    asked.catch(() => catalogs.delete(provider));
    catalogs.set(provider, asked);
  }
  return asked;
}

function receive(key: TabKey, ev: AgentEvent) {
  const s = agents[key];
  const l = live.get(key);
  if (!s || !l) return;
  apply(s, withSentImages(ev, s.items, l.sent));
  if (ev.t !== 'agents' && ev.t !== 'agentChat' && ev.t !== 'tools' && ev.t !== 'asked') l.at = Date.now();
  switch (ev.t) {
    case 'delta':
    case 'output':
      countOutput(key, ev.text.length);
      break;
    case 'ready':
    case 'dormant':
      if (ev.t === 'ready') store(COMMANDS, Object.assign(commandCache, { [`${l.provider}:${l.cwd}`]: ev.commands, [l.provider]: ev.commands }));
      setAgentState(key, doing(s));
      if (l.mode && l.mode !== s.mode) setMode(key, l.mode);
      l.mode = undefined;
      for (const q of l.queued.splice(0)) send(key, q.text, q.images);
      break;
    case 'process':
      l.pid = ev.pid;
      break;
    case 'limited': {
      const again = l.continued && !s.limit?.at;
      if (s.limit?.at) l.tries = 0;
      if (l.continued || appState.settings?.agent.resumeAtReset) {
        if (s.limit?.at) resumeAfterLimit(key, s.limit.at + RESET_SLACK);
        else if (again && l.tries < RETRIES.length) resumeAfterLimit(key, Date.now() + RETRIES[l.tries++] * 60_000);
      }
      break;
    }
    case 'session':
      setAgentState(key, { session: `${l.provider}:${ev.id}` });
      break;
    case 'context':
      if (s.sessionId) planState.context[`${l.provider}:${s.sessionId}`] = { used: ev.used, window: ev.window };
      break;
    case 'title':
      setAgentTitle(key, ev.title);
      break;
    case 'working': {
      if (!ev.on) dropAsks(key);
      // A subagent's question outlasts the turn.
      if (!s.requests.length) setAgentState(key, doing(s));
      if (!ev.on && l.unnamed && s.sessionId) {
        l.unnamed = false;
        if (appState.settings?.ui.autoName !== false) void autoName(key, `${l.provider}:${s.sessionId}`);
      }
      break;
    }
    case 'background': {
      const was = getTab(key)?.agents ?? 0;
      const waits = () => live.get(key) === l && !s.working && !s.exited && !s.requests.length;
      if (!waits() || was === agentsOf(s)) break;
      if (agentsOf(s)) setAgentState(key, doing(s));
      // The agent goes on with what its last subagent found, and finishes then.
      else setTimeout(() => waits() && getTab(key)?.agents && setAgentState(key, doing(s)), CLOSING);
      break;
    }
    case 'asked': {
      const a = l.asking.get(ev.call);
      l.asking.delete(ev.call);
      if (ev.error === undefined) a?.resolve(ev.data);
      else a?.reject(new Error(ev.error));
      break;
    }
    case 'call':
      void runTool(key, ev.tool, ev.args).then((a) => live.get(key) === l && op(key, { op: 'callResult', call: ev.call, ...a }));
      break;
    case 'request':
      setAgentState(key, { waiting: true });
      break;
    case 'resolved':
      if (!s.requests.length) setAgentState(key, s.working || agentsOf(s) ? doing(s) : { waiting: false });
      break;
    case 'exit':
      dropAsks(key);
      dropAsking(l);
      setAgentState(key, { exited: true, activity: null });
      l.channel.dispose();
      break;
  }
}

/** `sent`: the images pushed for this send, dropped if it fails so no later echo takes them. */
const op = (key: TabKey, o: Record<string, unknown>, sent?: string[]) => {
  const l = live.get(key);
  if (!l?.id) return;
  l.at = Date.now();
  void agentSend(l.id, o).catch((e) => {
    if (live.get(key) !== l) return;
    if (sent) l.sent = l.sent.filter((x) => x !== sent);
    receive(key, { t: 'error', message: String(e?.message ?? e) });
  });
};

/** Titles a new session through its agent's own rename, unless someone has named it. */
async function autoName(key: TabKey, session: string) {
  const named = (s?: SessionMeta) => !s || s.labelSource === 'custom' || s.labelSource === 'agentName' || !!getTab(key)?.customTitle || !!appState.settings?.projects.sessionNames[session];
  await refresh();
  const meta = appState.index.projects.flatMap((p) => p.sessions).find((s) => sessionKey(s) === session);
  if (named(meta)) return;
  try {
    const title = await suggestSessionName(meta!.file);
    if (!named(meta)) op(key, { op: 'rename', title });
  } catch (e) {
    console.warn('auto-name:', e);
  }
}

/** A message sent while the agent works waits for the turn to end, in the manager's queue,
 *  which sends it when the tab goes idle. Send now skips the wait. */
/** `images` are data URLs; the one copy the page keeps is the one it shows. */
export function send(key: TabKey, text: string, images: string[] = []) {
  const l = live.get(key);
  if (!l || (!text.trim() && !images.length)) return;
  if (agents[key]) agents[key].fresh = false;
  if (getTab(key)?.done) markDone(key, false);
  l.continued = false;
  if (!l.id || !(agents[key]?.ready || agents[key]?.dormant)) l.queued.push({ text, images });
  else if (agents[key].working) {
    const had = getTab(key)?.queued;
    // Nothing queued means any held images were cancelled with their text.
    l.images = [...(had ? l.images : []), ...images];
    queuePrompt(key, had ? `${had}\n\n${text}` : text || IMAGES);
  } else {
    if (images.length) l.sent.push(images);
    op(key, { op: 'send', text, images: images.map(toImage) }, images);
  }
}
/** A file that is no image carries its name: `data:text/plain;name=a.txt;base64,...`. */
const toImage = (url: string): Image => {
  const name = fileName(url);
  return { mediaType: url.slice(5, url.indexOf(';')), data: url.slice(url.indexOf(',') + 1), ...(name ? { name } : {}) };
};
/** Images held with the queued message. */
export const queuedImages = (key: TabKey) => live.get(key)?.images.length ?? 0;
/** The queue's text for a message of only images, which the queue shows. */
const IMAGES = '(images)';
export function interrupt(key: TabKey) {
  op(key, { op: 'interrupt' });
  stopStarted(key);
}
/** The agents a chat started stop with it. */
function stopStarted(key: TabKey) {
  for (const t of listTabs()) if (t.startedBy?.key === key && agents[t.key]?.working) interrupt(t.key);
}
/** Force send (Ctrl+X Ctrl+S). The agent gets the queue, with `text` added, without stopping
 *  the turn: Claude at its next step (`priority: 'next'`; `'now'` ended the turn without
 *  marking the next one working), Codex through `turn/steer`. */
export function sendNow(key: TabKey, text = '', images: string[] = []) {
  const l = live.get(key);
  if (!agents[key]?.working || !l?.id) return send(key, text, images);
  const had = getTab(key)?.queued;
  // Codex's and OpenCode's commands act on the thread, so they wait for the turn to end.
  if (l.provider !== 'claude' && /^\/(compact|review|undo|new|rename)\b/.test((had ?? text).trim())) return send(key, text, images);
  const held = had ? l.images.splice(0) : [];
  const all = [...held, ...images];
  const body = [had === IMAGES ? '' : had, text].filter((t) => t?.trim()).join('\n\n');
  if (!body && !all.length) return;
  queuePrompt(key, null);
  if (agents[key]) agents[key].fresh = false;
  if (getTab(key)?.done) markDone(key, false);
  if (all.length) l.sent.push(all);
  op(key, { op: 'send', text: body, images: all.map(toImage), priority: 'next' }, all);
}
export const stopTask = (key: TabKey, task: string) => op(key, { op: 'stopTask', task });
export const askBtw = (key: TabKey, question: string) => op(key, { op: 'btw', question });
/** OpenCode: `!command`, now, also during a turn. */
export function runShell(key: TabKey, command: string) {
  if (agents[key]) agents[key].fresh = false;
  op(key, { op: 'shell', command });
}
/** OpenCode: bring back what the last rewind took. */
export const redo = (key: TabKey) => op(key, { op: 'redo' });
let askedFor = 0;
/** OpenCode: calls one of the sidecar's `manage` functions and waits for its answer. */
export function ask<T = void>(key: TabKey, what: string, args: Record<string, unknown> = {}): Promise<T> {
  const l = live.get(key);
  if (!l?.id || agents[key]?.exited) return Promise.reject(new Error('This session has ended. Resume it first.'));
  // What the sidebar reads by itself does not keep an idle chat running.
  if (what !== 'tools' && what !== 'limits') l.at = Date.now();
  return new Promise((resolve, reject) => {
    const call = `ask-${++askedFor}`;
    l.asking.set(call, { resolve, reject });
    agentSend(l.id!, { op: 'ask', call, what, args }).catch((e) => (l.asking.delete(call), reject(e instanceof Error ? e : new Error(String(e)))));
  });
}
function dropAsking(l: Live) {
  for (const a of l.asking.values()) a.reject(new Error('The session ended'));
  l.asking.clear();
}
/** Cards ATC itself put up, for a tool of its own. */
const asks = new Map<string, { key: TabKey; grant: string | null; done: (a: Answer) => void }>();
let asked = 0;
/** Asks the user in the chat, once per `grant`: an Allow covers it from then on. */
export function askUser(key: TabKey, grant: string | null, request: Omit<AgentRequest, 'id'>): Promise<Answer> {
  if (grant && live.get(key)?.granted.has(grant)) return Promise.resolve({ allow: true });
  return new Promise((done) => {
    const id = `atc-${++asked}`;
    asks.set(id, { key, grant, done });
    receive(key, { t: 'request', request: { ...request, id } });
  });
}
function answerAsk(id: string, a: Answer) {
  const { key, grant, done } = asks.get(id)!;
  asks.delete(id);
  receive(key, { t: 'resolved', id });
  done(a);
  if (!a.allow || !grant) return;
  live.get(key)?.granted.add(grant);
  for (const [other, x] of [...asks]) if (x.key === key && x.grant === grant) answerAsk(other, a);
}
/** The turn that asked is over. */
function dropAsks(key: TabKey) {
  for (const [id, x] of [...asks]) if (x.key === key) answerAsk(id, { allow: false, message: 'the turn ended' });
}
export const answer = (key: TabKey, request: string, a: Answer) => (asks.has(request) ? answerAsk(request, a) : op(key, { op: 'answer', request, answer: a }));
export const setMode = (key: TabKey, mode: string) => op(key, { op: 'mode', mode });
export const setModel = (key: TabKey, model: string) => (remember(live.get(key)?.provider, { model }), op(key, { op: 'model', model }));
export const setWindow = (key: TabKey, tokens: number | null) => op(key, { op: 'window', tokens });
/** How full a session's context is, against the size picked for its chat. */
export function contextOf(key: TabKey | undefined, session: string | null | undefined) {
  const c = session ? planState.context[session] : undefined;
  const picked = key ? agents[key]?.window : null;
  return c && picked && picked < c.window ? { ...c, window: picked } : c;
}
export const setEffort = (key: TabKey, effort: string | null) => op(key, { op: 'effort', effort });
export const listFiles = (key: TabKey) => op(key, { op: 'files' });
/** Not through `op`: reading along does not keep an idle CLI running. */
export const readAgents = (key: TabKey, agent?: string) => {
  const id = live.get(key)?.id;
  if (id) void agentSend(id, agent ? { op: 'agentChat', agent } : { op: 'agents' }).catch(() => {});
};
/** Start a dormant session's CLI ahead of the first message, so its commands are listed. */
export function wake(key: TabKey) {
  const l = live.get(key);
  if (l) l.at = Date.now();
  if (!agents[key]?.dormant) return;
  // Once is enough: Codex sends nothing that clears it, and its tab is already ready.
  agents[key].dormant = false;
  op(key, { op: 'wake' });
}
/** Send "Continue" at `at`, once the plan limit has reset; null takes it back (#410). */
export function resumeAfterLimit(key: TabKey, at: number | null) {
  if (!agents[key]) return;
  agents[key].resumeAt = at;
  // So the saved tabs carry it.
  setAgentState(key, {});
}

/** Every 10 s: go on in tabs whose plan limit has reset, and stop CLIs idle for a while. */
function tick(now = Date.now()) {
  const idle = appState.settings?.agent.idleStopMinutes ?? 0;
  for (const [key, l] of live) {
    const s = agents[key];
    if (!s || !l.id) continue;
    if (s.resumeAt && now >= s.resumeAt && (s.ready || s.dormant)) {
      const go = resumeNow(s, now);
      resumeAfterLimit(key, null);
      if (go) {
        send(key, 'Continue where you left off.');
        l.continued = true;
      }
    } else if (idleCli(s, l.at, now, idle) && !getTab(key)?.queued) {
      l.at = now;
      // Its server, such as a dev server, would stop with it.
      void servesPort(l.pid ?? 0).then((serving) => {
        if (!serving && live.get(key) === l && idleCli(s, 0, now, idle)) void agentSend(l.id!, { op: 'sleep' }).catch(() => {});
      }, () => {});
    }
  }
}
setInterval(tick, 10_000);

/** Back to before `prompt`: Claude by its id, the others by the turn it started. */
export const rewind = (key: TabKey, prompt: ChatItem) => op(key, { op: 'rewind', to: prompt.turn ?? prompt.id });

/** Start a stopped tab's session again from its transcript. */
/** Run the tab as another Claude account: its CLI restarts and resumes the conversation. */
export function switchAccount(key: TabKey, account: string) {
  const l = live.get(key);
  const s = agents[key];
  if (!l || !s || s.account === account) return;
  if (s.working) return void (appState.error = 'Stop the turn first, then switch accounts');
  const session = s.sessionId;
  end(key);
  setAgentState(key, { exited: false, account });
  void startAgent(key, l.provider, l.cwd, { chat: l.chat, session, account, model: session ? undefined : s.model ?? undefined });
}

export function resume(key: TabKey) {
  const l = live.get(key);
  const session = agents[key]?.sessionId;
  const account = agents[key]?.account;
  if (!l || !agents[key]?.exited) return;
  end(key);
  setAgentState(key, { exited: false });
  void startAgent(key, l.provider, l.cwd, { chat: l.chat, session, account });
}

/** Sessions still closing, by tab, until their CLI has exited. */
const closing = new Map<TabKey, Promise<void>>();
/** Settles once the tab's last session has let go of its transcript, so a terminal can
 *  resume it without two writers (#227). */
export const whenClosed = (key: TabKey) => closing.get(key) ?? Promise.resolve();

/** End a tab's session; it stays on disk to resume. */
function end(key: TabKey) {
  const l = live.get(key);
  if (!l) return;
  dropAsks(key);
  dropAsking(l);
  live.delete(key);
  l.channel.dispose();
  if (l.id) {
    const done: Promise<void> = agentClose(l.id).catch(() => {}).finally(() => closing.get(key) === done && closing.delete(key));
    closing.set(key, done);
  }
  delete agents[key];
}
onClosed((key) => {
  stopStarted(key);
  end(key);
});

setAgentHooks({
  send: (key, text) => {
    const images = live.get(key)?.images.splice(0) ?? [];
    send(key, images.length && text === IMAGES ? '' : text, images);
  },
});
