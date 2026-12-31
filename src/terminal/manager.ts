/**
 * Owns every live `Terminal`, outside the framework. Svelte renders an empty wrapper and
 * this module appends panes into it; a component holding a `Terminal` could have it
 * re-created by the reconciler, destroying scrollback and orphaning the PTY.
 *
 * Two rules that are expensive to rediscover:
 *
 * - `term.onData` must be wired before `pty_spawn`. ConPTY stalls at startup until a
 *   terminal answers its cursor-position request, and xterm only answers if listening.
 * - At most `gpuTabs` (a setting, 4 by default) recently used tabs hold a WebGL context; WebView2 caps them at
 *   ~16 and silently kills the oldest beyond that.
 */

import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import { moveItem } from '../lib/dragReorder';
import '@xterm/xterm/css/xterm.css';

import { Channel, ptyAck, ptyBusy, ptyKill, ptyResize, ptySpawn, ptyWrite } from '../lib/ipc';
import { isCopy, isNativePaste, newlineInput, matchChord, type Action } from '../lib/keymap';
import { decodeOsc52 } from '../lib/osc52';
import { clearChatFind, findInChat } from '../agent/find';
import type { Palette } from '../lib/theme';
import { blockedScreen, claudeTitle, codexAgentsRun, tabMark, usableTitle, waitingAgents, type Activity, type TabMark } from '../lib/format';
import { isWaiting } from '../lib/triage';
import { cycleIndex } from './cycle';
import type { AgentProvider, SessionMeta, Dims, PtyEvent, SpawnOpts, TabKey, TerminalSettings } from '../types';
import {
  debounce,
  dimsChanged,
  isUsableDims,
  nearestFirst,
  paneStyle,
  showIn,
  slotOf,
  withoutTab,
  type Panes,
  panesNeedingResize,
} from './paneGroup';
import {
  defaultFontFamily,
  defaultFontSize,
  defaultScrollback,
  defaultPalette,
  defaultTheme,
  xtermTheme,
  searchDecorations,
} from './theme';

/** Ack once this many unacked bytes accumulate. Matches the Go backpressure window. */
const ACK_BATCH = 64 * 1024;
const RESIZE_DEBOUNCE_MS = 50;
const utf8 = new TextEncoder();

export interface Tab {
  provider: AgentProvider | null;
  /** The Claude account the tab's CLI runs as; '' is the ~/.claude login (#252). */
  account: string;
  boundSession: string | null;
  existingSessions: string[];
  codexSequence: number | null;
  key: TabKey;
  title: string;
  /** Set by the running program through OSC 0/2, e.g. Claude Code's session name. */
  autoTitle: string | null;
  /** Set by the user; wins over everything else. */
  customTitle: string | null;
  /** Claude Code's state, read from its title; null when Claude is not running. */
  activity: Activity | null;
  /** While working: its own turn is over, and it waits for this many of its agents. */
  agents: number;
  /** The session name Claude shows in its title, used to find the sidebar row. */
  claudeName: string | null;
  /** Something happened in this tab while it was in the background; cleared on focus. */
  attention: boolean;
  /** An agent tab's card waits for an answer. Unlike `attention`, focus does not clear it. */
  asking: boolean;
  /** Moved out of "Waiting on you" by the user; cleared when the agent starts working. */
  done: boolean;
  /** The chat whose agent started this one, and its title then (#415). The key is null after a restart. */
  startedBy: { key: TabKey | null; title: string } | null;
  /** Typed in for the agent once it stops working (#158); dropped if the tab exits. */
  queued: string | null;
  /** Canonical key of the sidebar project this tab belongs to, if any. */
  projectKey: string | null;
  /** When the tab was opened. Identifies which session Claude went on to create. */
  startedAt: number;
  /** When output last arrived, for the Open view. Not reactive: read on the view's tick. */
  lastOutputAt: number;
  /** Directory the shell started in; null for the default. Kept to reopen the tab. */
  cwd: string | null;
  /** Null for an agent tab: its chat runs in the sidecar, not in a terminal. */
  term: Terminal | null;
  fit: FitAddon | null;
  search: SearchAddon | null;
  container: HTMLDivElement;
  ptyId: string | null;
  exited: boolean;
  exitCode: number | null;
  /** Dimensions applied to this terminal and its PTY. Per tab, not global: a new tab
   *  must be sized on arrival even though pane geometry is unchanged. */
  dims: Dims | null;
  /** Bytes written but not yet acked to Go, which releases backpressure. */
  unacked: number;
  /** PTY events; disposed on close so Go's late output and exit are dropped. */
  channel?: Channel<PtyEvent>;
  /** The state the sidebar shows, and since when: "waiting 12m", and who waited longest. */
  mark: TabMark;
  markSince: number;
  /** When the agent last stopped, kept through its exit and saved for the next launch (#346);
   *  null while it works. */
  stoppedAt: number | null;
  /** Output bytes per BUCKET_MS, oldest first, ending at `bucketAt`. */
  buckets: number[];
  bucketAt: number;
}

const BUCKET_MS = 10_000;
const BUCKETS = 30;

const tabs = new Map<TabKey, Tab>();
/** The focused tab: the one in the focused pane. */
let activeKey: TabKey | null = null;
/** What each pane shows; the right one only while split (#21). */
let panes: Panes<TabKey> = [null, null];
let focusedPane: 0 | 1 = 0;
/** WebGL contexts by tab, least recently activated first. Kept across switches:
 *  recreating one (and its glyph atlas) on every switch made switching lag (#117). */
const webgl = new Map<TabKey, WebglAddon>();
let wrapper: HTMLElement | null = null;
/** Latest settings-driven appearance; theme.ts stays the fallback. */
let termOptions: TerminalSettings = {
  fontFamily: defaultFontFamily,
  fontSize: defaultFontSize,
  scrollback: defaultScrollback,
  cursorStyle: 'bar',
  cursorBlink: true,
  lineHeight: 1,
  shell: 'auto',
  loadProfile: true,
  // Well under WebView2's limit of about 16 contexts.
  gpuTabs: 4,
};
/** App zoom. The UI zooms with CSS `zoom`, which xterm cannot measure through (rows come
 *  out wrong and the prompt drops below a blank band), so the terminal area cancels it
 *  and scales its font instead. */
let zoom = 1;
const zoomedFontSize = () => termOptions.fontSize * zoom;
/** Latest palette, so a tab opened after a theme change is born with the right colours. */
let termTheme: ITheme = defaultTheme;
let termPalette: Palette = defaultPalette;

type Listener = () => void;
const listeners = new Set<Listener>();
type ChordListener = (action: Action) => void;
const chordListeners = new Set<ChordListener>();
export type AttentionReason = 'finished' | 'blocked' | 'bell';
type AttentionListener = (tab: Tab, reason: AttentionReason) => void;
const attentionListeners = new Set<AttentionListener>();

/**
 * Notified when Claude finishes a turn, or a program rings the bell, in a tab the user
 * is not looking at: a background tab, or any tab while the window is unfocused.
 */
export function onAttention(fn: AttentionListener): () => void {
  attentionListeners.add(fn);
  return () => attentionListeners.delete(fn);
}

function flagAttention(tab: Tab, reason: AttentionReason) {
  const background = tab.key !== activeKey;
  if (!background && document.hasFocus()) return;
  // The focused tab needs no badge; it only needs the notification.
  if (background) tab.attention = true;
  for (const l of attentionListeners) l(tab, reason);
}

const blockTimers = new Map<TabKey, ReturnType<typeof setTimeout>>();
let detectBlocked = true;
/** Settings > Advanced > Detect questions. Off clears what was detected. */
export function setBlockedDetection(on: boolean) {
  if (on === detectBlocked) return;
  detectBlocked = on;
  for (const t of tabs.values()) if (t.term) watchBlocked(t);
}
/** Tabs whose agent just stopped working: "finished" unless the screen shows a question. */
const finishing = new Set<TabKey>();

/** The rows on screen, ignoring where the user has scrolled. */
function visibleText(term: Terminal): string {
  const b = term.buffer.active;
  const rows: string[] = [];
  for (let i = b.baseY; i < b.baseY + term.rows; i++) rows.push(b.getLine(i)?.translateToString(true) ?? '');
  return rows.join('\n');
}

/** Once a terminal agent's output settles, read its screen for a question or permission prompt.
 *  Claude's spinner never settles, so while it works the screen is read once a second. */
function watchBlocked(tab: Tab) {
  const spinning = tab.provider !== 'codex' && tab.activity === 'working';
  if (spinning && blockTimers.has(tab.key)) return;
  clearTimeout(blockTimers.get(tab.key));
  blockTimers.set(tab.key, setTimeout(() => {
    blockTimers.delete(tab.key);
    if (tabs.get(tab.key) !== tab || !tab.term) return;
    const agent = tab.provider === 'codex' || tab.provider === 'opencode' ? tab.provider : tab.activity !== null ? 'claude' : null;
    // Claude's spinner outranks the screen; the others' approval shows while the session works.
    const asking = detectBlocked && !!agent && !tab.exited && (agent !== 'claude' || tab.activity !== 'working') && blockedScreen(visibleText(tab.term), agent, tab.autoTitle ?? '');
    const finished = finishing.delete(tab.key);
    // Codex's and OpenCode's count comes from their session files.
    const waits = agent !== 'claude' ? tab.agents : detectBlocked && tab.activity === 'working' ? waitingAgents(visibleText(tab.term)) : 0;
    if (waits === tab.agents && asking === tab.asking && (asking || !finished)) return;
    tab.agents = waits;
    const asked = tab.asking;
    tab.asking = asking;
    if (asking && !asked) flagAttention(tab, 'blocked');
    else if (finished) flagAttention(tab, 'finished');
    notify();
  }, spinning ? 1000 : 250));
}

/** Svelte subscribes here; the manager never imports Svelte. */
export function onChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function notify() {
  const now = Date.now();
  for (const t of tabs.values()) {
    const mark = tabMark(t);
    if (mark !== t.mark) {
      // Only a restored tab is open with a stop time.
      t.markSince = t.mark === 'open' && mark === 'idle' ? (t.stoppedAt ?? now) : now;
      t.mark = mark;
      if (isWaiting(mark)) t.stoppedAt = t.markSince;
      else if (mark !== 'exited') t.stoppedAt = null;
      if (mark === 'exited') t.queued = null;
      if ((mark === 'idle' || mark === 'attention' || mark === 'agents') && t.queued) {
        const text = t.queued;
        t.queued = null;
        // After this notify: sendText notifies again.
        setTimeout(() => sendText(t.key, text));
      }
      if (mosaic) layout();
    }
  }
  for (const l of listeners) l();
}

/** Shift the output history up to `now`, so silence reads as zeros. */
function roll(tab: Tab, now: number) {
  const at = Math.floor(now / BUCKET_MS);
  for (let i = Math.min(BUCKETS, at - tab.bucketAt); i > 0; i--) {
    tab.buckets.shift();
    tab.buckets.push(0);
  }
  tab.bucketAt = at;
}

/** Output bytes per 10 s over the last 5 minutes, oldest first. */
export function outputHistory(key: TabKey): number[] {
  const tab = tabs.get(key);
  if (!tab) return [];
  roll(tab, Date.now());
  return [...tab.buckets];
}

/** Put tab `from` where tab `to` is (#74). The Map's order is the tab bar's order. */
export function moveTab(from: TabKey, to: TabKey) {
  const keys = [...tabs.keys()];
  const order = moveItem(keys, keys.indexOf(from), keys.indexOf(to));
  if (order === keys) return;
  const entries = order.map((k) => [k, tabs.get(k)!] as const);
  tabs.clear();
  for (const [k, t] of entries) tabs.set(k, t);
  notify();
}

export function listTabs(): Tab[] {
  return [...tabs.values()];
}
export function getActiveKey(): TabKey | null {
  return activeKey;
}
export function getTab(key: TabKey): Tab | undefined {
  return tabs.get(key);
}

/**
 * Notified when an app chord is pressed while the terminal has focus.
 *
 * xterm owns the keyboard when focused, and -- more importantly -- forwards whatever it
 * handles to the PTY. Listening on `window` would therefore fire the app action *and*
 * send the keystroke to the shell. Chords are matched inside xterm's own interceptor
 * instead, where returning false consumes them outright.
 */
export function onChord(fn: ChordListener): () => void {
  chordListeners.add(fn);
  return () => chordListeners.delete(fn);
}

export function mount(el: HTMLElement) {
  wrapper = el;
  el.style.zoom = String(1 / zoom);
  const ro = new ResizeObserver(scheduleFit);
  ro.observe(el);
  // Re-fit after fonts load, or the first measurement uses fallback metrics.
  document.fonts?.ready.then(() => scheduleFit());
}

/** A tab's pane, laid out by `layout` like every other. */
function paneContainer(key: TabKey): HTMLDivElement {
  if (!wrapper) throw new Error('terminal manager not mounted');
  const container = document.createElement('div');
  Object.assign(container.style, paneStyle(null));
  // In the mosaic a click picks the tile and leaves the mosaic; xterm never sees it.
  container.addEventListener('mousedown', (e) => {
    if (!mosaic) return;
    e.preventDefault();
    e.stopPropagation();
    mosaic = false;
    activate(key);
  }, true);
  // Clicking into the other half of a split focuses that pane.
  container.addEventListener('focusin', () => {
    if (activeKey !== key && slotOf(panes, key) !== null) activate(key);
  });
  wrapper.appendChild(container);
  return container;
}

/**
 * Focus an existing tab for `key`, or create an agent tab: a pane with no terminal, which
 * App fills with the chat. Its state comes from `setAgentState`, not from a title. One that
 * an agent started stays in the background.
 */
export function openAgentTab(key: TabKey, title: string, cwd: string | null, projectKey: string | null, provider: AgentProvider, account = '', startedBy: Tab['startedBy'] = null): Tab {
  const existing = tabs.get(key);
  if (existing) {
    activate(key);
    return existing;
  }
  const container = paneContainer(key);
  // The wrapper cancels the page zoom for xterm's sake; the chat wants it back.
  container.style.zoom = String(zoom);
  const now = Date.now();
  const tab: Tab = {
    provider, account, boundSession: key.startsWith('session:') ? key.slice(8) : null, existingSessions: [], codexSequence: null,
    key, title, autoTitle: null, customTitle: null, activity: null, agents: 0, claudeName: null, attention: false, asking: false, done: false, startedBy,
    queued: null, projectKey, startedAt: now, lastOutputAt: now, cwd, term: null, fit: null, search: null, container,
    ptyId: null, exited: false, exitCode: null, dims: null, unacked: 0, mark: 'open', markSince: now, stoppedAt: null,
    buckets: new Array(BUCKETS).fill(0), bucketAt: Math.floor(now / BUCKET_MS),
  };
  tabs.set(key, tab);
  if (startedBy) {
    layout();
    notify();
  } else activate(key);
  return tab;
}

/** What an agent tab's session reports: its state, its session id, that it exited. `agents`:
 *  it works only through that many of its own. */
export function setAgentState(key: TabKey, s: { activity?: Activity | null; agents?: number; session?: string; exited?: boolean; waiting?: boolean; provider?: AgentProvider; account?: string }) {
  const tab = tabs.get(key);
  if (!tab || tab.term) return;
  if (s.provider) tab.provider = s.provider;
  if (s.account !== undefined) tab.account = s.account;
  // A question or a permission pauses the turn: the tab waits on the user, and says so once.
  if (s.waiting) {
    tab.activity = 'idle';
    tab.agents = 0;
    tab.asking = true;
    flagAttention(tab, 'blocked');
  } else if (s.activity !== undefined) {
    tab.asking = false;
    if (tab.activity === 'working' && s.activity === 'idle') {
      // The chat that started it takes the answer, so it does not wait on you.
      if (tab.startedBy?.key && tabs.get(tab.startedBy.key)?.activity === 'working') tab.done = true;
      else flagAttention(tab, 'finished');
    }
    if (s.activity === 'working') tab.attention = false;
    tab.activity = s.activity;
    tab.agents = s.agents ?? 0;
  }
  if (s.session) tab.boundSession = s.session;
  if (s.waiting === false) tab.asking = false;
  if (s.exited !== undefined) tab.exited = s.exited;
  notify();
}

/** An agent tab's name from its session as the index knows it (#284). A name the user gave
 *  the tab still wins. */
export function setAgentTitle(key: TabKey, title: string) {
  const tab = tabs.get(key);
  if (!tab || tab.term || tab.autoTitle === title) return;
  tab.autoTitle = title;
  notify();
}

/** Output an agent tab received, for the Open view's graph. Read on its tick, so no notify. */
export function countOutput(key: TabKey, n: number) {
  const tab = tabs.get(key);
  if (!tab) return;
  tab.lastOutputAt = Date.now();
  roll(tab, tab.lastOutputAt);
  tab.buckets[BUCKETS - 1] += n;
}

/** What the manager asks of the agent store, which imports the manager and not the
 *  reverse: Reply and queued prompts. */
let agentHooks: { send: (key: TabKey, text: string) => void } = { send: () => {} };
export function setAgentHooks(h: typeof agentHooks) {
  agentHooks = h;
}

type CloseListener = (key: TabKey) => void;
const closeListeners = new Set<CloseListener>();
/** Called as a tab closes, so its agent session can end with it. */
export function onClosed(fn: CloseListener): () => void {
  closeListeners.add(fn);
  return () => closeListeners.delete(fn);
}

/** Focus an existing tab for `key`, or create and spawn a new one. */
export async function openTab(
  key: TabKey,
  title: string,
  opts: Omit<SpawnOpts, 'cols' | 'rows'>,
  projectKey: string | null = null,
  provider: AgentProvider | null = null,
  existingSessions: string[] = [],
): Promise<Tab> {
  const existing = tabs.get(key);
  if (existing) {
    activate(key);
    return existing;
  }

  const container = paneContainer(key);

  const term = new Terminal({
    fontFamily: termOptions.fontFamily,
    fontSize: zoomedFontSize(),
    theme: termTheme,
    scrollback: termOptions.scrollback,
    cursorBlink: termOptions.cursorBlink,
    cursorStyle: termOptions.cursorStyle,
    lineHeight: termOptions.lineHeight,
    allowProposedApi: true, // required by addon-unicode11
  });

  const unicode = new Unicode11Addon();
  term.loadAddon(unicode);
  // Correct widths for the box-drawing and emoji in Claude Code's TUI.
  term.unicode.activeVersion = '11';

  const fit = new FitAddon();
  const search = new SearchAddon();
  term.loadAddon(fit);
  term.loadAddon(search);

  // Returning false stops xterm both handling the key and forwarding it to the PTY. It
  // does not stop DOM propagation, so without stopPropagation the window listener runs
  // the same chord a second time -- which cancels out every toggle.
  term.attachCustomKeyEventHandler((e) => {
    // Let the browser run its native paste, which xterm turns into a bracketed paste.
    // Otherwise Ctrl+V goes out as ^V, which Claude Code only reads as "paste an image".
    if (isNativePaste(e, term.modes.bracketedPasteMode)) return false;
    if (isCopy(e, term.hasSelection())) {
      e.preventDefault();
      e.stopPropagation();
      void writeClipboard(term.getSelection());
      term.clearSelection();
      return false;
    }
    // Codex gets a real Shift+Enter key record rather than LF: it reads Windows key
    // events, and ConPTY turns LF into plain Enter, which submits (#82). A non-null
    // activity means Claude is running, even if the user started it by hand. OpenCode takes
    // LF as Claude does; the key record submits there.
    const agent = tab.provider === 'codex' ? 'codex' : tab.provider === 'opencode' || tab.activity !== null ? 'claude' : null;
    const newline = newlineInput(e, agent);
    if (newline !== null) {
      e.preventDefault();
      e.stopPropagation();
      if (tab.ptyId) void ptyWrite(tab.ptyId, newline);
      return false;
    }
    const action = matchChord(e);
    if (!action) return true;
    e.preventDefault();
    e.stopPropagation();
    for (const l of chordListeners) l(action);
    return false;
  });

  term.open(container);

  // Claude Code copies a selection by emitting OSC 52 (and, on Windows, by also spawning
  // a slow powershell Set-Clipboard that can time out). xterm ignores OSC 52 unless
  // handled, which made copies arrive late or not at all.
  term.parser.registerOscHandler(52, (data) => {
    const text = decodeOsc52(data);
    if (text !== null) void writeClipboard(text);
    return true;
  });

  // Image-only clipboard: the native paste has no text, so forward ^V and let Claude
  // Code read the image itself.
  term.textarea?.addEventListener('paste', (e) => {
    const cd = e.clipboardData;
    if (!cd || cd.getData('text/plain') || !term.modes.bracketedPasteMode) return;
    if (cd.files.length > 0 || [...cd.types].includes('Files')) {
      if (tab.ptyId) void ptyWrite(tab.ptyId, '\x16');
    }
  });

  const tab: Tab = {
    provider, boundSession: key.startsWith('session:') ? key.slice(8) : null,
    existingSessions, codexSequence: null,
    key,
    title,
    account: opts.account ?? '',
    autoTitle: null,
    customTitle: null,
    activity: null,
    agents: 0,
    claudeName: null,
    attention: false,
    asking: false,
    done: false, startedBy: null,
    queued: null,
    projectKey,
    startedAt: Date.now(),
    lastOutputAt: Date.now(),
    cwd: opts.cwd ?? null,
    term,
    fit,
    search,
    container,
    ptyId: null,
    exited: false,
    exitCode: null,
    dims: null,
    unacked: 0,
    mark: 'open',
    markSince: Date.now(),
    stoppedAt: null,
    buckets: new Array(BUCKETS).fill(0),
    bucketAt: Math.floor(Date.now() / BUCKET_MS),
  };
  tabs.set(key, tab);

  term.onBell(() => {
    // Codex rings at the end of its own turn, with its agents still at work (#423).
    if (tab.provider !== 'codex' || !codexAgentsRun(visibleText(term))) flagAttention(tab, 'bell');
    watchBlocked(tab);
    notify();
  });

  term.onTitleChange((t) => {
    const claude = claudeTitle(t);
    const { autoTitle, activity: was, claudeName } = tab;
    // The status glyph is drawn by StatusDot; keeping it here showed it twice.
    tab.autoTitle = claude?.name || usableTitle(tab.provider === 'opencode' ? t.replace(/^OC \| /, '') : t);
    if (tab.provider === 'codex' || tab.provider === 'opencode') { watchBlocked(tab); if (tab.autoTitle !== autoTitle) notify(); return; }
    tab.activity = claude?.activity ?? null;
    if (was === 'working' && tab.activity === 'idle') finishing.add(tab.key);
    watchBlocked(tab);
    tab.claudeName = claude?.name ?? null;
    // Claude's spinner retitles many times a second; only a real change needs a sync.
    if (tab.autoTitle !== autoTitle || tab.activity !== was || tab.claudeName !== claudeName) notify();
  });

  // Must be visible and laid out before measuring: FitAddon reads zero from a hidden
  // container, and measuring in the insertion frame yields the pre-layout size. Either
  // spawns at the wrong width and garbles a replaying session on the resize that follows.
  activate(key);
  await nextLayout();
  if (tabs.get(key) !== tab) return tab;
  const dims = measure(tab);
  // Size the emulator to match what the PTY is about to be spawned with. Without this
  // the Terminal keeps xterm's 80x24 default while the shell writes at the pane's real
  // width, and a resumed session wraps into garbage until the window is nudged.
  applyDims(tab, dims);

  // --- input path. MUST be wired before pty_spawn (see the module comment).
  term.onData((d) => {
    if (tab.done && d.includes('\r')) markDone(tab.key, false);
    if (tab.ptyId) void ptyWrite(tab.ptyId, d);
  });
  term.onBinary((d) => {
    if (tab.ptyId) void ptyWrite(tab.ptyId, d);
  });

  // --- output path
  const channel = tab.channel = new Channel<PtyEvent>();
  channel.onmessage = (msg) => {
    if (msg.t === 'o') {
      tab.lastOutputAt = Date.now();
      roll(tab, tab.lastOutputAt);
      tab.buckets[BUCKETS - 1] += msg.d.length;
      if (tab.provider || tab.activity !== null) watchBlocked(tab);
      // The callback fires once xterm has parsed the payload: the honest ack point.
      term.write(msg.d, () => {
        tab.unacked += utf8.encode(msg.d).byteLength;
        if (tab.unacked >= ACK_BATCH && tab.ptyId) {
          const n = tab.unacked;
          tab.unacked = 0;
          void ptyAck(tab.ptyId, n).catch(() => {});
        }
      });
    } else if (msg.t === 'x') {
      tab.exited = true;
      tab.exitCode = msg.code;
      term.write(`\r\n\x1b[90m[process exited${msg.code === null ? '' : ` with ${msg.code}`}]\x1b[0m\r\n`);
      notify();
    } else if (msg.t === 'e') {
      term.write(`\r\n\x1b[31m[error: ${msg.msg}]\x1b[0m\r\n`);
      notify();
    }
  };

  const ptyId = await ptySpawn({ ...opts, cols: dims.cols, rows: dims.rows, shell: termOptions.shell, noProfile: !termOptions.loadProfile || !!opts.initialCommand }, channel);
  // Closed while spawning: closeTab had no id to kill.
  if (tabs.get(key) !== tab) {
    channel.dispose();
    void ptyKill(ptyId).catch(() => {});
    return tab;
  }
  tab.ptyId = ptyId;
  notify();
  return tab;
}

/** Apply recorded Codex and OpenCode status. The first observed state is history, never a notification. */
export function bindSessions(bindings: Map<TabKey, string>, sessions: SessionMeta[]) {
  let changed = false;
  for (const tab of tabs.values()) {
    const id = bindings.get(tab.key);
    // Rebinds too: a /resume inside the tab moves it to another session (#75).
    if (id && tab.term && id !== tab.boundSession) { tab.boundSession = id; tab.codexSequence = null; changed = true; }
    // Agent tabs hear their state from the sidecar, live.
    if ((tab.provider !== 'codex' && tab.provider !== 'opencode') || !tab.term || !tab.boundSession || tab.exited) continue;
    const session = sessions.find(s => `${s.provider}:${s.id}` === tab.boundSession);
    if (!session) continue;
    const sequence = session.activitySequence ?? 0;
    // Its turn is over, but agents it spawned are not done.
    const agents = session.activity === 'idle' ? (session.agents ?? 0) : 0;
    if (tab.codexSequence === sequence && tab.agents === agents) continue;
    if (tab.codexSequence !== null && (sequence > tab.codexSequence || tab.agents) && session.activity === 'idle' && !agents && !tab.asking) flagAttention(tab, 'finished');
    tab.codexSequence = sequence;
    tab.agents = agents;
    tab.activity = agents ? 'working' : (session.activity ?? null);
    changed = true;
  }
  if (changed) notify();
}

/**
 * Move `delta` tabs from the active one, wrapping, in tab order: the order they were
 * opened, or the tab bar's, which dragging changes.
 */
/** `order`: the tabs as the user sees them, when that is not the tab bar's order. */
export function cycleTab(delta: number, order?: TabKey[]) {
  const keys = order ?? [...tabs.keys()];
  if (keys.length < 2) return;
  const current = activeKey ? keys.indexOf(activeKey) : -1;
  activate(keys[cycleIndex(current, keys.length, delta)]);
}

/**
 * Apply appearance from settings to every open tab.
 *
 * Font size changes the cell size, so this must refit: the shell would otherwise keep
 * wrapping at the old column count.
 */
/** Takes effect in open tabs too, except the shell settings, which apply to new tabs. */
export function applyTerminalSettings(s: TerminalSettings) {
  termOptions = {
    ...s,
    fontFamily: s.fontFamily || defaultFontFamily,
    fontSize: s.fontSize || defaultFontSize,
    scrollback: s.scrollback ?? defaultScrollback,
    lineHeight: s.lineHeight || 1,
  };
  for (const t of tabs.values()) {
    if (!t.term) continue;
    Object.assign(t.term.options, {
      fontFamily: termOptions.fontFamily,
      fontSize: zoomedFontSize(),
      scrollback: termOptions.scrollback,
      cursorStyle: termOptions.cursorStyle,
      cursorBlink: termOptions.cursorBlink,
      lineHeight: termOptions.lineHeight,
    });
  }
  trimWebgl();
  refit();
}

export function setTerminalZoom(z: number) {
  zoom = z;
  if (wrapper) wrapper.style.zoom = String(1 / z);
  for (const t of tabs.values()) {
    if (t.term) t.term.options.fontSize = zoomedFontSize();
    else t.container.style.zoom = String(z);
  }
  refit();
}

/**
 * Recolour every open tab. Only colours change, so unlike a font change this needs no
 * refit: the cell size is the same.
 */
export function applyTheme(p: Palette) {
  termPalette = p;
  termTheme = xtermTheme(p);
  for (const t of tabs.values()) if (t.term) t.term.options.theme = termTheme;
}

// --- find ------------------------------------------------------------------

export interface FindResult {
  index: number;
  count: number;
}

type FindListener = (r: FindResult) => void;
const findListeners = new Set<FindListener>();
let findDisposer: (() => void) | null = null;

export function onFindResults(fn: FindListener): () => void {
  findListeners.add(fn);
  return () => findListeners.delete(fn);
}

/** Subscribe to the active tab's search addon; results arrive asynchronously. */
function bindFindResults() {
  findDisposer?.();
  findDisposer = null;
  const tab = activeKey ? tabs.get(activeKey) : null;
  if (!tab?.search) return;
  const sub = tab.search.onDidChangeResults((r) => {
    for (const l of findListeners) l({ index: r.resultIndex, count: r.resultCount });
  });
  findDisposer = () => sub.dispose();
}

export function findInActiveTab(query: string, direction: 1 | -1 = 1): void {
  const tab = activeKey ? tabs.get(activeKey) : null;
  if (tab && !tab.term) {
    const r = findInChat(tab.container, query, direction);
    for (const l of findListeners) l(r);
    return;
  }
  if (!tab?.search) return;
  if (!query) {
    tab.search.clearDecorations();
    for (const l of findListeners) l({ index: -1, count: 0 });
    return;
  }
  const opts = { decorations: searchDecorations(termPalette) };
  if (direction === 1) tab.search.findNext(query, opts);
  else tab.search.findPrevious(query, opts);
}

export function clearFind(): void {
  clearChatFind();
  const tab = activeKey ? tabs.get(activeKey) : null;
  tab?.search?.clearDecorations();
}

/** A terminal's text, its wrapped rows joined, for finding what a program printed. */
export function screenText(key: TabKey): string {
  const b = tabs.get(key)?.term?.buffer.active;
  let out = '';
  for (let i = 0; b && i < b.length; i++) {
    const line = b.getLine(i);
    if (line) out += (line.isWrapped ? '' : '\n') + line.translateToString(true);
  }
  return out;
}

export function focusActiveTerminal(): void {
  const tab = activeKey ? tabs.get(activeKey) : null;
  if (tab) focusTab(tab);
}

/** The terminal, or an agent tab's message box. */
function focusTab(tab: Tab) {
  if (tab.term) tab.term.focus();
  else tab.container.querySelector('textarea')?.focus();
}

/** Give the tab a WebGL context, reusing its own, and retire the least recent past the cap. */
function useWebgl(key: TabKey, term: Terminal) {
  const had = webgl.get(key);
  webgl.delete(key);
  if (had) {
    webgl.set(key, had);
    return;
  }
  if (termOptions.gpuTabs < 1) return;
  try {
    const addon = new WebglAddon();
    // Contexts are lost on OOM or system resume; fall back rather than render nothing.
    addon.onContextLoss(() => {
      addon.dispose();
      if (webgl.get(key) === addon) webgl.delete(key);
    });
    term.loadAddon(addon);
    webgl.set(key, addon);
  } catch {
    // Software rendering or RDP: the DOM renderer is correct, just slower.
  }
  trimWebgl();
}

/** Disposing a tab's WebGL addon puts it back on the DOM renderer. */
function trimWebgl() {
  for (const [old, addon] of webgl) {
    if (webgl.size <= termOptions.gpuTabs) break;
    addon.dispose();
    webgl.delete(old);
  }
}

export function isSplit(): boolean {
  return panes[1] !== null;
}

/**
 * Every tab at once, each a scaled-down copy of a full-size pane. Scaled rather than
 * resized, so no agent redraws or rewraps, and leaving restores them exactly.
 */
let mosaic = false;
export function toggleMosaic() {
  mosaic = !mosaic && tabs.size > 1;
  if (mosaic) layout();
  else if (activeKey) activate(activeKey);
  notify();
}

function mosaicLayout() {
  const all = [...tabs.values()];
  const cols = Math.ceil(Math.sqrt(all.length));
  all.forEach((t, i) => {
    Object.assign(t.container.style, {
      inset: '0',
      // Percentages are of the unscaled pane, so one tile step is 100/cols of it.
      transform: `translate(${((i % cols) * 100) / cols}%, ${(Math.floor(i / cols) * 100) / cols}%) scale(${1 / cols})`,
      transformOrigin: '0 0',
      visibility: 'visible',
      zIndex: '1',
      cursor: 'pointer',
      // A split's dimming and focus border don't belong on tiles.
      opacity: '',
      borderLeft: '',
      borderTop: '',
    });
    t.container.style.setProperty('--tile-scale', String(cols));
    t.container.dataset.tile = displayTitle(t);
    // The label carries the state colour: xterm's canvas paints over any border.
    t.container.dataset.mark = t.mark;
  });
}

/** Where a split divides the pane area, as a share of its width from the left. */
let splitRatio = 0.5;
export function getSplitRatio(): number {
  return splitRatio;
}
export function setSplitRatio(ratio: number) {
  splitRatio = Math.min(0.8, Math.max(0.2, ratio));
  layout();
  scheduleFit();
  notify();
}

/** Place every tab's container in its pane, or hide it. */
function layout() {
  if (mosaic) return mosaicLayout();
  for (const t of tabs.values()) {
    Object.assign(t.container.style, { transform: '', cursor: '' });
    delete t.container.dataset.tile;
    delete t.container.dataset.mark;
    const slot = slotOf(panes, t.key);
    Object.assign(t.container.style, paneStyle(slot, isSplit(), slot === focusedPane, splitRatio));
  }
}

/** Show `key` beside the focused tab and focus it (#21). */
export function splitWith(key: TabKey) {
  if (!tabs.has(key) || !activeKey || key === activeKey) return;
  panes = [activeKey, key];
  focusedPane = 1;
  activate(key);
}

/** Back to one pane, keeping the focused tab. */
export function unsplit() {
  if (!isSplit()) return;
  panes = [activeKey, null];
  focusedPane = 0;
  layout();
  scheduleFit();
  notify();
}

export function focusOtherPane() {
  const other = panes[focusedPane === 0 ? 1 : 0];
  if (isSplit() && other) activate(other);
}

export function activate(key: TabKey) {
  if (!tabs.has(key)) return;
  ({ panes, focused: focusedPane } = showIn(panes, focusedPane, key));
  activeKey = key;
  tabs.get(key)!.attention = false;
  layout();

  const tab = tabs.get(key)!;
  if (tab.term) useWebgl(key, tab.term);

  focusTab(tab);
  // Find results are per-terminal, so follow the active tab.
  bindFindResults();
  scheduleFit();
  notify();
}

/** Tabs waiting on ptyKill; a second close in that gap is dropped. */
const closing = new Set<TabKey>();

export async function closeTab(key: TabKey) {
  const tab = tabs.get(key);
  if (!tab || closing.has(key)) return;
  closing.add(key);

  if (tab.ptyId) {
    try {
      await ptyKill(tab.ptyId);
    } catch {
      // Already gone; closing the tab is still the right outcome.
    }
  }
  closing.delete(key);
  webgl.get(key)?.dispose();
  webgl.delete(key);
  tab.channel?.dispose();
  tab.term?.dispose();
  for (const l of closeListeners) l(key);
  tab.container.remove();
  const nearest = nearestFirst([...tabs.keys()], key);
  tabs.delete(key);

  const wasShown = slotOf(panes, key) !== null;
  ({ panes, focused: focusedPane } = withoutTab(panes, focusedPane, key, nearest));
  if (activeKey === key) {
    activeKey = null;
    const next = panes[focusedPane] ?? nearest[0];
    if (next) activate(next);
  } else if (wasShown) {
    layout();
    scheduleFit();
  }
  notify();
}

/** What restored OpenCode tabs still have to start, with the first message if there is one:
 *  showing one or sending it something starts OpenCode's server, so launching ATC doesn't. */
export const parked = new Map<TabKey, (task?: string) => void>();

/**
 * Type `text` into a tab, as if at its prompt, and press Enter. Enter goes on its own a
 * beat later: in one write, Claude Code reads the pair as a paste and keeps the newline.
 */
export function sendText(key: TabKey, text: string) {
  const start = parked.get(key);
  if (start) {
    parked.delete(key);
    return start(text);
  }
  const tab = tabs.get(key);
  if (tab && !tab.term && !tab.exited) {
    agentHooks.send(key, text);
    tab.attention = false;
    tab.done = false;
    return notify();
  }
  if (!tab?.ptyId || tab.exited) return;
  const id = tab.ptyId;
  void ptyWrite(id, text).then(() => setTimeout(() => void ptyWrite(id, '\r'), 50));
  // Answered: no longer waiting on you, though it was never shown.
  tab.attention = false;
  tab.done = false;
  notify();
}

/** Esc in a terminal tab: Claude Code and Codex stop their turn. */
export function pressEsc(key: TabKey) {
  const tab = tabs.get(key);
  if (tab?.ptyId && !tab.exited) void ptyWrite(tab.ptyId, '\x1b');
}

/** Sets or, with null, cancels the message sent when the tab's agent next stops working. */
export function queuePrompt(key: TabKey, text: string | null) {
  const tab = tabs.get(key);
  if (!tab || tab.exited) return;
  tab.queued = text?.trim() || null;
  notify();
}

/** Carry a restored tab's idle time over the restart. */
export function restoreStopped(key: TabKey, at: number) {
  const tab = tabs.get(key);
  if (!tab || (tab.mark !== 'open' && tab.mark !== 'idle')) return;
  tab.stoppedAt = at;
  if (tab.mark === 'idle') tab.markSince = at;
  notify();
}

export function markDone(key: TabKey, done = true) {
  const tab = tabs.get(key);
  if (!tab) return;
  tab.done = done;
  tab.attention = false;
  notify();
}

/** What the header shows: the user's name, else the program's, else the default. */
export function displayTitle(tab: Tab): string {
  return tab.customTitle ?? tab.autoTitle ?? tab.title;
}

/** An empty name clears the override. */
export function renameTab(key: TabKey, name: string) {
  const tab = tabs.get(key);
  if (!tab) return;
  tab.customTitle = name.trim() || null;
  notify();
}

// --- the terminal's right-click menu
/** The tab whose terminal holds `node`. */
export function tabAt(node: Node): TabKey | null {
  for (const t of tabs.values()) if (t.container.contains(node)) return t.key;
  return null;
}
export function hasSelection(key: TabKey): boolean {
  return !!tabs.get(key)?.term?.hasSelection();
}
export async function copySelection(key: TabKey) {
  const term = tabs.get(key)?.term;
  if (!term?.hasSelection()) return;
  await writeClipboard(term.getSelection());
  term.clearSelection();
}
/** As a paste, so bracketed-paste programs such as Claude Code see one block. */
export async function pasteInto(key: TabKey) {
  const term = tabs.get(key)?.term;
  if (!term) return;
  const text = await navigator.clipboard.readText().catch(() => '');
  if (text) term.paste(text);
  term.focus();
}
export function selectAllIn(key: TabKey) {
  tabs.get(key)?.term?.selectAll();
}
/** Drops the scrollback; the program's current line stays. */
export function clearTerminal(key: TabKey) {
  const term = tabs.get(key)?.term;
  term?.clear();
  term?.focus();
}

async function writeClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    console.warn('Clipboard write failed', e);
  }
}

/** True when the tab has a live process, i.e. closing it would kill something. */
/** What closing the tab would stop: a program under its shell, or null (#106). */
export async function busyWith(key: TabKey): Promise<string | null> {
  const tab = tabs.get(key);
  if (tab && !tab.term) return !tab.exited && tab.activity === 'working' ? tab.provider : null;
  if (!tab?.ptyId || tab.exited) return null;
  // Unknown is treated as busy: asking once too often beats killing a running agent.
  return ptyBusy(tab.ptyId).catch(() => 'a program');
}

/** Resolves after the browser has laid out and painted at least once. */
function nextLayout(): Promise<void> {
  return new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

function measure(tab: Tab): Dims {
  const proposed = tab.fit?.proposeDimensions();
  if (isUsableDims(proposed)) return { cols: proposed.cols, rows: proposed.rows };
  // A sane default beats forwarding zeroes into ConPTY.
  return { cols: 80, rows: 24 };
}

/**
 * Unsplit, every tab shares the wrapper's geometry, so dimensions are measured once and
 * applied to all of them. Split, each visible pane is measured on its own, and hidden
 * tabs take the focused pane's size, since that is where they will appear.
 */
function fitAll() {
  const active = activeKey ? tabs.get(activeKey) : null;
  // An agent pane has no terminal to measure; a hidden terminal sits in the same place.
  const ref = active?.term ? active : [...tabs.values()].find((t) => t.term && slotOf(panes, t.key) === null);
  if (isSplit()) {
    for (const k of panes) {
      const t = k ? tabs.get(k) : undefined;
      if (t?.term) applyDims(t, measure(t));
    }
  }
  if (!ref) return;
  const dims = measure(ref);
  // Each tab tracks what it has actually been given -- so a newly opened tab is
  // corrected even when nothing about the window moved.
  const hidden = [...tabs.values()].filter((t) => t.term && (!isSplit() || slotOf(panes, t.key) === null));
  for (const t of panesNeedingResize(hidden, dims)) {
    applyDims(t, dims);
  }
}
const scheduleFit = debounce(fitAll, RESIZE_DEBOUNCE_MS);

/** Resize the emulator and its PTY together, and remember what was applied. */
function applyDims(tab: Tab, dims: Dims) {
  if (!tab.term || !dimsChanged(tab.dims, dims)) return;
  tab.dims = dims;
  tab.term.resize(dims.cols, dims.rows);
  // Only after a PTY exists; openTab applies dims before spawning, and passes the same
  // values to pty_spawn so the two can never disagree.
  if (tab.ptyId) void ptyResize(tab.ptyId, dims.cols, dims.rows);
}

export function refit() {
  scheduleFit();
}

/** Measure now, in this frame: for a layout change that is about to be animated. */
export function refitNow() {
  scheduleFit.cancel();
  fitAll();
}

// Terminal instances, their PTY ids, and the WebGL context all live in module scope, and
// none of it survives a hot swap: Vite would keep this module's state while Svelte
// rebuilt the DOM around it, leaving orphaned terminals attached to detached containers
// and a blank pane. Dev reloads the page instead.
if (import.meta.hot) {
  import.meta.hot.accept(() => window.location.reload());
}
