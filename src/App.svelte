<script lang="ts">
  import { onMount, tick, untrack, type Snippet } from 'svelte';
  import { fly } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import ProviderPicker from './lib/ProviderPicker.svelte';
  import SetupPanel from './settings/SetupPanel.svelte';
  import { AGENTS, enabledAgents, providerName, sessionKey } from './lib/agents';
  import { checkClis } from './lib/clis.svelte';
  import InlineRename from './lib/InlineRename.svelte';
  import TabBar from './tabs/TabBar.svelte';
  import ProviderIcon from './lib/ProviderIcon.svelte';
  import StatusDot from './lib/StatusDot.svelte';
  import DebugOverlay from './debug/DebugOverlay.svelte';
  import ProjectFiles from './sidebar/ProjectFiles.svelte';
  import RightSidebar from './side/RightSidebar.svelte';
  import SidePages from './side/SidePages.svelte';
  import { side, viewable, viewer } from './lib/viewed.svelte';
  import Sidebar from './sidebar/Sidebar.svelte';
  import FindBar from './terminal/FindBar.svelte';
  import SettingsPanel from './settings/SettingsPanel.svelte';
  import UsagePanel from './usage/UsagePanel.svelte';
  import ShortcutsPanel from './settings/ShortcutsPanel.svelte';
  import ConfirmDialog from './lib/ConfirmDialog.svelte';
  import Icon from './lib/Icon.svelte';
  import Tooltip from './lib/Tooltip.svelte';
  import UsageChip from './tabs/UsageChip.svelte';
  import HeaderStats from './tabs/HeaderStats.svelte';
  import { loadClaudeLimits, loadContextSoon, planState } from './lib/limits.svelte';
  import {
    isPermissionGranted,
    requestPermission,
    sendNotification,
    pageZoom,
    saveText,
    listen,
  } from './lib/desktop';
  import {
    accountFor,
    accountLabel,
    accountState,
    adjustZoom,
    appState,
    chord,
    currentZoom,
    enterMs,
    initStores,
    nameSessions,
    naming,
    projectName,
    previewTheme,
    refresh,
    refreshMs,
    rememberAccount,
    saveSettings,
    sidebarOpen,
    toggleSidebar,
    setSidebarView,
    setThemeProject,
    sidebarView,
    themeState,
    setArchived,
    snooze,
  } from './lib/stores.svelte';
  import { cssVariables, isLight } from './lib/theme';
  import {
    bindSessions,
    closeTab,
    cycleTab,
    displayTitle,
    focusActiveTerminal,
    getActiveKey,
    getTab,
    busyWith,
    listTabs,
    mount as mountTerminals,
    onAttention,
    onChange,
    onChord,
    openTab,
    screenText,
    refit,
    refitNow,
    tabAt,
    hasSelection,
    copySelection,
    pasteInto,
    selectAllIn,
    clearTerminal,
    renameTab,
    activate,
    focusOtherPane,
    isSplit,
    toggleMosaic,
    getSplitRatio,
    setSplitRatio,
    splitWith,
    unsplit,
    openAgentTab,
    setAgentTitle,
    sendText,
    pressEsc,
    markDone,
    restoreStopped,
    type AttentionReason,
    type Tab,
    parked,
  } from './terminal/manager';
  import AgentView from './agent/AgentView.svelte';
  import { agents, ask, interrupt, startAgent, whenClosed } from './agent/agent.svelte';
  import { markdownOf } from './agent/export';
  import { attachments, drafts } from './agent/quotes.svelte';
  import type { Attached } from './agent/stash.svelte';
  import { planLimits, sessionLimit } from './lib/plan';
  import { actionList, chordFor, matchChord, type Action } from './lib/keymap';
  import CommandPalette, { type Command, type CommandAction } from './lib/CommandPalette.svelte';
  import ContextMenu, { type MenuItem } from './sidebar/ContextMenu.svelte';
  import type { IconName } from './lib/Icon.svelte';
  import { relativeTime } from './lib/format';
  import { parseSavedTabs, type SavedTab } from './lib/restore';
  import { agentCommand, appendLog, firstRun, gitChanges, keepAwake, openLink, openPath, pickFolder, scratchDir, sessionPreview, signInCommand, takeOpen, warmClaude, type GitChanges } from './lib/ipc';
  import { projectKey } from './lib/paths';
  import { handoffPrompt, resolveSessions, type TabRef } from './lib/sessions';
  import { zoomLabel } from './lib/zoom';
  import type { ChatItem } from '../sidecar/protocol';
  import type { Account, AgentProvider, Project, SessionMeta, TabKey, TabSummary } from './types';
  import { describeThreads } from './lib/about.svelte';
  import { markTitle, tabMark, type SessionMark } from './lib/format';
  import { groupByProject, nextWaiting, stateWord, triageOrder } from './lib/triage';

  let wrapper: HTMLDivElement;
  let tabs = $state<TabSummary[]>([]);
  let activeKey = $state<TabKey | null>(null);
  let openProjectKeys = $state<Set<string>>(new Set());
  let tabSessions = $state<(TabRef & { activity: SessionMark; exited: boolean })[]>([]);

  /** Which sidebar session each tab is showing. See `resolveSessions` for how. */
  const tabToSession = $derived(resolveSessions(tabSessions, appState.index.projects));
  /** The tabs with their session, and whether it is snoozed or archived (#407). */
  const threads = $derived.by((): TabSummary[] => {
    const archived = new Set(appState.settings?.projects.archived ?? []);
    const snoozed = appState.settings?.projects.snoozed ?? {};
    return tabs.map((t) => {
      const session = tabToSession.get(t.key);
      if (!session) return t;
      const snoozedUntil = snoozed[session];
      return { ...t, session, snoozedUntil, shelf: snoozedUntil ? 'snoozed' : archived.has(session) ? 'archived' : undefined };
    });
  });
  // An agent put aside comes back once it works again, as one marked done does.
  let worked = new Map<TabKey, boolean>();
  $effect(() => {
    const was = worked;
    worked = new Map(threads.map((t) => [t.key, t.activity === 'working']));
    for (const t of threads) {
      if (t.shelf && was.get(t.key) === false && t.activity === 'working') void setArchived([t.session!], false);
    }
  });
  /** Ends the snoozes that are up. */
  async function wakeSnoozed() {
    for (const [session, until] of Object.entries(appState.settings?.projects.snoozed ?? {})) {
      if (until > Date.now()) continue;
      const t = threads.find((x) => x.session === session);
      await snooze(session, null);
      if (t) void notifyAttention(t.key, t.title, t.provider, 'woke');
    }
  }
  onMount(() => {
    const timer = setInterval(() => void wakeSnoozed(), 10_000);
    return () => clearInterval(timer);
  });
  const allSessions = $derived(appState.index.projects.flatMap((p) => p.sessions));
  const sessionLabels = $derived(new Map(allSessions.filter((s) => s.labelSource !== 'uuid').map((s) => [sessionKey(s), s.label] as const)));
  // A chat tab takes its session's name once the index has one: Claude's title, a rename.
  $effect(() => {
    for (const t of tabs) {
      const label = t.provider && !t.terminal ? sessionLabels.get(tabToSession.get(t.key) ?? '') : undefined;
      if (label) setAgentTitle(t.key, label);
    }
  });

  $effect(() => {
    if (restoring || !activeKey) return;
    const start = parked.get(activeKey);
    parked.delete(activeKey);
    if (start) untrack(() => start());
  });

  /**
   * An agent tab: ATC's chat over the sidecar, or with `terminal` (by default the setting)
   * the CLI's own TUI in a terminal. `session` resumes one; `task` is the first message.
   */
  async function openAgent(key: TabKey, title: string, cwd: string, projectKey: string | null, provider: AgentProvider, o: { session?: string | null; chat?: boolean; task?: string; terminal?: boolean; account?: string; model?: string; effort?: string; mode?: string; resumeAt?: number } = {}) {
    if (o.chat) chatTabs.add(key);
    const account = provider === 'claude' ? (o.account ?? accountFor(o.session ? `claude:${o.session}` : null)) : '';
    const isNew = !getTab(key);
    // One left by a tab closed before it was shown.
    if (isNew) parked.delete(key);
    const park = provider === 'opencode' && restoring;
    // OpenCode's terminal can't start read-only: only a session made by the chat is.
    const chatOnly = provider === 'opencode' && o.chat && !o.session;
    if (!chatOnly && (o.terminal ?? appState.settings?.ui.agentView === 'terminal')) {
      const command = (task?: string) => agentCommand(provider, session, o.chat, task);
      // A new session is found by what was not there before it started.
      const session = o.session ?? null;
      const known = session ? [] : appState.index.projects.flatMap((p) => p.sessions.map(sessionKey));
      await guard(async () => {
        await openTab(key, title, { cwd, account, initialCommand: park ? null : await command(o.task) }, projectKey, provider, known);
        if (isNew && park) parked.set(key, (task) => void guard(async () => sendText(key, await command(task))));
      });
      return;
    }
    openAgentTab(key, title, cwd, projectKey, provider, account);
    const start = (task = o.task) => void startAgent(key, provider, cwd, { ...o, task, account });
    if (isNew) park ? parked.set(key, start) : start();
  }

  /** What the switch warning is about; null when it is not showing. */
  let switching = $state<{ key: TabKey; title: string; name: string; toTerminal: boolean; working: boolean; fresh: boolean } | null>(null);
  let dontWarn = $state(false);

  /** Ctrl+` and the switch buttons: warns first, unless the warning was turned off. */
  function requestSwitch(key: TabKey) {
    const t = getTab(key);
    if (!t?.provider) return;
    const working = t.term ? t.activity === 'working' : !!agents[key]?.working;
    if (!working && appState.settings?.ui.confirmSwitch === false) return void switchView(key);
    dontWarn = false;
    switching = {
      key,
      title: displayTitle(t),
      name: providerName(t.provider),
      toTerminal: !t.term,
      working,
      fresh: !sessionIdOf(t),
    };
  }

  function finishSwitch(confirmed: boolean) {
    const s = switching;
    switching = null;
    if (confirmed && dontWarn && appState.settings) void saveSettings({ ...appState.settings, ui: { ...appState.settings.ui, confirmSwitch: false } });
    if (s && confirmed) void switchView(s.key);
    else focusActiveTerminal();
  }

  /** Moves an agent tab between the chat and the CLI's own terminal, on the same session.
   *  Only one of them can drive a session, so the tab closes and reopens in the other. */
  async function switchView(key: TabKey) {
    const t = getTab(key);
    if (!t?.provider || !t.cwd) return;
    const id = sessionIdOf(t);
    const { provider, cwd, projectKey: pk, account } = t;
    const title = displayTitle(t);
    const chat = chatTabs.has(key);
    const terminal = !t.term;
    const t0 = performance.now();
    const at = () => `${Math.round(performance.now() - t0)} ms`;
    await closeTab(key);
    const closed = at();
    await whenClosed(key);
    const released = at();
    const next: TabKey = id ? `session:${provider}:${id}` : key;
    await openAgent(next, title, cwd, pk, provider, { session: id, chat, terminal, account });
    const opened = at();
    const ready = await new Promise<string>((done) => {
      const finish = (v: string) => (clearTimeout(timer), off(), done(v));
      const check = () => getTab(next)?.activity != null && finish(at());
      const timer = setTimeout(() => finish('not seen in 30 s'), 30_000);
      const off = onChange(check);
      check();
    });
    void appendLog(`switch ${terminal ? 'chat to terminal' : 'terminal to chat'} (${provider}${id ? ` ${id}` : ''}): tab closed ${closed}, old CLI gone ${released}, new tab open ${opened}, ${providerName(provider)} ready ${ready}`).catch(() => {});
  }

  /** Moves an agent tab's chat into its pane, where the manager lays it out. */
  function portal(node: HTMLElement, target: HTMLElement) {
    target.appendChild(node);
    return { destroy: () => node.remove() };
  }

  /** Which sessions have a tab, and what Claude is doing in each. */
  const sessionMarks = $derived.by(() => {
    const marks = new Map<string, SessionMark>();
    for (const t of tabSessions) {
      if (t.exited) continue;
      const id = tabToSession.get(t.key);
      if (id) marks.set(id, t.activity);
    }
    return marks;
  });

  // Which account each Claude session ran as, so resuming it picks that one again (#252).
  $effect(() => {
    for (const [key, session] of tabToSession) {
      const t = getTab(key);
      if (t?.provider === 'claude') void rememberAccount(session, t.account);
    }
  });

  /** The sidebar row to highlight: the session the focused tab is showing. */
  const activeSessionId = $derived(activeKey ? (tabToSession.get(activeKey) ?? null) : null);

  /** The session a tab is showing, for deciding how to restore it. */
  function sessionIdOf(t: Tab): string | null {
    const key = t.boundSession ?? tabToSession.get(t.key);
    return key ? key.slice(key.indexOf(':') + 1) : null;
  }

  // --- restore tabs on launch
  const TABS_KEY = import.meta.env.VITE_ATC_PLAYGROUND === '1' ? 'atc.playground.tabs' : 'atc.tabs';
  /** Until startup has reopened the saved tabs, saving would overwrite them. */
  let restoring = $state(true);

  /** Tabs started as chats, so saving and restoring keeps their chat arguments. */
  const chatTabs = new Set<TabKey>();

  let savedTabs = '';
  function saveTabs(all: Tab[]) {
    if (restoring) return;
    // Exited tabs are kept: they are still in the tab bar, and on quit every shell exits
    // just before the window goes, which must not wipe what gets restored.
    const tabs = all.map((t): SavedTab => {
      const common = {
        projectKey: t.projectKey,
        customTitle: t.customTitle,
        ...(chatTabs.has(t.key) ? { chat: true as const } : {}),
        ...(t.provider && t.term ? { terminal: true as const } : {}),
        ...(t.account ? { account: t.account } : {}),
      };
      const done = { ...(t.done ? { done: true as const } : {}), ...(t.stoppedAt ? { since: t.stoppedAt } : {}), ...(t.startedBy ? { startedBy: t.startedBy.title } : {}) };
      const sessionId = sessionIdOf(t);
      if (sessionId && t.cwd) return { kind: 'session', provider: t.provider ?? 'claude', sessionId, cwd: t.cwd, ...common, ...done, ...(agents[t.key]?.resumeAt ? { resumeAt: agents[t.key].resumeAt! } : {}), ...(t.provider === 'opencode' && !t.term && t.autoTitle ? { title: t.autoTitle } : {}) };
      if (t.provider && t.cwd) return { kind: 'agent', provider: t.provider, cwd: t.cwd, ...common, ...done };
      return { kind: 'shell', cwd: t.cwd, project: t.key.startsWith('project:'), projectKey: t.projectKey, customTitle: t.customTitle };
    });
    try {
      const active = all.findIndex((t) => t.key === activeKey);
      const text = JSON.stringify({ tabs, active });
      // Every tab event lands here (titles change constantly); only real changes write.
      if (text === savedTabs) return;
      localStorage.setItem(TABS_KEY, text);
      savedTabs = text;
    } catch {
      // Storage unavailable: tabs just are not restored next time.
    }
  }

  /** Reopen last session's tabs. False when there was nothing to reopen. */
  async function restoreTabs(): Promise<boolean> {
    if (appState.settings?.ui.restoreTabs === false) return false;
    let saved;
    try {
      saved = parseSavedTabs(localStorage.getItem(TABS_KEY));
    } catch {
      saved = null;
    }
    if (!saved) return false;

    const keys: TabKey[] = [];
    for (const t of saved.tabs) {
      let key: TabKey;
      if (t.kind === 'session') {
        key = `session:${t.provider}:${t.sessionId}`;
        const label = appState.index.projects
          .flatMap((p) => p.sessions)
          .find((s) => s.id === t.sessionId && s.provider === t.provider)?.label;
        await openAgent(key, label ?? providerName(t.provider), t.cwd ?? '', t.projectKey, t.provider, { session: t.sessionId, chat: t.chat, terminal: !!t.terminal, account: t.account, resumeAt: t.resumeAt });
        if (t.title) setAgentTitle(key, t.title);
      } else if (t.kind === 'agent') {
        counter += 1;
        key = t.chat ? `agent:${t.provider}:chat-${counter}` : `agent:${t.provider}:${counter}`;
        await openAgent(key, providerName(t.provider), t.cwd ?? '', t.projectKey, t.provider, { chat: t.chat, terminal: !!t.terminal, account: t.account });
      } else if (t.kind === 'shell' && t.project && t.projectKey) {
        key = `project:${t.projectKey}`;
        const name = appState.index.projects.find((p) => p.key === t.projectKey)?.name ?? 'pwsh';
        await guard(() => openTab(key, name, { cwd: t.cwd }, t.projectKey));
      } else {
        // Fresh plain keys, so the counter cannot collide with a restored tab.
        counter += 1;
        key = `plain:${counter}`;
        await guard(() => openTab(key, `pwsh ${counter}`, { cwd: t.cwd }, t.projectKey));
      }
      if (t.customTitle) renameTab(key, t.customTitle);
      if (t.kind !== 'shell' && t.startedBy && getTab(key)) getTab(key)!.startedBy = { key: null, title: t.startedBy };
      if (t.kind !== 'shell' && t.done) markDone(key);
      if (t.kind !== 'shell' && t.since) restoreStopped(key, t.since);
      keys.push(key);
    }
    const focus = keys[saved.active];
    if (focus) activate(focus);
    return listTabs().length > 0;
  }
  let showDebug = $state(false);
  let showFind = $state(false);
  type PageName = 'settings' | 'usage' | 'shortcuts' | 'setup' | 'files';
  let page = $state<PageName | null>(null);
  let settingsAt = $state<string | undefined>();
  function openStorage() {
    settingsAt = 's-storage';
    page = 'settings';
  }
  $effect(() => {
    if (page !== 'settings') settingsAt = undefined;
  });
  /** Settings, setup and shortcuts open over the whole app, which waits behind them. */
  const popup = $derived(page === 'settings' || page === 'shortcuts' || page === 'setup');
  /** The folder of the tab in front. */
  const activeFolder = $derived.by(() => {
    const p = activeProject();
    if (p?.path) return { path: p.path, name: p.name };
    const cwd = shown?.cwd;
    return cwd ? { path: cwd, name: cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd } : null;
  });
  /** Whose instructions and memory the `files` page shows. */
  let filesOf = $state<{ path: string; name: string } | null>(null);
  function openFiles(path: string, name: string) {
    side.page = null;
    filesOf = { path, name };
    page = 'files';
  }
  let renamingTab = $state<TabKey | null>(null);
  /** A busy tab waiting on the close confirmation. */
  let closing = $state<{ key: TabKey; title: string; what: string } | null>(null);

  function togglePage(p: PageName) {
    page = page === p ? null : p;
  }
  let error = $state<string | null>(null);
  let counter = 0;

  const open = $derived(sidebarOpen());
  // Same limits as the settings page.
  const SIDEBAR_MIN = 160;
  const SIDEBAR_MAX = 800;
  const SIDEBAR_DEFAULT = 260;
  /** Svelte's `cubicOut`, which the drawer uses, so drawer and terminal move as one. */
  const DRAWER_EASE = 'cubic-bezier(0.33, 1, 0.68, 1)';
  /** Live width while the edge is being dragged; saved once, when the drag ends. */
  let dragWidth = $state<number | null>(null);
  const width = $derived(dragWidth ?? appState.settings?.ui.sidebarWidth ?? SIDEBAR_DEFAULT);
  const right = $derived(appState.settings?.ui.sidebarSide === 'right');

  function saveSidebarWidth(w: number) {
    if (!appState.settings || appState.settings.ui.sidebarWidth === w) return;
    void saveSettings({ ...appState.settings, ui: { ...appState.settings.ui, sidebarWidth: w } });
  }

  let viewerDrag = $state<number | null>(null);
  const viewerWidth = $derived(viewerDrag ?? Math.min(360, appState.settings?.ui.viewerWidth ?? 300));
  const toggleSide = () => (side.open = !side.open);
  // One page at a time over the chat, but for a preview, which goes on top.
  $effect(() => {
    if (side.page) untrack(() => (page === 'usage' || page === 'files') && (page = null));
  });
  function startViewerResize(e: PointerEvent) {
    const from = viewerWidth;
    dragEdge(e, (dx) => (viewerDrag = Math.min(360, Math.max(240, from - dx))), () => {
      if (appState.settings && viewerDrag !== null) void saveSettings({ ...appState.settings, ui: { ...appState.settings.ui, viewerWidth: viewerDrag } });
      viewerDrag = null;
    });
  }

  function startResize(e: PointerEvent) {
    const from = width;
    dragEdge(e, (dx) => (dragWidth = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, from + (right ? -dx : dx)))), () => {
      if (dragWidth !== null) saveSidebarWidth(dragWidth);
      dragWidth = null;
    });
  }

  function dragEdge(e: PointerEvent, onMove: (dx: number) => void, onEnd: () => void) {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const move = (ev: PointerEvent) => onMove(Math.round((ev.clientX - startX) / pageZoom()));
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      onEnd();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }

  let split = $state(false);
  let splitRatio = $state(0.5);

  function dragSplit(e: PointerEvent) {
    if (e.button !== 0) return;
    const handle = e.currentTarget as HTMLElement;
    const box = wrapper.getBoundingClientRect();
    handle.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => setSplitRatio((m.clientX - box.left) / box.width);
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
  }

  function sync() {
    split = isSplit();
    splitRatio = getSplitRatio();
    const all = listTabs();
    tabs = all.map((t) => ({
      key: t.key,
      provider: t.provider,
      account: t.account,
      title: displayTitle(t),
      exited: t.exited,
      attention: t.attention,
      asking: t.asking,
      done: t.done,
      startedBy: t.startedBy?.title,
      queued: t.queued,
      cwd: t.cwd,
      activity: t.activity,
      agents: t.agents,
      projectKey: t.projectKey,
      since: t.markSince,
      terminal: !!t.provider && !!t.term,
    }));
    const nextActive = getActiveKey();
    // Picking a tab means the user wants the terminal, not the page covering it.
    if (nextActive !== activeKey) page = side.page = viewer.shown = null;
    activeKey = nextActive;
    openProjectKeys = new Set(all.flatMap((t) => (t.projectKey ? [t.projectKey] : [])));
    // Before saveTabs: it asks which session each tab is showing, and that answer is
    // derived from this list. Saving first would persist the previous tick's answer.
    tabSessions = all.map((t) => ({
      key: t.key,
      provider: t.provider,
      projectKey: t.projectKey,
      cwd: t.cwd,
      claudeName: t.claudeName,
      boundSession: t.boundSession,
      existingSessions: t.existingSessions,
      startedAt: t.startedAt,
      activity: tabMark({ ...t, exited: false }) as SessionMark,
      exited: t.exited,
    }));
    saveTabs(all);
  }

  async function guard(fn: () => Promise<unknown>) {
    try {
      await fn();
      error = null;
    } catch (e) {
      error = String(e);
    }
  }

  /** Split beside the next tab, opening a shell when there is no other (#21). */
  async function toggleSplit() {
    if (isSplit()) return unsplit();
    const current = activeKey;
    let other = tabs.find((t) => t.key !== current)?.key ?? null;
    if (!other) {
      // A new tab becomes the active one.
      await newTab();
      other = getActiveKey();
    }
    if (current && other && other !== current) {
      activate(current);
      splitWith(other);
    }
  }

  function newTab() {
    const p = appState.settings?.ui.newTabIn === 'project' ? activeProject() : undefined;
    if (p) return newShellIn(p);
    counter += 1;
    return guard(() => openTab(`plain:${counter}`, `pwsh ${counter}`, { cwd: null }));
  }

  function openProject(p: Project) {
    if (!p.path) return;
    return guard(() => openTab(`project:${p.key}`, p.name, { cwd: p.path }, p.key));
  }

  /** Always a fresh tab, unlike openProject which focuses an existing one. */
  function newShellIn(p: Project) {
    if (!p.path) return;
    counter += 1;
    return guard(() => openTab(`plain:${counter}`, p.name, { cwd: p.path }, p.key));
  }

  /**
   * Start an agent on `task` without leaving the current tab. The new tab has to be shown
   * for a frame to spawn at its real size, then focus goes back.
   */
  function dispatch(p: Project, provider: AgentProvider, task: string) {
    if (!p.path) return;
    counter += 1;
    const key: TabKey = `agent:${provider}:${counter}`;
    const back = activeKey;
    const path = p.path;
    return guard(async () => {
      await openAgent(key, task.slice(0, 40), path, p.key, provider, { task });
      if (back) activate(back);
    });
  }


  /** With `chat`, the agent starts with the chat arguments and cannot change anything. */
  function newAgentIn(p: Project, provider: AgentProvider, chat = false, account?: string) {
    if (!p.path) return;
    counter += 1;
    const key: TabKey = chat ? `agent:${provider}:chat-${counter}` : `agent:${provider}:${counter}`;
    openAgent(key, p.name, p.path, p.key, provider, { chat, account });
  }

  /** A new tab in the session's directory that starts from a short handoff of it, not its whole history (#294). */
  function freshFrom(p: Project, s: SessionMeta, model?: string) {
    const cwd = s.cwd ?? p.path;
    if (!cwd) return;
    counter += 1;
    const key: TabKey = `agent:${s.provider}:${counter}`;
    void guard(async () => {
      const task = handoffPrompt(s, await sessionPreview(s.file));
      await openAgent(key, p.name, cwd, p.key, s.provider, { task, model, account: accountFor(sessionKey(s)) });
    });
  }
  function newSessionOn(tab: TabKey, model: string) {
    const id = tabToSession.get(tab);
    for (const p of appState.index.projects) {
      const s = p.sessions.find((x) => sessionKey(x) === id);
      if (s) return freshFrom(p, s, model);
    }
  }

  /** A copy of an OpenCode chat in a new tab, whole or up to before one of your messages,
   *  which then waits in the new tab's box. */
  function forkChat(key: TabKey, before?: ChatItem) {
    const t = getTab(key);
    if (!t?.cwd) return;
    const { cwd, projectKey: pk } = t;
    void guard(async () => {
      const f = await ask<{ id: string; title: string }>(key, 'fork', before?.turn ? { before: before.turn } : {});
      const next: TabKey = `session:opencode:${f.id}`;
      if (before?.text) drafts[next] = before.text;
      await openAgent(next, f.title, cwd, pk, 'opencode', { session: f.id, chat: chatTabs.has(key), terminal: false });
    });
  }

  /** Reopens a chat that has not started yet in another folder. */
  function moveTo(key: TabKey, cwd: string, text: string, images: Attached[]) {
    const t = getTab(key);
    if (!t?.provider) return;
    const { provider, projectKey: pk, account } = t;
    const title = displayTitle(t);
    const chat = chatTabs.has(key);
    const { model, mode, effort } = agents[key];
    void guard(async () => {
      await closeTab(key);
      await whenClosed(key);
      counter += 1;
      const next: TabKey = chat ? `agent:${provider}:chat-${counter}` : `agent:${provider}:${counter}`;
      drafts[next] = text;
      attachments[next] = images;
      await openAgent(next, title, cwd, pk, provider, { chat, account, terminal: false, model: model ?? undefined, mode: mode ?? undefined, effort: effort ?? undefined });
    });
  }

  function exportChat(key: TabKey, as: 'md' | 'json') {
    const t = getTab(key);
    if (!t?.provider || !agents[key]) return;
    const title = displayTitle(t);
    const name = providerName(t.provider);
    void guard(async () => {
      const text = as === 'json' ? await ask<string>(key, 'export') : markdownOf(title, name, agents[key].items);
      const file = title.replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').trim().slice(0, 80) || 'chat';
      await saveText({ defaultPath: `${file}.${as}`, filters: [{ name: as === 'json' ? 'JSON' : 'Markdown', extensions: [as] }] }, text);
    });
  }

  /** Ask an agent, or with `chat` chat with one, in the scratch directory. */
  function inScratch(provider: AgentProvider, chat = false) {
    void guard(async () => {
      const cwd = await scratchDir();
      const name = chat ? `${providerName(provider)} chat` : `Ask ${providerName(provider)}`;
      await newAgentIn({ key: projectKey(cwd), path: cwd, name, pinned: false, exists: true, lastActiveMs: 0, sessions: [] }, provider, chat);
    });
  }

  /** No project: the scratch directory. */
  let picker = $state<{ project: Project | null } | null>(null);
  /** Asks which agent to start, unless only one is on. */
  function pickAgent(project: Project | null) {
    const on = enabledAgents(appState.settings);
    picker = { project };
    if (on.length === 1) finishPicker(on[0]);
  }
  function finishPicker(provider?: AgentProvider) {
    const target = picker;
    picker = null;
    if (!provider || !target) { void tick().then(focusActiveTerminal); return; }
    if (target.project) void newAgentIn(target.project, provider);
    else inScratch(provider);
  }

  /** A folder as a project: the indexed one, else a new one named after the folder. */
  function folderProject(path: string): Project {
    const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
    return appState.index.projects.find((p) => p.key === projectKey(path)) ?? { key: projectKey(path), path, name, pinned: false, exists: true, lastActiveMs: 0, sessions: [] };
  }

  /** A folder that is not a project yet: pick it, then pick the agent to start there. */
  async function openFolder() {
    const path = await pickFolder().catch((e) => void (error = String(e)));
    if (path) pickAgent(folderProject(path));
  }

  // --- right-click: ATC's own menu, never the WebView's
  let contextMenu = $state<{ x: number; y: number; items: MenuItem[]; dropdown?: boolean } | null>(null);

  function terminalItems(key: TabKey): MenuItem[] {
    const selected = hasSelection(key);
    return [
      { label: 'Copy', icon: 'copy', hint: 'Ctrl+C', disabled: !selected, run: () => void copySelection(key) },
      { label: 'Paste', icon: 'paste', hint: 'Ctrl+V', run: () => void pasteInto(key) },
      { label: 'Select all', run: () => selectAllIn(key) },
      { label: 'Clear terminal', run: () => clearTerminal(key) },
      { label: 'Find…', icon: 'search', sep: true, hint: chordFor('find'), run: () => runAction('find') },
      { label: isSplit() ? 'Back to one pane' : 'Split', icon: 'split', hint: chordFor('toggleSplit'), run: () => void toggleSplit() },
      { label: 'Rename tab…', icon: 'pencil', hint: chordFor('renameTab'), run: () => (renamingTab = key) },
      { label: 'Close tab', icon: 'close', sep: true, hint: chordFor('closeTab'), run: () => void requestClose(key) },
    ];
  }

  /** Cut, copy and paste for text boxes and the notes pad, through the browser's own commands. */
  function editItems(field: HTMLElement): MenuItem[] {
    const input = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field : null;
    const selected = input ? input.selectionStart !== input.selectionEnd : !document.getSelection()?.isCollapsed;
    const exec = (command: string) => () => {
      field.focus();
      document.execCommand(command);
    };
    return [
      { label: 'Cut', hint: 'Ctrl+X', disabled: !selected, run: exec('cut') },
      { label: 'Copy', icon: 'copy', hint: 'Ctrl+C', disabled: !selected, run: exec('copy') },
      {
        label: 'Paste',
        icon: 'paste',
        hint: 'Ctrl+V',
        run: () =>
          void navigator.clipboard.readText().then((text) => {
            field.focus();
            document.execCommand('insertText', false, text);
          }),
      },
      { label: 'Select all', hint: 'Ctrl+A', sep: true, run: () => (input ? (input.focus(), input.select()) : exec('selectAll')()) },
    ];
  }

  /** Runs after any component's own menu, which marks the event handled. */
  function onContextMenu(e: MouseEvent) {
    if (e.defaultPrevented) return;
    e.preventDefault();
    const target = e.target as HTMLElement;
    const link = target.closest<HTMLAnchorElement>('a[href]');
    // A link in a chat sits inside its tab, so the tab's menu must not take it.
    const key = link ? null : tabAt(target);
    if (key) {
      activate(key);
      contextMenu = { x: e.clientX, y: e.clientY, items: terminalItems(key) };
      return;
    }
    const field = target.closest<HTMLElement>('input, textarea, [contenteditable="true"]');
    if (link) {
      // Read now: a streaming reply can replace the anchor while the menu is open.
      const href = link.getAttribute('href')!;
      const path = link.dataset.path;
      const open = () => openLink(path ?? href).catch((err) => (appState.error = String(err)));
      const copy = () => navigator.clipboard.writeText(path ?? href).catch(() => (appState.error = 'Could not copy to the clipboard'));
      const items: MenuItem[] = [
        { label: 'Open', run: () => void open() },
        ...(path && viewable(path) ? [{ label: 'Open in its own app', run: () => void openPath(path).catch((err) => (appState.error = String(err))) }] : []),
        { label: 'Copy link', icon: 'copy', run: () => void copy() },
      ];
      if (field) items.push(...editItems(field).map((item, i) => (i ? item : { ...item, sep: true })));
      contextMenu = { x: e.clientX, y: e.clientY, items };
      return;
    }
    if (field) contextMenu = { x: e.clientX, y: e.clientY, items: editItems(field) };
  }

  function openUsage() {
    side.page = null;
    page = 'usage';
  }
  function closeUsage() {
    if (page === 'usage') page = null;
  }

  /** What the pane header says about the focused tab: where it is, its state and for how long. */
  let now = $state(Date.now());
  const shown = $derived(tabs.find((t) => t.key === activeKey) ?? null);
  /** Copies a tab's session id, to hand its conversation to another agent (#374). */
  let copiedId = $state<TabKey | null>(null);
  async function copySessionId(key: TabKey) {
    const id = tabToSession.get(key)?.replace(/^\w+:/, '');
    if (!id) return;
    if (!(await navigator.clipboard.writeText(id).then(() => true, () => false))) return void (appState.error = 'Could not copy to the clipboard');
    copiedId = key;
    setTimeout(() => copiedId === key && (copiedId = null), 1500);
  }
  const shownSession = $derived(shown ? (tabToSession.get(shown.key) ?? null) : null);
  const shownWhere = $derived.by(() => {
    if (!shown) return [];
    const branch = allSessions.find((s) => sessionKey(s) === shownSession)?.gitBranch;
    return [appState.index.projects.find((p) => p.key === shown.projectKey)?.name, branch].filter((x): x is string => !!x);
  });
  $effect(() => setThemeProject(activeProject()?.path ?? ''));
  // Context changes when a transcript is written.
  const hasAgentTab = $derived(tabs.some((t) => t.provider));
  $effect(() => {
    void appState.index;
    void appState.activity;
    if (hasAgentTab) untrack(loadContextSoon);
  });
  // What each tab's agent has changed, read when it stops working rather than on a timer (#162).
  let changes = $state<Record<TabKey, GitChanges | null>>({});
  const lastMark = new Map<TabKey, string>();
  // Per tab, so a slow reply cannot overwrite a newer one.
  const changeSeq = new Map<TabKey, number>();
  $effect(() => {
    const open = new Set<string>(tabs.map((t) => t.key));
    for (const k of lastMark.keys()) if (!open.has(k)) (lastMark.delete(k), changeSeq.delete(k));
    untrack(() => {
      if (Object.keys(changes).some((k) => !open.has(k))) changes = Object.fromEntries(Object.entries(changes).filter(([k]) => open.has(k)));
    });
    for (const t of tabs) {
      const mark = tabMark(t);
      const was = lastMark.get(t.key);
      lastMark.set(t.key, mark);
      if (!t.cwd || mark === 'working' || mark === was) continue;
      const seq = (changeSeq.get(t.key) ?? 0) + 1;
      changeSeq.set(t.key, seq);
      void gitChanges(t.cwd).then((c) => void (changeSeq.get(t.key) === seq && (changes = { ...changes, [t.key]: c })), () => {});
    }
  });
  const sessionMtimes = $derived(new Map(appState.index.projects.flatMap((p) => p.sessions.map((x) => [sessionKey(x), appState.activity[sessionKey(x)] ?? x.mtimeMs] as const))));
  const worktrees = $derived.by(() => {
    const branch = new Map(allSessions.flatMap((s) => (s.worktree ? [[sessionKey(s), s.worktree] as const] : [])));
    return new Map([...tabToSession].flatMap(([tab, s]) => (branch.has(s) ? [[tab, branch.get(s)!] as const] : [])));
  });
  /** How full each agent tab's context window is, 0..1. */
  const contextFill = $derived(
    new Map(tabs.flatMap((t) => {
      const c = planState.context[tabToSession.get(t.key) ?? ''];
      return c ? [[t.key, c.used / c.window] as const] : [];
    })),
  );
  const shownState = $derived.by(() => {
    const state = shown ? stateWord(tabMark(shown), shown.agents) : '';
    return state && `${state} ${relativeTime(shown!.since, now)}`;
  });

  function startRename(key: TabKey) {
    activate(key);
    page = null;
    renamingTab = key;
  }
  /** Rename with Haiku or Luna; the tabs showing those sessions take the names too. */
  function nameSessionsAndTabs(sessions: SessionMeta[]) {
    void nameSessions(sessions, (id, name) => {
      for (const [tab, s] of tabToSession) if (s === id) renameTab(tab, name);
    });
  }
  const namingTabs = $derived(new Set(tabs.filter((t) => naming.has(tabToSession.get(t.key) ?? '')).map((t) => t.key)));
  function nameTabs(keys: TabKey[]) {
    const all = appState.index.projects.flatMap((p) => p.sessions);
    const sessions = keys.flatMap((k) => all.filter((s) => sessionKey(s) === tabToSession.get(k)));
    if (sessions.length) nameSessionsAndTabs(sessions);
    else appState.error = 'No open tab has a session to name yet';
  }
  function finishRename(name?: string) {
    if (renamingTab && name !== undefined) renameTab(renamingTab, name);
    renamingTab = null;
    // After the Enter's keypress, or the terminal gets it and the agent reads an empty answer.
    setTimeout(focusActiveTerminal);
  }

  /** `opencode auth login` in a tab of its own; OpenCode asks for the provider there. */
  async function connectProvider() {
    page = null;
    counter += 1;
    const key: TabKey = `plain:${counter}`;
    await guard(async () => openTab(key, 'Connect a provider', { cwd: null, initialCommand: `${await agentCommand('opencode', null)} auth login` }));
  }

  /** Get a token (#252): `claude setup-token` in a tab of its own. The token it prints goes
   *  back to Settings, filled in, to check against the tab and save. */
  async function signIn(a: Account) {
    page = null;
    counter += 1;
    const key: TabKey = `plain:${counter}`;
    await guard(async () => openTab(key, `Sign in: ${a.label}`, { cwd: null, initialCommand: await signInCommand() }));
    const until = Date.now() + 15 * 60_000;
    let seen = '';
    const timer = setInterval(() => {
      const token = /sk-ant-oat01-[\w-]+/.exec(screenText(key))?.[0] ?? '';
      // The same token twice running, so a line still being drawn is not taken.
      if (token && token === seen) {
        clearInterval(timer);
        accountState.draft = { ...a, secret: token };
        page = 'settings';
      } else if (!getTab(key) || Date.now() > until) clearInterval(timer);
      seen = token;
    }, 1000);
  }

  /** A menu dropped from a header button. */
  function menuAt(e: MouseEvent, items: MenuItem[]) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    contextMenu = { x: r.right, y: r.bottom + 4, items, dropdown: true };
  }

  /** In the focused tab's project when it has one, else the scratch directory. */
  function newMenu(e: MouseEvent) {
    const p = activeProject();
    // Only a real project is named; the scratch and chats folders are not places people pick.
    const where = p && !p.kind ? ` in ${p.name}` : '';
    const agent = (provider: AgentProvider): MenuItem => ({
      label: `${providerName(provider)}${where}`,
      icon: provider,
      run: () => (p ? void newAgentIn(p, provider) : askAgent(provider)),
    });
    menuAt(e, [
      { label: `Shell${where}`, icon: 'terminal', run: () => void (p ? newShellIn(p) : newTab()) },
      ...enabledAgents(appState.settings).map(agent),
    ]);
  }

  function moreMenu(e: MouseEvent) {
    menuAt(e, [
      { label: 'Usage and spend', icon: 'usage', hint: chordFor('openUsage'), run: openUsage },
      { label: 'Settings', icon: 'settings', hint: chordFor('openSettings'), run: () => (page = 'settings') },
      { label: 'Keyboard shortcuts', icon: 'keyboard', hint: chordFor('showShortcuts'), run: () => (page = 'shortcuts') },
      { label: 'Command palette', icon: 'search', sep: true, hint: chordFor('palette'), run: () => (paletteOpen = true) },
      { label: 'Change theme…', hint: chordFor('pickTheme'), run: () => (themePicker = true) },
      { label: 'Check for updates', run: () => void sidebar?.checkForUpdates() },
      ...(currentZoom() !== 1 ? [{ label: `Reset zoom (${zoomLabel(currentZoom())})`, hint: chordFor('zoomReset'), run: () => void adjustZoom(0) }] : []),
    ]);
  }

  // --- command palette
  let paletteOpen = $state(false);
  /** Right-click in the Open view (#253): a project per row, the most recently used first,
   *  with the agents and a shell as buttons; or any folder, picked first. */
  let launcher = $state(false);
  function launchActions(project: () => Project | null | Promise<Project | null>): CommandAction[] {
    const go = (open: (p: Project) => unknown) => async () => {
      const p = await project();
      if (p) void open(p);
    };
    return [
      ...enabledAgents(appState.settings).map((a): CommandAction => ({ label: providerName(a), icon: a, colour: `var(--${a})`, run: go((p) => newAgentIn(p, a)) })),
      { label: 'Shell', icon: 'terminal', colour: 'var(--accent)', run: go(newShellIn) },
    ];
  }
  function launcherCommands(): Command[] {
    const pick = async () => {
      const path = await pickFolder().catch((e) => void (error = String(e)));
      return path ? folderProject(path) : null;
    };
    const row = (id: string, label: string, detail: string, actions: CommandAction[]): Command => ({ id, label, detail, icon: 'folder', actions, run: actions[0].run });
    return [
      row('folder', 'Open a folder…', 'Pick any folder, then start there', launchActions(pick)),
      row('scratch', 'Scratch', 'The scratch directory, for questions and chats', launchActions(async () => folderProject(await scratchDir()))),
      ...appState.index.projects
        .filter((p) => p.path && p.exists && !p.kind)
        .sort((a, b) => b.lastActiveMs - a.lastActiveMs)
        .map((p) => row(`p:${p.key}`, p.name, p.path ?? '', launchActions(() => p))),
    ];
  }
  /** The theme picker: the palette over the themes, each applied as it is selected. */
  let themePicker = $state(false);
  function themeCommands(): Command[] {
    const themes = [...themeState.themes].sort((a, b) => Number(isLight(a)) - Number(isLight(b)));
    return themes.map((t) => ({
      id: t.name,
      label: t.name,
      group: isLight(t) ? 'Light' : 'Dark',
      icon: 'sparkle',
      colours: [t.background, cssVariables(t)['--accent'], t.foreground],
      run: () => {
        const s = appState.settings;
        if (s) void saveSettings({ ...s, ui: { ...s.ui, theme: t.name } });
      },
    }));
  }
  const ACTION_ICONS: Partial<Record<Action, IconName>> = {
    newTab: 'plus', closeTab: 'close', renameTab: 'pencil', toggleSplit: 'split', toggleSidebar: 'sidebar', toggleSide: 'sideRight',
    openSettings: 'settings', openUsage: 'usage', showShortcuts: 'keyboard', find: 'search', focusSearch: 'search',
    askAgent: 'agent', openAgentHere: 'agent', openShellHere: 'terminal', toggleDebug: 'pulse', pickTheme: 'sparkle', launcher: 'folder',
  };

  /** Built when the palette opens, from what is open and indexed at that moment. */
  function paletteCommands(): { all: Command[]; initial: Command[] } {
    const projectName = (key: string | null) => appState.index.projects.find((p) => p.key === key)?.name;
    const tabCmds: Command[] = tabs.map((t) => ({
      id: `t:${t.key}`,
      label: t.title,
      detail: ['Open tab', projectName(t.projectKey)].filter(Boolean).join(', '),
      icon: t.provider ? 'agent' : 'terminal',
      run: () => activate(t.key),
    }));
    const on = enabledAgents(appState.settings);
    const extras: Command[] = [
      { id: 'x:folder', label: 'Open a folder…', detail: 'Pick a folder, then an agent', icon: 'folder', run: () => void openFolder() },
      ...on.map((p): Command => ({ id: `x:${p}`, label: `Ask ${providerName(p)}`, detail: 'In the scratch directory', icon: p, run: () => askAgent(p) })),
      ...on.map((p): Command => ({ id: `x:chat-${p}`, label: `Chat with ${providerName(p)}`, detail: AGENTS[p].chatDetail, icon: p, run: () => inScratch(p, true) })),
      ...(enabledAgents(appState.settings).includes('opencode') ? [{ id: 'x:connect', label: 'Connect a provider', detail: "Sign in to a model provider or add its key, for OpenCode's models", icon: 'opencode' as const, run: () => void connectProvider() }] : []),
      { id: 'x:update', label: 'Check for updates', detail: 'Download and install a newer ATC', icon: 'chevron', run: () => void sidebar?.checkForUpdates() },
    ];
    const pages: Command[] = [
      { id: 'g:usage', label: 'Usage and spend', icon: 'usage', chord: chordFor('openUsage'), run: openUsage },
      { id: 'g:settings', label: 'Settings', icon: 'settings', chord: chordFor('openSettings'), run: () => (page = 'settings') },
      { id: 'g:storage', label: 'Free disk space', detail: 'What ATC, Claude Code and Codex keep on disk', icon: 'folder', run: openStorage },
      ...(activeFolder ? [{ id: 'g:files', label: `Instructions and memory of ${activeFolder.name}`, icon: 'pencil' as const, run: () => openFiles(activeFolder!.path, activeFolder!.name) }] : []),
      ...(shown?.cwd ? [{ id: 'g:changes', label: 'Changes', icon: 'pencil' as const, run: () => (side.page = 'changes') }] : []),
      { id: 'g:shortcuts', label: 'Keyboard shortcuts', icon: 'keyboard', chord: chordFor('showShortcuts'), run: () => (page = 'shortcuts') },
    ];
    // The pages are listed above, so their actions are not listed twice.
    const listed: Action[] = ['palette', 'openUsage', 'openSettings', 'showShortcuts'];
    const actions: Command[] = actionList()
      .filter((a) => !listed.includes(a.action))
      .map((a) => ({ id: `a:${a.action}`, label: a.label, icon: ACTION_ICONS[a.action] ?? 'chevron', chord: a.chord, run: () => runAction(a.action) }));
    const live = appState.index.projects.filter((p) => p.path && p.exists && !p.kind);
    const projectCmds: Command[] = live.flatMap((p) => [
      { id: `p:${p.key}`, label: p.name, detail: `Open a shell, ${p.path}`, icon: 'terminal', run: () => void openProject(p) },
      { id: `pa:${p.key}`, label: `New agent in ${p.name}`, detail: p.path ?? '', icon: 'agent', run: () => (picker = { project: p }) },
    ]);
    const sessions = appState.index.projects
      .flatMap((p) => p.sessions.map((s) => ({ p, s })))
      .sort((a, b) => b.s.mtimeMs - a.s.mtimeMs);
    const sessionCmd = ({ p, s }: (typeof sessions)[number]): Command => ({
      id: `s:${sessionKey(s)}`,
      label: s.label,
      detail: `Resume, ${providerName(s.provider)} in ${p.name}, ${relativeTime(s.mtimeMs)}`,
      icon: s.provider,
      run: () => void openSession(p, s),
    });
    return {
      all: [...tabCmds, ...pages, ...extras, ...actions, ...projectCmds, ...sessions.map(sessionCmd)],
      initial: [...tabCmds, ...pages, ...sessions.slice(0, 10).map(sessionCmd), ...extras, ...actions],
    };
  }

  const askAgent = (provider: AgentProvider) => inScratch(provider);

  function openSession(p: Project, s: SessionMeta) {
    const cwd = s.cwd ?? p.path;
    if (!cwd) return;
    // A fresh launch already bound to this conversation is reused too.
    const existing = listTabs().find(t => t.boundSession === sessionKey(s));
    if (existing) { activate(existing.key); return; }
    openAgent(`session:${sessionKey(s)}`, s.label, cwd, p.key, s.provider, { session: s.id });
  }

  $effect(() => { bindSessions(tabToSession, allSessions); });

  /**
   * Every close goes through here, button or chord. A tab at a bare prompt closes at
   * once; one with a live process asks first, naming what would be stopped.
   */
  async function requestClose(key: TabKey) {
    const tab = getTab(key);
    if (!tab) return;
    const running = appState.settings?.ui.confirmClose === false ? null : await busyWith(key);
    if (!running) {
      void closeTab(key);
      return;
    }
    const agent = tab.provider && /claude|codex|opencode|node/i.test(running);
    closing = { key, title: displayTitle(tab), what: agent ? `${providerName(tab.provider!)} session` : running };
  }

  function finishClose(confirmed: boolean) {
    const c = closing;
    closing = null;
    if (c && confirmed) void closeTab(c.key);
    else focusActiveTerminal();
  }

  let sidebar = $state<ReturnType<typeof Sidebar>>();
  async function focusSearch() {
    if (!sidebarOpen()) await toggleSidebar();
    await tick();
    await sidebar?.openSearch();
    (document.getElementById('sidebar-search') as HTMLInputElement | null)?.select();
  }

  /** Windows notification for a background tab, only while ATC itself is not focused. */
  /** In-app notes for background tabs, while ATC has focus and Windows would show nothing. */
  let toasts = $state<{ id: number; key: TabKey; title: string; body: string }[]>([]);
  let toastId = 0;
  function dismissToast(id: number) {
    toasts = toasts.filter((t) => t.id !== id);
  }

  function attentionBody(provider: AgentProvider | null, reason: AttentionReason | 'woke') {
    if (reason === 'woke') return 'The snooze is over.';
    const name = provider ? providerName(provider) : 'Agent';
    return reason === 'finished' ? `${name} finished and is waiting for you.` : reason === 'blocked' ? `${name} is asking for permission or an answer.` : 'Needs your attention.';
  }

  async function notifyAttention(key: TabKey, title: string, provider: AgentProvider | null, reason: AttentionReason | 'woke') {
    const ui = appState.settings?.ui;
    if (reason !== 'woke' && (threads.find((t) => t.key === key)?.shelf || (reason === 'finished' ? ui?.notifyFinished === false : ui?.notifyAsking === false))) return;
    if (document.hasFocus()) {
      if (appState.settings?.ui.toasts === false) return;
      const id = ++toastId;
      toasts = [...toasts.filter((t) => t.key !== key), { id, key, title, body: attentionBody(provider, reason) }].slice(-3);
      setTimeout(() => dismissToast(id), (appState.settings?.ui.toastSeconds || 6) * 1000);
      return;
    }
    if (appState.settings?.ui.notifications === false) return;
    try {
      let granted = await isPermissionGranted();
      if (!granted) granted = await requestPermission();
      if (!granted) return;
      sendNotification({ title, body: attentionBody(provider, reason), id: key });
    } catch (e) {
      console.warn('notification failed', e);
    }
  }

  /** The sidebar project the focused tab belongs to, if it has one. */

  function activeProject(): Project | undefined {
    const key = activeKey ? getTab(activeKey)?.projectKey : null;
    return key ? appState.index.projects.find((p) => p.key === key) : undefined;
  }

  // One implementation of every chord, so a shortcut behaves identically whether focus
  // is in the terminal or the sidebar.
  /** With the tab bar hidden (the default), Ctrl+Tab walks the Open view's order (#204). */
  function visibleOrder(): TabKey[] | undefined {
    if (appState.settings?.ui.showTabBar) return undefined;
    const rows = triageOrder(threads.map((t) => ({ ...t, mark: tabMark(t), group: '' })));
    return (appState.settings?.ui.openGroup === 'project' ? groupByProject(rows, (t) => projectName(t.projectKey)) : rows).map((t) => t.key);
  }

  function runAction(action: Action) {
    switch (action) {
      case 'toggleSidebar':
        void toggleSidebar();
        break;
      case 'toggleSide':
        toggleSide();
        break;
      case 'newTab':
        void newTab();
        break;
      case 'toggleDebug':
        showDebug = !showDebug;
        break;
      case 'closeTab':
        if (activeKey) requestClose(activeKey);
        break;
      case 'nextTab':
        cycleTab(1, visibleOrder());
        break;
      case 'prevTab':
        cycleTab(-1, visibleOrder());
        break;
      case 'toggleDevtools':
        // Debug builds of Wails open devtools on this chord themselves.
        break;
      case 'find': {
        // Re-opening while already open should put the cursor back in the box.
        showFind = false;
        void tick().then(() => (showFind = true));
        break;
      }
      case 'zoomIn':
        void adjustZoom(1);
        break;
      case 'zoomOut':
        void adjustZoom(-1);
        break;
      case 'zoomReset':
        void adjustZoom(0);
        break;
      case 'openAgentHere': {
        const p = activeProject();
        if (p) pickAgent(p);
        else error = 'This tab is not in a project, so there is nowhere to open an agent.';
        break;
      }
      case 'openShellHere': {
        const p = activeProject();
        if (p) void newShellIn(p);
        else error = 'This tab is not in a project, so there is nowhere to open a terminal.';
        break;
      }
      case 'renameTab':
        if (activeKey) startRename(activeKey);
        break;
      case 'openSettings':
        togglePage('settings');
        break;
      case 'openUsage':
        // In front already: back to the terminal, which takes the page out of view.
        if (page === 'usage') focusActiveTerminal();
        else openUsage();
        break;
      case 'showShortcuts':
        togglePage('shortcuts');
        break;
      case 'focusSearch':
        void focusSearch();
        break;
      case 'switchSidebarView':
        if (!sidebarOpen()) void toggleSidebar();
        void setSidebarView(sidebarView() === 'open' ? 'sessions' : 'open');
        break;
      case 'askAgent':
        pickAgent(null);
        break;
      case 'palette':
        paletteOpen = true;
        break;
      case 'pickTheme':
        themePicker = true;
        break;
      case 'launcher':
        launcher = true;
        break;
      case 'toggleSplit':
        void toggleSplit();
        break;
      case 'focusOtherPane':
        focusOtherPane();
        break;
      case 'jumpWaiting': {
        const next = nextWaiting(threads.map((t) => ({ ...t, mark: tabMark(t) })), activeKey);
        if (next) activate(next.key);
        break;
      }
      case 'toggleMosaic':
        toggleMosaic();
        break;
      case 'toggleAgentView':
        if (activeKey) requestSwitch(activeKey);
        break;
    }
  }

  onMount(() => {
    const off = onChange(sync);
    // Chords pressed while the terminal has focus arrive here, already consumed by
    // xterm's interceptor so they never reach the shell.
    const offChord = onChord(runAction);
    const offAttention = onAttention((t, reason) => void notifyAttention(t.key, displayTitle(t), t.provider, reason));
    const offClicked = listen<TabKey>('notification://clicked', (key) => getTab(key) && activate(key));
    // `atc --open <dir>` while ATC runs (#278).
    const offOpen = listen<string>('open://dir', (dir) => void newShellIn(folderProject(dir)));
    mountTerminals(wrapper);
    const onPaneFocus = () => {
      if (page === 'usage') page = null;
    };
    wrapper.addEventListener('focusin', onPaneFocus);
    const clock = setInterval(() => (now = Date.now()), 15_000);
    // Settings decide whether the sidebar is open, and so how wide the pane is.
    // Spawning before that lands starts the PTY at the wrong width.
    void (async () => {
      await initStores();
      const restored = await restoreTabs();
      restoring = false;
      const open = await takeOpen().catch(() => '');
      if (open) await newShellIn(folderProject(open));
      else if (!restored) await newTab();
      sync();
      // The setup screen checks the CLIs itself.
      if (appState.settings?.ui.setupSeen === false && (await firstRun().catch(() => false))) page = 'setup';
      else if (appState.settings?.ui.checkClis !== false) void checkClis();
    })();

    // Covers focus being anywhere outside the terminal -- the sidebar, a button.
    const onKey = (e: KeyboardEvent) => {
      if (picker || paletteOpen || launcher) return;
      const t = activeKey ? getTab(activeKey) : null;
      if (e.key === '/' && !e.ctrlKey && !e.altKey && !e.metaKey && !popup && appState.settings?.ui.slashFocus !== false
        && t?.provider && !t.term && !(e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable], .xterm')) {
        e.preventDefault();
        focusActiveTerminal();
        return;
      }
      const action = matchChord(e);
      if (!action) return;
      // Behind a popup the app is inert; only its own chord, or the other popup's, acts.
      if (popup && action !== 'openSettings' && action !== 'showShortcuts') return;
      e.preventDefault();
      runAction(action);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', refit);
    window.addEventListener('contextmenu', onContextMenu);

    return () => {
      off();
      offChord();
      offAttention();
      void offClicked.then((off) => off());
      void offOpen.then((off) => off());
      wrapper.removeEventListener('focusin', onPaneFocus);
      clearInterval(clock);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('resize', refit);
    };
  });

  // Re-armed when the refresh setting changes. A hidden or minimised window skips its turn
  // and catches up when shown: every ATC window and Claude Code share the account's limit.
  const claudeOn = $derived(!!appState.settings && enabledAgents(appState.settings).includes('claude'));
  // The tab bar's chip shows the limits all the time, not only on the usage page.
  $effect(() => {
    if (claudeOn) untrack(() => void loadClaudeLimits());
  });
  $effect(() => {
    const ms = refreshMs('claude');
    const stale = () => !document.hidden && Date.now() - planState.claudeAt >= ms / 2 && void loadClaudeLimits();
    const poll = setInterval(stale, ms);
    document.addEventListener('visibilitychange', stale);
    return () => {
      clearInterval(poll);
      document.removeEventListener('visibilitychange', stale);
    };
  });

  // Settings > Describe threads (#353).
  $effect(() => {
    if (appState.settings?.ui.describeThreads === false) return;
    // Refreshed first: the host leaves out updates that only change a session's time.
    const timer = setInterval(() => void refresh().then(() => {
      const open = new Set(tabToSession.values());
      return describeThreads(allSessions.filter((s) => open.has(sessionKey(s))));
    }), 5 * 60_000);
    return () => clearInterval(timer);
  });

  // Settings > Keep Windows awake (#412): a tab waiting on you does not count as working.
  const agentsWorking = $derived(appState.settings?.ui.keepAwake !== false && tabs.some((t) => t.activity === 'working' && !t.asking && !t.exited));
  $effect(() => void keepAwake(agentsWorking).catch(() => {}));

  // Settings > Stop at weekly reset (#280): every working agent stops just before Claude's
  // weekly limit resets, so a run meant to use up this week does not eat into the next.
  // ponytail: 3 minutes early, because a hidden WebView runs timers up to a minute late.
  $effect(() => {
    if (!appState.settings?.ui.stopAtWeeklyReset || !claudeOn || !planState.claude) return;
    const weekly = planLimits(planState.claude).find((l) => /^(weekly_all|seven_day)(:|$)/.test(l.key));
    const wait = (weekly?.resetsAt ? Date.parse(weekly.resetsAt) : NaN) - 3 * 60_000 - Date.now();
    if (!(wait > 0)) return;
    const timer = setTimeout(() => {
      for (const t of tabs.filter((t) => t.provider && t.activity === 'working')) {
        if (t.terminal) pressEsc(t.key);
        else interrupt(t.key);
      }
    }, wait);
    return () => clearTimeout(timer);
  });

  // Settings > Start the next window (#310): a greeting to Haiku a minute after the 5-hour
  // limit resets starts the next window. The reset time is kept across readings that lack it,
  // and a reset is warmed once; a later reading arms the next one.
  let warmReset = 0;
  let warmDone = 0;
  let warmAccount: string | undefined;
  $effect(() => {
    const account = appState.settings?.claude.account ?? '';
    if (!appState.settings?.ui.warmAtReset || !claudeOn) return;
    if (warmAccount !== undefined && account !== warmAccount) {
      warmReset = warmDone = 0;
      planState.claude = null;
      void loadClaudeLimits();
    }
    warmAccount = account;
    const reset = planState.claude ? sessionLimit(planLimits(planState.claude))?.resetsAt : null;
    const t = Date.parse(reset ?? '');
    if (t > warmDone + 10 * 60_000 && t > Date.now() - 10 * 60_000) warmReset = t;
    if (warmReset <= warmDone) return;
    const timer = setTimeout(async () => {
      warmDone = warmReset;
      try {
        await warmClaude();
      } catch (e) {
        error = String(e);
      }
      for (let i = 0; i < 20 && planState.claudeLoading; i++) await new Promise((r) => setTimeout(r, 500));
      await loadClaudeLimits();
    }, Math.max(0, warmReset + 60_000 - Date.now()));
    return () => clearTimeout(timer);
  });

  // The terminal shares the wrapper's geometry, so it re-measures whenever the panel
  // changes; otherwise ConPTY keeps the old column count. Waiting any longer than
  // refit's own debounce leaves the terminal clipped at its old width, then jumping.
  $effect(() => {
    void width;
    void viewerWidth;
    void side.open;
    refit();
  });

  // Toggling the sidebar: the column snaps and the terminal takes its final size in the
  // same frame, then slides with the drawer. Resizing after the slide made it jump.
  let main: HTMLElement;
  $effect(() => {
    const isOpen = open;
    // Untracked: startup ending is not a toggle.
    if (untrack(() => restoring)) return refit();
    refitNow();
    const ms = enterMs();
    const w = untrack(() => (right ? -width : width));
    if (ms) main.animate([{ transform: `translateX(${isOpen ? -w : w}px)` }, { transform: 'none' }], { duration: ms, easing: DRAWER_EASE });
  });
</script>

<!-- Shared by the pane header and, when the setting shows it, the tab bar. -->
{#snippet barStart()}
  <button class="bar-btn sidebar-toggle" class:on={open} onclick={() => toggleSidebar()} title="Toggle sidebar (Ctrl+Shift+B)" aria-label="Toggle sidebar">
    <Icon name="sidebar" />
  </button>
{/snippet}

{#snippet barNew()}
  <div class="new-split">
    <button class="bar-btn" onclick={() => newTab()} title="New shell (Ctrl+Shift+T)" aria-label="New shell"><Icon name="plus" /></button>
    <button class="bar-btn caret" onclick={newMenu} title="New shell or agent" aria-label="New shell or agent">
      <Icon name="chevronDown" size={12} />
    </button>
  </div>
{/snippet}

{#snippet barEnd(actions?: Snippet)}
  {#if currentZoom() !== 1}
    <button class="bar-btn zoom" onclick={() => adjustZoom(0)} title="Reset zoom (Ctrl+0)">{zoomLabel(currentZoom())}</button>
  {/if}
  <UsageChip active={page === 'usage'} provider={shown?.provider} onOpen={openUsage} onClose={closeUsage} />
  {#if shown?.provider && page !== 'usage'}
    {@const label = shown.terminal ? 'Open as chat' : 'Open in terminal'}
    <button class="bar-btn" onclick={() => requestSwitch(shown.key)} title="{label} ({chord('toggleAgentView') ?? 'no shortcut'})" aria-label={label}><Icon name={shown.terminal ? 'chat' : 'terminal'} size={14} /></button>
  {/if}
  {@render actions?.()}
  <button class="bar-btn" class:on={side.open} onclick={toggleSide} title="Overview of this tab ({chord('toggleSide') ?? 'no shortcut'})" aria-label="Toggle the overview" aria-pressed={side.open}><Icon name="sideRight" /></button>
  <button class="bar-btn more" onclick={moreMenu} title="Usage, settings and shortcuts" aria-label="More"><Icon name="more" /></button>
{/snippet}

<div class="app" style="--panel: {open ? width : 0}px; --viewer: {side.open ? `min(${viewerWidth}px, calc(100vw - ${(open ? width : 0) + 300}px))` : '0px'}">

  <aside class="panel" inert={popup}>
    {#if open}
      <div
        class="drawer"
        style="width: {width}px"
        transition:fly={{ x: right ? width : -width, opacity: 1, duration: restoring ? 0 : enterMs(), easing: cubicOut }}
      >
      <div
        class="resize"
        class:dragging={dragWidth !== null}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        title="Drag to resize, double-click to reset"
        onpointerdown={startResize}
        ondblclick={() => saveSidebarWidth(SIDEBAR_DEFAULT)}
      ></div>
      <Sidebar
        bind:this={sidebar}
        {activeKey}
        {activeSessionId}
        {contextFill}
        {worktrees}
        {changes}
        {openProjectKeys}
        {sessionMarks}
        onOpenProject={openProject}
        onOpenSession={openSession}
        onNewShell={newShellIn}
        onNewAgent={newAgentIn}
        onNewChat={(provider) => inScratch(provider, true)}
        onLaunch={() => (launcher = true)}
        onOpenFolder={openFolder}
        onAsk={askAgent}
        onPickAgent={() => pickAgent(null)}
        onSetup={() => (page = 'setup')}
        tabs={threads}
        onNewTab={newTab}
        onCloseTab={requestClose}
        onRenameTab={startRename}
        sessions={tabToSession}
        onCopySession={copySessionId}
        onExport={exportChat}
        onFork={forkChat}
        onNameSessions={nameSessionsAndTabs}
        onProjectFiles={openFiles}
        onFreshFrom={freshFrom}
        onNameTabs={nameTabs}
        {namingTabs}
        onDispatch={dispatch}
      />
      </div>
    {/if}
  </aside>

  <section class="main" bind:this={main} inert={popup}>
    <!-- In place of a tab bar: the sidebar's Open view switches tabs, this names the one shown. -->
    {#if appState.settings?.ui.showTabBar}
      <TabBar
        {tabs}
        activeKey={page === 'usage' ? null : activeKey}
        onClose={requestClose}
        sessions={tabToSession}
        onCopySession={copySessionId}
        bind:renaming={renamingTab}
        usage={page === 'usage' ? 'active' : 'hidden'}
        onUsage={openUsage}
        onCloseUsage={closeUsage}
        start={barStart}
        afterTabs={barNew}
        end={barEnd}
      />
    {:else}
    <header class="bar">
      {@render barStart()}
      {#if page === 'usage'}
        <span class="shown"><Icon name="usage" size={14} /><b>Usage and spend</b></span>
        <button class="bar-btn" onclick={closeUsage} title="Close usage" aria-label="Close usage"><Icon name="close" size={12} /></button>
      {:else if shown}
        {@const mark = tabMark(shown)}
        <span class="shown" title="{shown.title} (double-click or Ctrl+Shift+R to rename)">
          <StatusDot {mark} title={markTitle(mark, providerName(shown.provider ?? 'claude'))} />
          {#if shown.provider}<ProviderIcon provider={shown.provider} />{:else}<Icon name="terminal" size={12} />{/if}
          {#each shownWhere as part}<span class="where">{part}</span><span class="sep">/</span>{/each}
          {#if renamingTab === shown.key}
            <InlineRename value={shown.title} onDone={finishRename} onCancel={() => finishRename()} />
          {:else}
            <!-- svelte-ignore a11y_no_static_element_interactions (Ctrl+Shift+R is the keyboard way) -->
            <b class:exited={shown.exited} ondblclick={() => startRename(shown.key)}>{shown.title}</b>
          {/if}
          {#if shownSession}<button class="bar-btn" onclick={() => copySessionId(shown.key)} title={copiedId === shown.key ? 'Copied' : 'Copy session id'} aria-label="Copy session id"><Icon name={copiedId === shown.key ? 'check' : 'copy'} size={12} /></button>{/if}
          {#if shownState}<span class="facts" class:waiting={shownState.startsWith('waiting')}>{shownState}</span>{/if}
          {#if shown.provider === 'claude' && accountState.list.length}<span class="facts" title="The Claude account this tab runs as">{accountLabel(shown.account)}</span>{/if}
        </span>
        <div class="grow"></div>
        <HeaderStats tabKey={shown.key} sessionKey={shownSession} working={mark === 'working'} changes={changes[shown.key]} />
      {:else}
        <span class="shown facts">Nothing open</span>
        <div class="grow"></div>
      {/if}
      {#snippet actions()}
        {@render barNew()}
        {#if shown}<button class="bar-btn" onclick={() => requestClose(shown.key)} title="Close {shown.title} (Ctrl+Shift+W)" aria-label="Close {shown.title}"><Icon name="close" size={12} /></button>{/if}
      {/snippet}
      {@render barEnd(actions)}
    </header>
    {/if}
    {#each tabs as t (t.key)}
      {@const tab = t.provider ? getTab(t.key) : undefined}
      {#if tab && !tab.term && t.provider}
        <div use:portal={tab.container}>
          <AgentView tabKey={t.key} provider={t.provider} cwd={t.cwd} queued={t.queued} ctx={planState.context[tabToSession.get(t.key) ?? '']} lastMs={sessionMtimes.get(tabToSession.get(t.key) ?? '')} onTerminal={() => requestSwitch(t.key)} onNewSession={(m) => newSessionOn(t.key, m)} onFork={(p) => forkChat(t.key, p)} onWorktree={(dir, text, images) => moveTo(t.key, dir, text, images)} />
        </div>
      {/if}
    {/each}
    <div class="panes" bind:this={wrapper}>
      {#if split}
        <div
          class="split-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize panes"
          title="Drag to resize, double-click to make them equal"
          style="left: {splitRatio * 100}%"
          onpointerdown={dragSplit}
          ondblclick={() => setSplitRatio(0.5)}
        ></div>
      {/if}
    </div>
    {#if page === 'usage'}
      <UsagePanel onClose={closeUsage} sessionKey={activeSessionId} />
    {/if}
    {#if page === 'files' && filesOf}
      <ProjectFiles {...filesOf} onClose={() => (page = null)} />
    {/if}
    <SidePages tab={shown} changes={shown ? changes[shown.key] : null} />
    {#if showFind}
      <FindBar onClose={() => (showFind = false)} />
    {/if}
    {#if showDebug}
      <DebugOverlay {activeKey} />
    {/if}
    {#if contextMenu}
      <ContextMenu x={contextMenu.x} y={contextMenu.y} items={contextMenu.items} dropdown={contextMenu.dropdown} onClose={() => (contextMenu = null)} />
    {/if}
    {#if paletteOpen}
      {@const cmds = untrack(paletteCommands)}
      <CommandPalette commands={cmds.all} initial={cmds.initial} onClose={() => (paletteOpen = false)} />
    {/if}
    {#if launcher}
      {@const all = launcherCommands()}
      <CommandPalette commands={all} initial={all} label="New tab" placeholder="Find a project. Left and Right pick an agent or a shell" onClose={() => (launcher = false)} />
    {/if}
    {#if themePicker}
      {@const themes = themeCommands()}
      {@const saved = appState.settings?.ui.theme ?? ''}
      <CommandPalette
        commands={themes}
        initial={themes}
        start={Math.max(0, themes.findIndex((t) => t.id.toLowerCase() === saved.toLowerCase()))}
        label="Change theme"
        placeholder="Find a theme. Arrows preview, Enter keeps, Esc puts the old one back"
        onHighlight={(c) => previewTheme(c.id)}
        onCancel={() => previewTheme(saved)}
        onClose={() => (themePicker = false)}
      />
    {/if}
    {#if picker}
      <ProviderPicker
        title={picker.project ? `New agent in ${picker.project.name}` : 'Ask an agent'}
        detail={picker.project?.path ?? null}
        onPick={finishPicker}
        onCancel={() => finishPicker()}
      />
    {/if}
    {#if switching}
      {@const sw = switching}
      <ConfirmDialog danger={false} confirmLabel={sw.toTerminal ? 'Open in terminal' : 'Open as chat'} onConfirm={() => finishSwitch(true)} onCancel={() => finishSwitch(false)}>
        <p class="switch-text">
          {#if sw.toTerminal}
            Move <strong>{sw.title}</strong> to the terminal? The chat closes and the session resumes in {sw.name}'s own screen.
          {:else}
            Move <strong>{sw.title}</strong> to the chat? The terminal closes and the session reopens as a chat.
          {/if}
        </p>
        {#if sw.working}<p class="switch-text">{sw.name} is working: the turn in progress will stop.</p>{/if}
        {#if sw.fresh}<p class="switch-text">This tab has no session yet, so a new one starts.</p>{/if}
        <label class="dont-warn"><input type="checkbox" bind:checked={dontWarn} /> Don't show this again</label>
      </ConfirmDialog>
    {/if}
    {#if closing}
      <ConfirmDialog
        confirmLabel="Close tab"
        onConfirm={() => finishClose(true)}
        onCancel={() => finishClose(false)}
      >
        Close <strong>{closing.title}</strong>? The {closing.what} running in it will be stopped.
      </ConfirmDialog>
    {/if}
    <div class="corner {appState.settings?.ui.toastCorner ?? 'bottom-right'}" aria-live="polite">
      {#each toasts as t (t.id)}
        <div class="toast">
          <button class="toast-body" onclick={() => { activate(t.key); dismissToast(t.id); }} title="Go to this tab">
            <strong>{t.title}</strong>
            <span>{t.body}</span>
          </button>
          <button class="dismiss" onclick={() => dismissToast(t.id)} aria-label="Dismiss"><Icon name="close" size={14} /></button>
        </div>
      {/each}
      {#if error}
        <div class="error">
          {error}
          <button class="dismiss" onclick={() => (error = null)} aria-label="Dismiss"><Icon name="close" size={14} /></button>
        </div>
      {/if}
    </div>
  </section>

  {#if side.open}
    <aside class="viewer" aria-label="Overview" inert={popup}>
      <div class="resize" class:dragging={viewerDrag !== null} role="separator" aria-orientation="vertical" aria-label="Resize the overview" title="Drag to resize" onpointerdown={startViewerResize}></div>
      <RightSidebar tab={shown} session={shownSession} changes={shown ? changes[shown.key] : null} onUsage={openUsage} onStorage={openStorage} onFiles={activeFolder ? () => openFiles(activeFolder!.path, activeFolder!.name) : undefined} />
    </aside>
  {/if}

  <!-- Popups, outside everything they make inert. -->
  {#if page === 'settings'}
    <SettingsPanel onClose={() => (page = null)} onSetup={() => (page = 'setup')} onSignIn={signIn} onConnect={connectProvider} project={activeProject()?.path ?? ''} section={settingsAt} openIds={tabs.flatMap((t) => tabToSession.get(t.key)?.split(':')[1] ?? [])} />
  {:else if page === 'setup'}
    <SetupPanel onClose={() => (page = null)} onSettings={() => (page = 'settings')} />
  {:else if page === 'shortcuts'}
    <ShortcutsPanel onClose={() => (page = null)} />
  {/if}
</div>
<Tooltip />

<style>
  .app {
    display: grid;
    height: 100%;
    grid-template-columns: var(--panel) minmax(0, 1fr) var(--viewer);
  }
  /* The drawer is not clipped to its column: sliding out, it overlays the terminal that
     has already taken the column back, and leaves by the window's edge. */
  .panel {
    position: relative;
  }
  :global([data-sidebar-right]) .app {
    grid-template-columns: minmax(0, 1fr) var(--viewer) var(--panel);
  }
  :global([data-sidebar-right]) .panel {
    order: 1;
  }
  :global([data-sidebar-right]) .drawer {
    right: 0;
    left: auto;
  }
  .viewer {
    position: relative;
    display: flex;
    min-width: 0;
    min-height: 0;
    flex-direction: column;
    border-left: 1px solid var(--border);
    background: var(--bg);
  }
  .viewer .resize,
  :global([data-sidebar-right]) .resize {
    right: auto;
    left: -4px;
  }
  .bar {
    container: bar / inline-size;
    display: flex;
    flex: none;
    align-items: center;
    gap: 2px;
    height: 34px;
    padding: 0 6px;
    border-bottom: 1px solid var(--border);
    background: var(--glass-chrome);
  }
  .grow {
    flex: 1;
  }
  @container bar (max-width: 720px) {
    .where,
    .sep,
    .shown .bar-btn {
      display: none;
    }
  }
  .shown {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: 8px;
    padding: 0 6px;
    overflow: hidden;
    color: var(--fg-bright);
    font-size: calc(12px * var(--ui-scale, 1));
    white-space: nowrap;
  }
  .shown b {
    overflow: hidden;
    font-weight: 600;
    text-overflow: ellipsis;
  }
  .shown b.exited {
    opacity: 0.6;
    text-decoration: line-through;
  }
  .where,
  .sep {
    flex: none;
    color: var(--fg-dim);
    font-weight: 400;
  }
  .sep {
    margin: 0 -2px;
    color: var(--fg-faint);
  }
  .facts {
    min-width: 0;
    overflow: hidden;
    color: var(--fg-faint);
    text-overflow: ellipsis;
  }
  .switch-text {
    margin: 0 0 8px;
  }
  .dont-warn {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
    color: var(--fg-dim);
    font-size: calc(12px * var(--ui-scale, 1));
    cursor: pointer;
  }
  .facts.waiting {
    color: var(--accent);
  }
  .bar-btn {
    display: grid;
    width: 28px;
    height: 26px;
    flex: none;
    align-self: center;
    place-items: center;
    border: none;
    border-radius: calc(6px * var(--radius-scale, 1));
    background: transparent;
    color: var(--fg-dim);
    cursor: pointer;
  }
  .bar-btn:hover {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  .bar-btn:active {
    transform: scale(0.92);
  }
  .bar-btn.on {
    color: var(--accent);
  }
  .bar-btn.zoom {
    width: auto;
    padding: 0 6px;
    color: var(--accent);
    font-size: calc(11px * var(--ui-scale, 1));
  }
  /* New shell, and beside it the choice of what to start. One rounded piece: hovering
     either half lights the whole of it, the half under the pointer a shade more. */
  .new-split {
    display: flex;
    align-self: center;
    margin-left: 4px;
    overflow: hidden;
    border-radius: calc(6px * var(--radius-scale, 1));
    transition: background-color var(--fast);
  }
  .new-split:hover {
    background: var(--bg-hover);
  }
  :global([data-hide-sidebar-toggle]) .sidebar-toggle,
  :global([data-hide-new-split]) .new-split,
  :global([data-hide-more-menu]) .more {
    display: none;
  }
  .new-split .bar-btn {
    border-radius: 0;
  }
  .new-split .bar-btn:hover {
    background: color-mix(in srgb, var(--fg) 8%, transparent);
  }
  .new-split .bar-btn:active {
    transform: none;
  }
  .new-split .caret {
    width: 22px;
  }
  .new-split:hover .caret {
    box-shadow: inset 1px 0 0 var(--border);
  }
  .drawer {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    z-index: 1;
  }
  /* Centred on the sidebar's border. The line and grip wait a beat on hover, so passing
     the mouse across does not flash them. */
  .resize {
    position: absolute;
    top: 0;
    right: -4px;
    bottom: 0;
    z-index: 5;
    width: 8px;
    cursor: col-resize;
  }
  .split-handle {
    position: absolute;
    top: 0;
    bottom: 0;
    z-index: 3;
    width: 8px;
    margin-left: -4px;
    cursor: col-resize;
  }
  .resize::before,
  .resize::after,
  .split-handle::before,
  .split-handle::after {
    position: absolute;
    left: 3px;
    width: 2px;
    background: var(--accent);
    content: '';
    opacity: 0;
    transition: opacity var(--fast);
  }
  .resize::before,
  .split-handle::before {
    top: 0;
    bottom: 0;
  }
  .resize::after,
  .split-handle::after {
    top: 50%;
    left: 1px;
    width: 6px;
    height: 32px;
    margin-top: -16px;
    border-radius: calc(3px * var(--radius-scale, 1));
  }
  .resize:hover::before,
  .resize:hover::after,
  .split-handle:hover::before,
  .split-handle:hover::after {
    opacity: 1;
    transition-delay: 150ms;
  }
  .resize.dragging::before,
  .resize.dragging::after {
    opacity: 1;
  }
  .main {
    position: relative;
    display: flex;
    min-width: 0;
    flex-direction: column;
  }
  /* Every terminal pane is absolutely positioned inside this one box, so they all
     share its geometry and can be measured once. */
  .panes {
    position: relative;
    overflow: hidden;
    background: var(--bg);
    flex: 1;
    min-height: 0;
    padding: 6px 0 0 8px;
  }
  /* The mosaic's tile names. Tiles are scaled down, so the label is scaled up to match.
     The label carries the state colour, since xterm's canvas paints over any border. */
  .panes :global([data-tile])::after {
    position: absolute;
    top: 0;
    left: 0;
    z-index: 10;
    padding: calc(4px * var(--tile-scale)) calc(8px * var(--tile-scale));
    background: var(--bg-chrome);
    color: var(--fg-bright);
    content: attr(data-tile);
    font-size: calc(12px * var(--tile-scale));
  }
  .panes :global([data-mark='attention'])::after {
    background: var(--accent);
    color: var(--bg);
  }
  .panes :global([data-mark='blocked'])::after {
    background: var(--info);
    color: var(--bg);
  }
  .panes :global([data-mark='working'])::after {
    background: var(--warn);
    color: var(--bg);
  }
  .panes :global([data-mark='idle'])::after {
    background: var(--ok);
    color: var(--bg);
  }
  .panes :global([data-mark='interrupted'])::after {
    background: var(--danger);
    color: var(--bg);
  }
  /* Toasts and the error stack here, newest at the bottom, so they never overlap. */
  .corner {
    position: absolute;
    right: 12px;
    bottom: 12px;
    z-index: 25;
    display: flex;
    max-width: min(60%, 420px);
    flex-direction: column;
    align-items: flex-end;
    gap: 8px;
    pointer-events: none;
  }
  .corner.top-right,
  .corner.top-left {
    top: 12px;
    bottom: auto;
  }
  .corner.bottom-left,
  .corner.top-left {
    right: auto;
    left: 12px;
    align-items: flex-start;
  }
  .toast,
  .error {
    display: flex;
    align-items: center;
    gap: 6px;
    border-radius: calc(8px * var(--radius-scale, 1));
    box-shadow: var(--shadow-pop);
    font-size: calc(12px * var(--ui-scale, 1));
    pointer-events: auto;
    animation: atc-rise var(--enter) var(--ease-out);
  }
  .toast {
    padding: 4px 6px 4px 4px;
    border: 1px solid var(--border);
    border-left: 3px solid var(--accent);
    background: var(--bg-chrome);
  }
  .toast-body {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: 2px;
    padding: 4px 8px;
    border: none;
    border-radius: calc(5px * var(--radius-scale, 1));
    background: transparent;
    color: var(--fg-dim);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .toast-body:hover {
    background: var(--bg-hover);
  }
  .toast-body strong {
    overflow: hidden;
    color: var(--fg-bright);
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .error {
    padding: 8px 8px 8px 12px;
    border: 1px solid var(--danger-strong);
    background: color-mix(in srgb, var(--danger) 12%, var(--bg-chrome));
    color: var(--danger);
  }
  .dismiss {
    padding: 2px;
    border: none;
    border-radius: calc(4px * var(--radius-scale, 1));
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  .toast .dismiss {
    color: var(--fg-faint);
  }
  .dismiss:hover {
    background: var(--bg-hover);
  }
</style>
