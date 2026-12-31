/**
 * Index and settings state, shared across components.
 *
 * The `.svelte.ts` extension is required: Svelte 5 only compiles runes in `.svelte` and
 * `.svelte.ts` files, so `$state` in a plain `.ts` would silently not be reactive.
 */

import { SvelteSet } from 'svelte/reactivity';
import { migrateSessionNames, sessionKey } from './agents';
import { listen, frontendReady, setWindowTheme, setZoom } from './desktop';
import {
  accountList,
  indexRefresh,
  indexSnapshot,
  settingsGet,
  settingsError,
  settingsSet,
  notesGet,
  userCss,
  notesSet,
  renameSession,
  suggestSessionName,
} from './ipc';
import {
  anyExpanded,
  isExpandedIn,
  setAll,
  toggleIn,
  type Collapsed,
} from './expansion';
import { normalizeZoom, stepZoom } from './zoom';
import { applyTerminalSettings, applyTheme, setBlockedDetection, setTerminalZoom } from '../terminal/manager';
import { chordFor, setKeyOverrides, type Action } from './keymap';
import { applyPalette, isLight, type Palette } from './theme';
import { findTheme, loadThemes } from './themes';
import type { Account, IndexSnapshot, SessionMeta, Settings } from '../types';

const EVENT_INDEX_UPDATED = 'index://updated';
const EVENT_ACTIVITY_UPDATED = 'activity://updated';
const EVENT_SETTINGS_UPDATED = 'settings://updated';
const EVENT_NOTES_UPDATED = 'notes://updated';
const EVENT_USER_CSS_UPDATED = 'usercss://updated';
const EVENT_RUNTIME_PROGRESS = 'runtime://progress';

/** ATC downloading its own Bun for the first agent chat. */
export const runtimeDownload = $state({ received: 0, total: 0 });
/** Holding a zoom key should not write settings.json on every step. */
const SETTINGS_SAVE_DEBOUNCE_MS = 400;

/// Named `appState`, not `state`: an import called `state` shadows the `$state` rune
/// in any component that uses it, which fails to compile in confusing ways.
/// A class so `index` can be raw: it is only ever replaced, and proxying every session is slow.
class AppState {
  index = $state.raw<IndexSnapshot>({ projects: [], sessionCount: 0 });
  projects = $derived(new Map(this.index.projects.map((p) => [p.key, p] as const)));
  /** By `provider:id`, each with its project. */
  sessions = $derived(new Map(this.index.projects.flatMap((p) => p.sessions.map((s) => [sessionKey(s), { project: p, session: s }] as const))));
  settings = $state<Settings | null>(null);
  /** notes.md, the Open view's notes pad (#132). */
  notes = $state('');
  loading = $state(true);
  /** A failed index load: the only error that hides the session list. */
  loadError = $state<string | null>(null);
  /** Any other failure; shown as a dismissable line above the list. */
  error = $state<string | null>(null);
  /** settings.json did not load; shown at the bottom of the sidebar in either view. */
  settingsError = $state('');
  /** When transcripts changed since the last snapshot, by `provider:sessionId`. */
  activity = $state.raw<Record<string, number>>({});
  /** Bumped on every applied snapshot, so the debug overlay can show whether the
   *  watcher is causing a re-render storm. */
  indexRevision = $state(0);
}
export const appState = new AppState();

/** Tracked as the set of *collapsed* keys, so everything is expanded by default —
 *  including projects that appear while the app is running. Deliberately not persisted:
 *  cheap to redo, and stale expansion after the list shifts is more annoying than
 *  useful. */
const collapsed = $state<Collapsed>({});

/** Installed themes, for the settings page's list. Loaded once, on startup. */
export const themeState = $state({ themes: [] as Palette[] });

/**
 * Put the named theme on the document and into every terminal. Falls back to the default
 * when the name is unknown, so deleting a theme file leaves a working app rather than an
 * unstyled one.
 */
function applyThemeByName(name: string, accent = '') {
  const own = activeProject && appState.settings?.ui.projectThemes?.[activeProject];
  if (own) {
    name = own.theme || name;
    accent = own.accent || accent;
  }
  const palette = findTheme(themeState.themes, name);
  // The accent setting colours the chrome only; terminals keep the theme's blue.
  const chrome = /^#[0-9a-f]{6}$/i.test(accent)
    ? { ...palette, blue: accent, brightBlue: accent, ui: { ...palette.ui, '--accent': accent, '--accent-strong': accent } }
    : palette;
  applyPalette(chrome, document.documentElement);
  setWindowTheme(isLight(palette));
  applyTheme(palette);
}

let activeProject = '';
/** The focused tab's project picks its own theme from `projectThemes`, if it has one. */
export function setThemeProject(path: string) {
  if (path === activeProject) return;
  const before = activeProject && appState.settings?.ui.projectThemes?.[activeProject];
  activeProject = path;
  const now = path && appState.settings?.ui.projectThemes?.[path];
  if ((before || now) && appState.settings) applyThemeByName(appState.settings.ui.theme, appState.settings.ui.accent);
}

export function isExpanded(key: string): boolean {
  return isExpandedIn(collapsed, key);
}

export function toggleExpanded(key: string) {
  toggleIn(collapsed, key);
}

/** Whether the header button should offer "collapse all" or "expand all". */
export function anyProjectExpanded(): boolean {
  return anyExpanded(collapsed, appState.index.projects.map((p) => p.key));
}

export function toggleAllProjects() {
  const keys = appState.index.projects.map((p) => p.key);
  setAll(collapsed, keys, anyExpanded(collapsed, keys));
}

function applySnapshot(snap: IndexSnapshot) {
  appState.index = snap;
  appState.activity = {};
  appState.indexRevision += 1;
}

/** Push settings into the parts of the app that are not reactive. */
function applySettings(s: Settings) {
  s.projects.sessionNames = migrateSessionNames(s.projects.sessionNames);
  applyTerminalSettings(s.terminal);
  applyThemeByName(s.ui.theme, s.ui.accent);
  applyZoom(s.ui.zoom);
  applyMotion();
  applyUi(s.ui);
}

/** The cheap ones, applied on every save: no refit, no recolouring. */
function applyUi(ui: Settings['ui']) {
  const root = document.documentElement;
  root.toggleAttribute('data-solid', ui.backdrop === 'solid');
  root.toggleAttribute('data-shapes', ui.stateShapes);
  root.toggleAttribute('data-compact', ui.sidebarDensity === 'compact');
  const set = (name: string, value: string | false) => (value ? root.style.setProperty(name, value) : root.style.removeProperty(name));
  set('--ui-font', ui.fontFamily?.trim() || false);
  set('--ui-scale', String(Math.min(24, Math.max(9, ui.fontSize || 13)) / 13));
  set('--radius-scale', String({ square: 0, default: 1, round: 1.75 }[ui.corners] ?? 1));
  set('--chat-width', ui.chatWidth > 0 ? `${ui.chatWidth}px` : '100vw');
  set('--chat-line', String(ui.chatLineHeight || 1.6));
  set('--chat-gap', String({ compact: 0.5, comfortable: 1, spacious: 1.5 }[ui.chatSpacing] ?? 1));
  set('--user-width', `${Math.min(100, Math.max(30, ui.userBubbleWidth || 85))}%`);
  root.toggleAttribute('data-user-left', ui.userBubble === 'left');
  root.toggleAttribute('data-code-wrap', !!ui.codeWrap);
  root.toggleAttribute('data-sidebar-right', ui.sidebarSide === 'right');
  root.toggleAttribute('data-tabbar-bottom', ui.tabBarPosition === 'bottom');
  root.dataset.tabClose = ui.tabClose || 'hover';
  for (const a of [...root.attributes]) if (a.name.startsWith('data-hide-')) root.removeAttribute(a.name);
  for (const id of ui.hide ?? []) if (/^[a-z0-9-]+$/.test(id)) root.setAttribute(`data-hide-${id}`, '');
  setBlockedDetection(ui.blockedDetection !== false);
  setKeyOverrides(ui.keys ?? {});
}

/** A chord drawn in the page. Reading the saved shortcuts makes it redraw when they change. */
export function chord(action: Action): string | undefined {
  void appState.settings?.ui.keys;
  return chordFor(action);
}

/** Show a theme without saving it, for the theme picker. The saved theme's name puts it back. */
export function previewTheme(name: string) {
  applyThemeByName(name, appState.settings?.ui.accent);
}

// Windows' "Show animations" reaches the page as reduced motion, and changes live.
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
reduceMotion.addEventListener('change', () => applyMotion());

/**
 * `data-still` on the root turns every animation off; app.css reads it. The speed scales
 * the two duration tokens everything else is built from.
 */
function applyMotion(pref = appState.settings?.ui.animations) {
  const root = document.documentElement;
  root.toggleAttribute('data-still', pref === 'off' || (pref !== 'on' && reduceMotion.matches));
  const speed = Math.min(4, Math.max(0.25, appState.settings?.ui.animationSpeed || 1));
  root.style.setProperty('--fast', `${Math.round(75 / speed)}ms`);
  root.style.setProperty('--enter', `${Math.round(160 / speed)}ms`);
}

/** How often to re-read Claude's or Codex's plan limits, from settings, never under 15 s. */
export function refreshMs(which: 'claude' | 'codex'): number {
  const ui = appState.settings?.ui;
  const seconds = which === 'claude' ? ui?.limitsRefreshSec ?? 300 : ui?.codexRefreshSec ?? 300;
  return Math.max(15, seconds || 0) * 1000;
}

/** How long an entrance takes in a JS transition: `--enter`, or 0 while motion is off. */
export function enterMs(): number {
  if (document.documentElement.hasAttribute('data-still')) return 0;
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--enter'));
}

function applyZoom(value: number) {
  const z = normalizeZoom(value);
  setZoom(z);
  // Zoom changes the cell size, so the terminal must be re-measured or the shell keeps
  // wrapping at the old column count.
  setTerminalZoom(z);
}

export async function initStores() {
  try {
    await frontendReady();
    // Before settings are applied: the theme named there has to be findable.
    themeState.themes = await loadThemes();
    appState.settings = await settingsGet();
    appState.settings.ui.sidebarView = appState.settings.ui.defaultSidebarView === 'sessions' ? 'sessions' : 'open';
    applySettings(appState.settings);
    appState.settingsError = await settingsError();
    appState.notes = await notesGet();
    applyUserCss(await userCss());
    await loadAccounts();
    applySnapshot(await indexSnapshot());
    appState.loadError = null;
  } catch (e) {
    appState.loadError = String(e);
  } finally {
    appState.loading = false;
  }

  // Go emits only when the rendered projection actually changed, so this is not a
  // firehose even while a session is being written to.
  await listen<IndexSnapshot>(EVENT_INDEX_UPDATED, applySnapshot);
  // A transcript grew, which the sidebar does not show.
  await listen<Record<string, number>>(EVENT_ACTIVITY_UPDATED, (moved) => (appState.activity = { ...appState.activity, ...moved }));

  // settings.json edited outside the app. Go only emits when it genuinely differs
  // from what is loaded, so our own saves do not bounce back.
  await listen<Settings>(EVENT_SETTINGS_UPDATED, (s) => {
    appState.settings = s;
    applySettings(s);
  });

  await listen<string>('settings://error', (e) => (appState.settingsError = e));

  // notes.md edited outside the app.
  await listen<string>(EVENT_NOTES_UPDATED, (t) => (appState.notes = t));
  await listen<{ received: number; total: number }>(EVENT_RUNTIME_PROGRESS, (p) => Object.assign(runtimeDownload, p));
  await listen<string>(EVENT_USER_CSS_UPDATED, applyUserCss);
}

/** user.css goes last in <head>, so its rules win over the app's at equal specificity. */
function applyUserCss(css: string) {
  let el = document.getElementById('atc-user-css');
  if (!el) {
    el = document.createElement('style');
    el.id = 'atc-user-css';
  }
  el.textContent = css;
  document.head.append(el);
}

/** Re-read theme files, e.g. after the theme editor saved one. */
export async function reloadThemes() {
  themeState.themes = await loadThemes();
  if (appState.settings) applyThemeByName(appState.settings.ui.theme, appState.settings.ui.accent);
}

export async function refresh(force = false) {
  try {
    applySnapshot(await indexRefresh(force));
    appState.loadError = null;
  } catch (e) {
    appState.loadError = String(e);
  }
}

export const renameModelName = () => (appState.settings?.ui.renameModel === 'luna' ? 'Luna' : 'Haiku');

/** A project's name by its key. A tab restored from before its worktree was listed under the
 *  repo still has the worktree's key. */
export const projectName = (key: string | null) => (key ? appState.projects.get(appState.index.worktrees?.[key] ?? key)?.name ?? '' : '');

/** Sessions being named by the rename model, by session key. */
export const naming = new SvelteSet<string>();

/** Names each session with the rename model (#195) and keeps the name. One at a time:
 *  each run starts a CLI. */
export async function nameSessions(sessions: SessionMeta[], onNamed: (key: string, name: string) => void) {
  const failed: string[] = [];
  sessions = sessions.filter((s) => !naming.has(sessionKey(s)));
  for (const s of sessions) naming.add(sessionKey(s));
  for (const s of sessions) {
    const key = sessionKey(s);
    try {
      const name = await suggestSessionName(s.file);
      if (!appState.settings) break;
      const sessionNames = { ...appState.settings.projects.sessionNames, [key]: name };
      if (s.provider === 'claude') {
        await renameSession(s.file, name);
        delete sessionNames[key];
      }
      await saveSettings({ ...appState.settings, projects: { ...appState.settings.projects, sessionNames } });
      onNamed(key, name);
    } catch (e) {
      failed.push(`${s.label}: ${e instanceof Error ? e.message : e}`);
    } finally {
      naming.delete(key);
    }
  }
  await refresh();
  if (failed.length) appState.error = `Could not name ${failed.join('; ')}`;
}

/** Claude accounts (#252), secrets masked. */
export const accountState = $state({ list: [] as Account[], /** An account to add, filled in by Get a token. */ draft: null as Account | null });
export async function loadAccounts() {
  try {
    accountState.list = await accountList();
  } catch (e) {
    appState.error = String(e);
  }
}
export const accountLabel = (id: string) => accountState.list.find((a) => a.id === id)?.label ?? 'Claude login';
/** The account a Claude tab runs as: the one its session last ran as, else the default.
 *  '' is the ~/.claude login, which a removed account falls back to. */
export function accountFor(session?: string | null): string {
  const known = (id: string) => id === '' || accountState.list.some((a) => a.id === id);
  const last = session ? appState.settings?.projects.sessionAccounts?.[session] : undefined;
  if (last !== undefined && known(last)) return last;
  const d = appState.settings?.claude.account ?? '';
  return known(d) ? d : '';
}
/** Notes which account `session` (`provider:id`) ran as, once there are accounts to tell apart. */
export async function rememberAccount(session: string, id: string) {
  const s = appState.settings;
  if (!s || !accountState.list.length || s.projects.sessionAccounts?.[session] === id) return;
  await saveSettings({ ...s, projects: { ...s.projects, sessionAccounts: { ...s.projects.sessionAccounts, [session]: id } } });
}

/** Archives sessions or brings them back; a session is snoozed or archived, not both. */
export async function setArchived(keys: string[], archive: boolean) {
  const s = appState.settings;
  if (!s) return;
  const archived = new Set(s.projects.archived ?? []);
  const snoozed = { ...s.projects.snoozed };
  for (const k of keys) {
    delete snoozed[k];
    if (archive) archived.add(k);
    else archived.delete(k);
  }
  await saveSettings({ ...s, projects: { ...s.projects, archived: [...archived], snoozed } });
}

/** Snoozes a session until a time, or wakes it with null (#407). */
export async function snooze(key: string, until: number | null) {
  const s = appState.settings;
  if (!s) return;
  const snoozed = { ...s.projects.snoozed };
  if (until === null) delete snoozed[key];
  else snoozed[key] = until;
  const archived = (s.projects.archived ?? []).filter((k) => k !== key);
  await saveSettings({ ...s, projects: { ...s.projects, archived, snoozed } });
}

export async function saveSettings(next: Settings) {
  const prev = appState.settings;
  appState.settings = next;
  // Our own writes never come back as settings://updated, so apply them here.
  if (
    prev?.ui.zoom !== next.ui.zoom ||
    prev?.ui.theme !== next.ui.theme ||
    prev?.ui.accent !== next.ui.accent ||
    JSON.stringify(prev?.ui.projectThemes) !== JSON.stringify(next.ui.projectThemes) ||
    JSON.stringify(prev?.terminal) !== JSON.stringify(next.terminal)
  ) {
    applySettings(next);
  } else {
    if (prev?.ui.animations !== next.ui.animations || prev?.ui.animationSpeed !== next.ui.animationSpeed) applyMotion();
    applyUi(next.ui);
  }
  // This write carries everything a pending debounced one would.
  if (saveTimer !== undefined) {
    clearTimeout(saveTimer);
    saveTimer = undefined;
  }
  try {
    await settingsSet(next);
  } catch (e) {
    appState.error = String(e);
  }
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** Update state and apply immediately, but write the file at most once per burst. */
function saveSettingsDebounced(next: Settings) {
  appState.settings = next;
  if (saveTimer !== undefined) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    // Whatever is current when the burst ends, not what started it.
    if (appState.settings) void settingsSet(appState.settings).catch((e) => (appState.error = String(e)));
  }, SETTINGS_SAVE_DEBOUNCE_MS);
}

export type SidebarView = 'sessions' | 'open';

export function sidebarView(): SidebarView {
  return appState.settings?.ui.sidebarView === 'sessions' ? 'sessions' : 'open';
}

export function setSidebarView(view: SidebarView) {
  if (!appState.settings || sidebarView() === view) return;
  // In place, so only what reads the view updates; a new settings object re-derived the
  // whole sidebar on every switch (#117).
  appState.settings.ui.sidebarView = view;
  saveSettingsDebounced(appState.settings);
}

let notesTimer: ReturnType<typeof setTimeout> | undefined;

/** Typing saves after a pause; `now` is for blur and checkbox clicks. */
export function saveNotes(text: string, now = false) {
  appState.notes = text;
  if (notesTimer !== undefined) clearTimeout(notesTimer);
  const write = () => {
    notesTimer = undefined;
    void notesSet(appState.notes).catch((e) => (appState.error = String(e)));
  };
  if (now) write();
  else notesTimer = setTimeout(write, SETTINGS_SAVE_DEBOUNCE_MS);
}

export function currentZoom(): number {
  return normalizeZoom(appState.settings?.ui.zoom ?? 1);
}

/** `direction` of 0 resets to 100%. */
export async function adjustZoom(direction: 1 | -1 | 0) {
  if (!appState.settings) return;
  const next = direction === 0 ? 1 : stepZoom(currentZoom(), direction);
  if (next === currentZoom()) return;
  saveSettingsDebounced({
    ...appState.settings,
    ui: { ...appState.settings.ui, zoom: next },
  });
  applyZoom(next);
}

export function sidebarOpen(): boolean {
  return appState.settings?.ui.sidebarOpen ?? true;
}

export async function toggleSidebar() {
  if (!appState.settings) return;
  await saveSettings({
    ...appState.settings,
    ui: { ...appState.settings.ui, sidebarOpen: !appState.settings.ui.sidebarOpen },
  });
}

// Module-level reactive state does not survive a hot swap: Vite keeps this module while
// Svelte rebuilds the components around it, leaving listeners bound to a dead store.
// Same failure mode as terminal/manager.ts — reload instead.
if (import.meta.hot) {
  import.meta.hot.accept(() => window.location.reload());
}
