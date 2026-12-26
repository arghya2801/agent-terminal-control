/**
 * Decides whether a keystroke belongs to the app or the shell.
 *
 * A match here is consumed by xterm's interceptor, so anything claimed is taken from
 * whatever is running in the terminal. Plain `Ctrl+B` (Claude Code backgrounds a task)
 * and bare `Tab` / `Shift+Tab` must therefore never match. Modifiers are matched exactly
 * so a near-miss falls through rather than being swallowed.
 *
 * These only arrive because WebView2's accelerators are disabled at startup — see
 * `disable_browser_accelerator_keys`.
 */

export type Action =
  | 'toggleSidebar'
  | 'toggleSide'
  | 'newTab'
  | 'toggleDebug'
  | 'closeTab'
  | 'nextTab'
  | 'prevTab'
  | 'toggleDevtools'
  | 'find'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'
  | 'openAgentHere'
  | 'openShellHere'
  | 'renameTab'
  | 'openSettings'
  | 'openUsage'
  | 'focusSearch'
  | 'switchSidebarView'
  | 'askAgent'
  | 'showShortcuts'
  | 'toggleSplit'
  | 'focusOtherPane'
  | 'palette'
  | 'jumpWaiting'
  | 'toggleMosaic'
  | 'toggleAgentView'
  | 'pickTheme'
  | 'launcher';

/** The subset of KeyboardEvent this needs, so tests require no DOM. */
export interface ChordEvent {
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  /** Only `keydown` acts, so one press is one action. */
  type?: string;
}

interface Binding {
  /** Compared case-insensitively; `key` arrives uppercased while Shift is held. */
  key: string;
  ctrl: boolean;
  shift: boolean;
  action: Action;
}

const BINDINGS: Binding[] = [
  { key: 'b', ctrl: true, shift: true, action: 'toggleSidebar' },
  { key: 'e', ctrl: true, shift: true, action: 'toggleSide' },
  { key: 't', ctrl: true, shift: true, action: 'newTab' },
  { key: 'w', ctrl: true, shift: true, action: 'closeTab' },
  { key: 'd', ctrl: true, shift: true, action: 'toggleDebug' },
  { key: 'f12', ctrl: true, shift: true, action: 'toggleDevtools' },
  // Ctrl is what separates these from the Tab the shell needs for completion, and from
  // the Shift+Tab Claude Code uses to cycle permission modes.
  { key: 'tab', ctrl: true, shift: false, action: 'nextTab' },
  { key: 'tab', ctrl: true, shift: true, action: 'prevTab' },
  { key: 'f', ctrl: true, shift: true, action: 'find' },
  // Zoom takes plain Ctrl because nothing in a shell or in Claude Code binds these, and
  // WebView2's own Ctrl+/- zoom is disabled. `=` and `-` report as `+` and `_` when
  // Shift is held, and the numpad reports 'Add'/'Subtract'.
  { key: '=', ctrl: true, shift: false, action: 'zoomIn' },
  { key: '+', ctrl: true, shift: true, action: 'zoomIn' },
  { key: 'add', ctrl: true, shift: false, action: 'zoomIn' },
  { key: '-', ctrl: true, shift: false, action: 'zoomOut' },
  { key: 'subtract', ctrl: true, shift: false, action: 'zoomOut' },
  { key: '0', ctrl: true, shift: false, action: 'zoomReset' },
  // Launch actions for the active tab's project, and the app's pages. Ctrl+Shift+C/V
  // are left alone: terminals use them for copy and paste.
  { key: 'l', ctrl: true, shift: true, action: 'openAgentHere' },
  { key: 'n', ctrl: true, shift: true, action: 'openShellHere' },
  { key: 'r', ctrl: true, shift: true, action: 'renameTab' },
  { key: 'u', ctrl: true, shift: true, action: 'openUsage' },
  // As in VS Code and Windows Terminal. It also searches projects and sessions, so the
  // sidebar's filter box no longer needs a chord of its own.
  { key: 'p', ctrl: true, shift: true, action: 'palette' },
  { key: 'k', ctrl: true, shift: true, action: 'switchSidebarView' },
  { key: 'a', ctrl: true, shift: true, action: 'askAgent' },
  // Start something in a project or folder (#253).
  { key: 's', ctrl: true, shift: true, action: 'launcher' },
  // Ctrl+Comma is the settings chord in most editors; the shell and Claude Code ignore it.
  { key: ',', ctrl: true, shift: false, action: 'openSettings' },
  // `?` is what the key reports with Shift held on a US layout; `/` covers layouts where
  // it does not. Plain F1 is left alone: PSReadLine binds it to command help.
  { key: '?', ctrl: true, shift: true, action: 'showShortcuts' },
  { key: '/', ctrl: true, shift: true, action: 'showShortcuts' },
  // Split panes (#21). Backslash reports as `|` with Shift held on a US layout.
  { key: '|', ctrl: true, shift: true, action: 'toggleSplit' },
  { key: '\\', ctrl: true, shift: true, action: 'toggleSplit' },
  { key: 'o', ctrl: true, shift: true, action: 'focusOtherPane' },
  { key: 'j', ctrl: true, shift: true, action: 'jumpWaiting' },
  { key: 'g', ctrl: true, shift: true, action: 'toggleMosaic' },
  // VS Code's terminal toggle. Neither Claude Code nor PSReadLine binds it.
  { key: '`', ctrl: true, shift: false, action: 'toggleAgentView' },
  // For when something else holds Ctrl+`, such as a clipboard manager.
  { key: 'm', ctrl: true, shift: true, action: 'toggleAgentView' },
  { key: 'y', ctrl: true, shift: true, action: 'pickTheme' },
];

/**
 * What each action is called, and where it sits in the shortcut list. Keyed by `Action`,
 * so a new binding without a description here is a type error rather than a chord the
 * help page silently omits.
 */
const DESCRIPTIONS: Record<Action, { group: Group; label: string }> = {
  newTab: { group: 'Tabs', label: 'New shell tab' },
  closeTab: { group: 'Tabs', label: 'Close tab' },
  nextTab: { group: 'Tabs', label: 'Next tab' },
  prevTab: { group: 'Tabs', label: 'Previous tab' },
  renameTab: { group: 'Tabs', label: 'Rename tab' },
  toggleSplit: { group: 'Tabs', label: 'Split into two panes, or back to one' },
  focusOtherPane: { group: 'Tabs', label: 'Focus the other pane' },
  jumpWaiting: { group: 'Tabs', label: 'Jump to the agent that has waited longest' },
  openAgentHere: { group: 'Launch', label: 'Open an agent in this tab’s project' },
  openShellHere: { group: 'Launch', label: 'Open a shell in this tab’s project' },
  askAgent: { group: 'Launch', label: 'Ask agent (scratch directory)' },
  launcher: { group: 'Launch', label: 'Claude, Codex or a shell in any project or folder' },
  toggleMosaic: { group: 'View', label: 'Show every tab at once, or back to one' },
  toggleAgentView: { group: 'View', label: 'Switch an agent tab between chat and terminal' },
  toggleSidebar: { group: 'View', label: 'Show or hide the sidebar' },
  toggleSide: { group: 'View', label: 'Show or hide the right sidebar' },
  palette: { group: 'View', label: 'Command palette' },
  pickTheme: { group: 'View', label: 'Change theme' },
  focusSearch: { group: 'View', label: 'Filter the sidebar' },
  switchSidebarView: { group: 'View', label: 'Switch the sidebar between sessions and open tabs' },
  find: { group: 'View', label: 'Find in the terminal or chat' },
  zoomIn: { group: 'View', label: 'Zoom in' },
  zoomOut: { group: 'View', label: 'Zoom out' },
  zoomReset: { group: 'View', label: 'Reset zoom' },
  openSettings: { group: 'Pages', label: 'Settings' },
  openUsage: { group: 'Pages', label: 'Usage' },
  showShortcuts: { group: 'Pages', label: 'This list' },
  toggleDebug: { group: 'Debug', label: 'Debug overlay' },
  toggleDevtools: { group: 'Debug', label: 'WebView devtools' },
};

export type Group = 'Tabs' | 'Launch' | 'View' | 'Pages' | 'Debug';
const GROUP_ORDER: Group[] = ['Tabs', 'Launch', 'View', 'Pages', 'Debug'];

/** How a key reads on a keycap, where that differs from what the event reports. */
const KEY_LABELS: Record<string, string> = {
  tab: 'Tab',
  add: 'Numpad +',
  subtract: 'Numpad −',
  ',': 'Comma',
  ' ': 'Space',
};

export function chordLabel(b: { key: string; ctrl: boolean; shift: boolean }): string {
  const parts = [];
  if (b.ctrl) parts.push('Ctrl');
  if (b.shift) parts.push('Shift');
  parts.push(KEY_LABELS[b.key] ?? b.key.toUpperCase());
  return parts.join('+');
}

/** A chord as `chordLabel` writes it, back into a binding. Ctrl is required. */
export function parseChord(label: string): { key: string; ctrl: boolean; shift: boolean } | null {
  let rest = label.trim();
  let ctrl = false;
  let shift = false;
  for (let m; (m = /^(ctrl|shift)\+(?=.)/i.exec(rest)); rest = rest.slice(m[0].length)) {
    if (m[1].toLowerCase() === 'ctrl') ctrl = true;
    else shift = true;
  }
  if (!ctrl || !rest) return null;
  const key = Object.entries(KEY_LABELS).find(([, l]) => l.toLowerCase() === rest.toLowerCase())?.[0] ?? rest.toLowerCase();
  return { key, ctrl, shift };
}

/** The chord a keypress makes, for recording a shortcut; null until it has Ctrl and a key. */
export function chordFromEvent(e: ChordEvent): string | null {
  if (!e.ctrlKey || e.altKey || e.metaKey || ['control', 'shift', 'alt', 'meta'].includes(e.key.toLowerCase())) return null;
  return chordLabel({ key: e.key.toLowerCase(), ctrl: true, shift: e.shiftKey });
}

/** Settings > Keyboard. Each replaces every default chord of its action; '' leaves it none. */
let overrides: Partial<Record<Action, Binding[]>> = {};
export function setKeyOverrides(keys: Record<string, string>) {
  overrides = {};
  for (const [action, chord] of Object.entries(keys)) {
    const b = chord ? parseChord(chord) : null;
    if (!(action in DESCRIPTIONS) || (chord && !b)) continue;
    overrides[action as Action] = b ? [{ ...b, action: action as Action }] : [];
  }
}

function bindings(): Binding[] {
  return [...BINDINGS.filter((b) => !(b.action in overrides)), ...Object.values(overrides).flat()];
}

/** Every chord `action` has now, or has by default. */
export function chordsFor(action: Action, defaults = false): string[] {
  return (defaults ? BINDINGS : bindings()).filter((b) => b.action === action).map(chordLabel);
}

/** The first chord bound to `action`, for showing beside a menu item or tooltip. */
export function chordFor(action: Action): string | undefined {
  return chordsFor(action)[0];
}


/** Every action with its name and chord, for the command palette. */
export function actionList(): { action: Action; label: string; chord: string | undefined }[] {
  return (Object.keys(DESCRIPTIONS) as Action[]).map((action) => ({ action, label: DESCRIPTIONS[action].label, chord: chordFor(action) }));
}

export interface ShortcutGroup {
  group: Group;
  rows: { action: Action; label: string; chords: string[] }[];
}

/**
 * The bindings as the help page shows them: grouped, in a fixed order, with the chords
 * for one action collapsed onto its row. Derived from `BINDINGS`, so the page cannot
 * drift from what the app actually does.
 */
export function shortcutGroups(): ShortcutGroup[] {
  const byAction = new Map<Action, string[]>();
  for (const b of bindings()) {
    const chords = byAction.get(b.action) ?? [];
    chords.push(chordLabel(b));
    byAction.set(b.action, chords);
  }
  return GROUP_ORDER.flatMap((group) => {
    const rows = [...byAction].flatMap(([action, chords]) =>
      DESCRIPTIONS[action].group === group
        ? [{ action, label: DESCRIPTIONS[action].label, chords }]
        : [],
    );
    return rows.length > 0 ? [{ group, rows }] : [];
  });
}

/** Keys handled inside a component rather than claimed globally, so they can't be rebound. */
export const FIXED_SHORTCUTS: { group: string; rows: { label: string; chords: string[] }[] }[] = [
  {
    group: 'Chat box',
    rows: [
      { label: 'Send, or queue while the agent works', chords: ['Enter'] },
      { label: 'New line', chords: ['Shift+Enter'] },
      { label: 'Stop the turn', chords: ['Esc'] },
      { label: 'Send now, at the next step', chords: ['Ctrl+X Ctrl+S'] },
      { label: 'Stash the draft, or bring one back', chords: ['Ctrl+S'] },
      { label: "Use Claude's suggested message", chords: ['Tab'] },
      { label: 'Cycle the permission mode', chords: ['Alt+M'] },
      { label: 'Previous or next message you sent', chords: ['Up', 'Down'] },
      { label: 'Scroll to the previous or next prompt', chords: ['Alt+Up', 'Alt+Down'] },
      { label: 'Pick from the / menu', chords: ['Tab', 'Enter'] },
      { label: 'Focus the chat box from anywhere in the tab', chords: ['/'] },
    ],
  },
  {
    group: 'Sidebar',
    rows: [
      { label: 'Preview a session', chords: ['Space'] },
      { label: 'Open the context menu', chords: ['Shift+F10'] },
    ],
  },
  {
    group: 'Terminal',
    rows: [
      { label: 'Copy the selection', chords: ['Ctrl+C', 'Ctrl+Shift+C'] },
      { label: 'Paste', chords: ['Ctrl+V'] },
      { label: 'New line in Claude Code or Codex', chords: ['Shift+Enter'] },
    ],
  },
];

export function matchChord(e: ChordEvent): Action | null {
  if (e.type !== undefined && e.type !== 'keydown') return null;
  // Alt and Meta are never part of a binding, so holding either means "not ours".
  if (e.altKey || e.metaKey) return null;

  const key = e.key.toLowerCase();
  const hit = bindings().find(
    (b) => b.key === key && b.ctrl === e.ctrlKey && b.shift === e.shiftKey,
  );
  return hit?.action ?? null;
}

/**
 * Ctrl+C or Ctrl+Shift+C over a selection copies it, as in Windows Terminal. With nothing
 * selected, Ctrl+C stays ^C.
 */
export function isCopy(e: ChordEvent, hasSelection: boolean): boolean {
  return hasSelection && e.type === 'keydown' && e.key.toLowerCase() === 'c' && e.ctrlKey && !e.altKey && !e.metaKey;
}

/**
 * Plain Ctrl+V while the program has bracketed paste on (Claude Code does, PSReadLine
 * does not). Such a key is left to the browser's native paste instead of becoming ^V.
 */
export function isNativePaste(e: ChordEvent, bracketedPaste: boolean): boolean {
  return (
    bracketedPaste &&
    e.type === 'keydown' &&
    e.key.toLowerCase() === 'v' &&
    e.ctrlKey &&
    !e.shiftKey &&
    !e.altKey &&
    !e.metaKey
  );
}

/**
 * Shift+Enter as a win32-input-mode key record (`CSI Vk;Sc;Uc;Kd;Cs;Rc _`, down then up).
 * ConPTY runs in win32-input-mode and turns this into a real KEY_EVENT with SHIFT_PRESSED,
 * which Codex reads as Shift+Enter. A bare LF, pasted or typed, reaches Codex as plain
 * Enter and submits (#82).
 */
export const SHIFT_ENTER = '\x1b[13;28;13;1;16;1_\x1b[13;28;13;0;16;1_';

/**
 * xterm sends Shift+Enter as plain Enter, which submits. For Codex, Shift+Enter and
 * Ctrl+J become a Shift+Enter key record. For Claude, Shift+Enter becomes the LF that
 * Ctrl+J already sends.
 */
export function newlineInput(e: ChordEvent, agent: 'codex' | 'claude' | null): string | null {
  if (!agent || (e.type !== undefined && e.type !== 'keydown')) return null;
  if (e.altKey || e.metaKey) return null;
  const shiftEnter = e.key === 'Enter' && !e.ctrlKey && e.shiftKey;
  if (agent === 'claude') return shiftEnter ? '\n' : null;
  return shiftEnter || (e.key.toLowerCase() === 'j' && e.ctrlKey && !e.shiftKey) ? SHIFT_ENTER : null;
}
