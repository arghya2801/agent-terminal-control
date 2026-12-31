<script lang="ts">
  import SessionList from './SessionList.svelte';
  import OpenList from './OpenList.svelte';
  import TaskBox from './TaskBox.svelte';
  import Notices from './Notices.svelte';
  import ContextMenu, { type MenuItem } from './ContextMenu.svelte';
  import Icon from '../lib/Icon.svelte';
  import { tick } from 'svelte';
  import ConfirmDialog from '../lib/ConfirmDialog.svelte';
  import { checkRelease } from '../lib/updateCheck';
  import { agents } from '../agent/agent.svelte';
  import { installUpdate, openUrl, type GitChanges, type Release } from '../lib/ipc';
  import { AGENTS, enabledAgents, providerName } from '../lib/agents';
  import { pageZoom } from '../lib/desktop';
  import { activate, focusActiveTerminal, markDone, splitWith } from '../terminal/manager';
  import { isWaiting } from '../lib/triage';
  import { snoozeTimes } from '../lib/snooze';
  import { enterList, listKeys, rows } from '../lib/roving';
  import {
    anyProjectExpanded,
    appState,
    chord,
    refresh,
    renameModelName,
    setArchived,
    setSidebarView,
    snooze,
    sidebarView,
    toggleAllProjects,
  } from '../lib/stores.svelte';
  import type { AgentProvider, Project, SessionMeta, TabKey, TabSummary } from '../types';
  import { tabMark, type SessionMark } from '../lib/format';

  let {
    activeKey,
    activeSessionId,
    contextFill,
    worktrees,
    changes,
    tabs,
    openProjectKeys,
    sessionMarks,
    onOpenProject,
    onOpenSession,
    onNewShell,
    onNewAgent,
    onNewChat,
    onLaunch,
    onOpenFolder,
    onAsk,
    onPickAgent,
    onNewTab,
    onCloseTab,
    onRenameTab,
    sessions,
    onCopySession,
    onExport,
    onFork,
    onNameSessions,
    onProjectFiles,
    onFreshFrom,
    onNameTabs,
    namingTabs,
    onDispatch,
    onSetup,
  }: {
    /** The session each tab shows, by `provider:id`. */
    sessions: Map<TabKey, string>;
    onCopySession: (key: TabKey) => void;
    /** Saves an open chat to a file. */
    onExport: (key: TabKey, as: 'md' | 'json') => void;
    onFork: (key: TabKey) => void;
    onSetup: () => void;
    activeKey: TabKey | null;
    activeSessionId: string | null;
    /** How full each agent tab's context window is, 0..1. */
    contextFill: Map<TabKey, number>;
    worktrees: Map<TabKey, string>;
    /** What each tab's agent has changed in its working tree; null outside git. */
    changes: Record<TabKey, GitChanges | null>;
    tabs: TabSummary[];
    openProjectKeys: Set<string>;
    /** Sessions with a live tab, by id. */
    sessionMarks: Map<string, SessionMark>;
    onOpenProject: (p: Project) => void;
    onOpenSession: (p: Project, s: SessionMeta) => void;
    onNewShell: (p: Project) => void;
    onNewAgent: (p: Project, provider: AgentProvider, chat?: boolean, account?: string) => void;
    /** A chat in the scratch directory that cannot change anything. */
    onNewChat: (provider: AgentProvider) => void;
    /** An agent or a shell in any project, searchable (#253). */
    onLaunch: () => void;
    onOpenFolder: () => void;
    /** Starts an agent in the scratch directory. */
    onAsk: (provider: AgentProvider) => void;
    /** Picks an agent to ask in the scratch directory, as Ctrl+Shift+A does. */
    onPickAgent: () => void;
    onNewTab: () => void;
    onCloseTab: (key: TabKey) => void;
    onRenameTab: (key: TabKey) => void;
    /** Rename with Haiku or Luna. */
    onNameSessions: (sessions: SessionMeta[]) => void;
    /** Edit a project's instructions and memory. */
    onProjectFiles: (path: string, name: string) => void;
    onFreshFrom: (p: Project, s: SessionMeta) => void;
    onNameTabs: (keys: TabKey[]) => void;
    /** Tabs whose session the rename model is naming now. */
    namingTabs: Set<TabKey>;
    /** Starts an agent on a task in the background. */
    onDispatch: (p: Project, provider: AgentProvider, task: string) => void;
  } = $props();

  let refreshing = $state(false);
  let openRows = $state<OpenList>();
  const projectOfTab = (key: TabKey) => {
    const p = tabs.find((t) => t.key === key)?.projectKey;
    return p ? appState.index.projects.find((x) => x.key === (appState.index.worktrees?.[p] ?? p)) : undefined;
  };
  /** A newer release on GitHub (#172). */
  let update = $state<Release | null>(null);
  /** The install prompt: closed, asking, or the step it is on. */
  let installing = $state<'ask' | 'busy' | string | null>(null);
  /** A check by hand that found nothing, said in the footer for a moment. */
  let upToDate = $state(false);
  const updateHours = $derived(appState.settings?.ui.checkUpdates ? appState.settings.ui.updateHours : 0);
  $effect(() => {
    const hours = updateHours;
    if (!hours) return;
    // Offline: the next tick tries again.
    const check = () => void checkRelease(hours).then((r) => (update = r), () => {});
    check();
    const timer = setInterval(check, 15 * 60_000);
    return () => clearInterval(timer);
  });

  export async function checkForUpdates() {
    try {
      update = await checkRelease(0);
    } catch (e) {
      return void (appState.error = `Could not check for updates: ${e instanceof Error ? e.message : e}`);
    }
    if (update) installing = 'ask';
    else {
      upToDate = true;
      setTimeout(() => (upToDate = false), 4000);
    }
  }

  async function install() {
    if (installing === 'busy') return;
    if (!update?.installable) return void openUrl(update!.url);
    installing = 'busy';
    // On success ATC quits while the installer starts.
    await installUpdate().catch((e) => (installing = String(e)));
  }
  let menu = $state<{ x: number; y: number; items: MenuItem[]; dropdown?: boolean } | null>(null);

  /** Snooze for a time of your own: the session, and how long. */
  let snoozing = $state<{ session: string; title: string; n: number; unit: number } | null>(null);
  function snoozeMenu(at: { x: number; y: number }, session: string, title: string) {
    menu = { ...at, items: [
      { label: 'Snooze' },
      ...snoozeTimes(new Date()).map((t) => ({ label: t.label, icon: 'clock' as const, run: () => void snooze(session, t.at) })),
      { label: 'Other…', icon: 'pencil', sep: true, run: () => (snoozing = { session, title, n: 2, unit: 3_600_000 }) },
    ] };
  }
  function shelfItems(at: { x: number; y: number }, t: TabSummary | undefined): MenuItem[] {
    const session = t?.session;
    return [
      t?.shelf === 'snoozed'
        ? { label: 'Wake now', icon: 'clock', run: () => void snooze(session!, null) }
        // After this menu has closed itself, which would close the next one too.
        : { label: 'Snooze…', icon: 'clock', disabled: !session, run: () => setTimeout(() => snoozeMenu(at, session!, t!.title)) },
      t?.shelf === 'archived'
        ? { label: 'Unarchive', icon: 'expand', run: () => void setArchived([session!], false) }
        : { label: 'Archive', icon: 'collapse', disabled: !session, run: () => void setArchived([session!], true) },
    ];
  }

  const view = $derived(sidebarView());
  const working = $derived(tabs.filter((t) => tabMark(t) === 'working' || tabMark(t) === 'agents').length);
  const asking = $derived(tabs.filter((t) => tabMark(t) === 'blocked' && !t.shelf).length);
  const waiting = $derived(tabs.filter((t) => tabMark(t) === 'attention' && !t.shelf).length);
  const scratchSessions = $derived(
    appState.index.projects.filter((p) => p.kind).reduce((n, p) => n + p.sessions.length, 0),
  );

  let query = $state('');
  let openList = $state<HTMLElement>();
  let sessionList = $state<HTMLElement>();
  /** Row last focused in each list, where Tab back into it lands. */
  let lastRow: HTMLElement | null = null;
  const visibleList = () => (view === 'open' ? openList : sessionList);
  /** The filter box shows on request, and stays while it holds a filter. */
  let searching = $state(false);
  /** Shows and focuses the filter, adding `text` to it: the search icon, the chord, or typing on a row. */
  export async function openSearch(text = '') {
    searching = true;
    query += text;
    await tick();
    document.getElementById('sidebar-search')?.focus();
  }
  const leave = { up: () => void openSearch(), escape: focusActiveTerminal, type: (c: string) => void openSearch(c) };

  function onSearchKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      const list = visibleList();
      if (list) rows(list)[0]?.focus();
      e.preventDefault();
      return;
    }
    if (e.key !== 'Escape') return;
    // A second Esc on an empty box hides it and goes back to the terminal.
    if (query) query = '';
    else {
      searching = false;
      focusActiveTerminal();
    }
  }
  // Re-read on every index change so the label tracks projects appearing or vanishing.
  const anyOpen = $derived.by(() => {
    void appState.indexRevision;
    return anyProjectExpanded();
  });

  // The notes pane under the Open list: open or collapsed, and its height. Per machine,
  // like the usage range; the list takes whatever the pane leaves.
  const NOTES_OPEN_KEY = 'atc.notesOpen';
  const NOTES_HEIGHT_KEY = 'atc.notesHeight';
  let notesOpen = $state(true);
  let notesHeight = $state(200);
  // The notes editor (Milkdown, a large part of the bundle) loads the first time the pane
  // opens, then stays mounted so reopening is instant.
  let notesLoaded = $state(false);
  $effect(() => {
    if (notesOpen) notesLoaded = true;
  });
  let openView = $state<HTMLElement>();
  try {
    notesOpen = localStorage.getItem(NOTES_OPEN_KEY) !== '0';
    notesHeight = Number(localStorage.getItem(NOTES_HEIGHT_KEY)) || 200;
  } catch {
    // Storage unavailable: keep the defaults.
  }
  function remember(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Storage unavailable: the choice just is not remembered.
    }
  }
  function toggleNotes() {
    notesOpen = !notesOpen;
    remember(NOTES_OPEN_KEY, notesOpen ? '1' : '0');
  }
  /** Leaves the list at least 120px, so it never disappears behind the notes. */
  function setNotesHeight(h: number) {
    const most = (openView?.clientHeight ?? window.innerHeight) - 120;
    notesHeight = Math.max(60, Math.min(Math.round(h), most));
    remember(NOTES_HEIGHT_KEY, String(notesHeight));
  }
  function dragSash(e: PointerEvent) {
    const handle = e.currentTarget as HTMLElement;
    const y0 = e.clientY;
    const h0 = notesHeight;
    handle.setPointerCapture(e.pointerId);
    // The pane sits at the bottom, so dragging up makes it taller.
    const move = (m: PointerEvent) => setNotesHeight(h0 - (m.clientY - y0) / pageZoom());
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
  }

  async function doRefresh() {
    refreshing = true;
    // Force, so an explicit refresh re-reads transcripts rather than trusting the cache.
    await refresh(true);
    refreshing = false;
  }
</script>

<div class="panel">
  <header>
    <div class="views" role="tablist" aria-label="Sidebar view">
      <button
        role="tab"
        aria-selected={view === 'sessions'}
        onclick={() => void setSidebarView('sessions')}
        title="Projects and sessions (Ctrl+Shift+K)"
      >
        Sessions <span class="n">{appState.index.sessionCount - scratchSessions}</span>
      </button>
      <button
        role="tab"
        aria-selected={view === 'open'}
        onclick={() => void setSidebarView('open')}
        title="Open tabs and notes (Ctrl+Shift+K)"
      >
        Open <span class="n">{tabs.length}</span>
      </button>
    </div>
    <div class="actions">
      <button
        class="icon"
        onclick={onPickAgent}
        oncontextmenu={(e) => {
          e.preventDefault();
          const on = enabledAgents(appState.settings);
          menu = { x: e.clientX, y: e.clientY, items: [
            ...on.map((p) => ({ label: `Ask ${providerName(p)}`, icon: p, run: () => onAsk(p) })),
            ...on.map((p, i) => ({ label: `Chat with ${providerName(p)}, ${AGENTS[p].chat}`, icon: p, sep: i === 0, run: () => onNewChat(p) })),
          ] };
        }}
        title="New chat in the scratch directory; right-click for more{chord('askAgent') ? ` (${chord('askAgent')})` : ''}"
        aria-label="New chat"
      ><Icon name="agent" size={14} /></button>
      <button
        class="icon"
        class:on={searching || query}
        onclick={() => void openSearch()}
        title="Filter, or start typing on a row"
        aria-label="Filter"
      ><Icon name="search" size={14} /></button>
      {#if view === 'open'}
        <button class="icon" onclick={onNewTab} title="New tab (Ctrl+Shift+T)" aria-label="New tab"><Icon name="plus" size={14} /></button>
      {:else}
      <button
        class="icon"
        onclick={toggleAllProjects}
        title={anyOpen ? 'Collapse all' : 'Expand all'}
        aria-label={anyOpen ? 'Collapse all' : 'Expand all'}
      >
        <Icon name={anyOpen ? 'collapse' : 'expand'} size={14} />
      </button>
      <button
        class="icon"
        class:spin={refreshing}
        onclick={doRefresh}
        title="Rescan sessions"
        aria-label="Rescan sessions"
      >
        <Icon name="refresh" size={14} />
      </button>
      {/if}
    </div>
  </header>

  {#if searching || query}
    <div class="search">
      <input
        id="sidebar-search"
        type="search"
        placeholder={view === 'open' ? 'Filter open tabs' : 'Filter projects and sessions'}
        title="Filter by project, path, session name or branch"
        aria-label={view === 'open' ? 'Filter open tabs' : 'Filter projects and sessions'}
        spellcheck="false"
        autocomplete="off"
        bind:value={query}
        onkeydown={onSearchKey}
        onblur={() => { if (!query) searching = false; }}
      />
    </div>
  {/if}

  <!-- Both views stay mounted and the hidden one is display:none, so switching does not
       rebuild every project and session row (#117). -->
  <!-- One tab stop per list; Up/Down move between rows (#103). The list only takes focus
       to hand it to a row, the roving-tabindex pattern, hence the ignores. -->
  <div class="open" hidden={view !== 'open'} bind:this={openView}>
    <TaskBox {activeKey} {onDispatch} />
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      class="list open-list"
      tabindex="0"
      role="group"
      aria-label="Open tabs"
      bind:this={openList}
      onfocus={(e) => openList && enterList(e, openList, lastRow)}
      onfocusin={(e) => (lastRow = (e.target as HTMLElement).closest('[data-row]'))}
      onkeydown={(e) => openList && listKeys(e, openList, leave)}
      oncontextmenu={(e) => {
        e.preventDefault();
        // A tab row gets that tab's actions; the empty space below starts something new.
        const key = (e.target as HTMLElement).closest<HTMLElement>('[data-tab-key]')?.dataset.tabKey as TabKey | undefined;
        if (key) {
          menu = { x: e.clientX, y: e.clientY, items: [
            { label: 'Go to tab', icon: 'terminal', disabled: key === activeKey, run: () => activate(key) },
            { label: 'Queue a message…', icon: 'pencil', disabled: !tabs.some((t) => t.key === key && tabMark(t) === 'working'), run: () => openRows?.startQueue(key) },
            { label: 'Mark done', icon: 'check', disabled: !tabs.some((t) => t.key === key && isWaiting(tabMark(t)) && !t.done && !t.shelf), run: () => markDone(key) },
            ...shelfItems({ x: e.clientX, y: e.clientY }, tabs.find((t) => t.key === key)),
            { label: 'Rename…', icon: 'pencil', run: () => onRenameTab(key) },
            { label: `Rename with ${renameModelName()}`, icon: 'agent', disabled: namingTabs.has(key), run: () => onNameTabs([key]) },
            { label: `Rename every open session with ${renameModelName()}`, icon: 'agent', run: () => onNameTabs(tabs.map((t) => t.key)) },
            { label: 'Instructions and memory…', icon: 'pencil', disabled: !projectOfTab(key)?.path, run: () => { const p = projectOfTab(key); if (p?.path) onProjectFiles(p.path, p.name); } },
            { label: 'Copy session id', icon: 'copy', sep: true, disabled: !sessions.has(key), run: () => onCopySession(key) },
            ...(agents[key] ? [{ label: 'Export as Markdown…', icon: 'file' as const, disabled: !agents[key].items.length, run: () => onExport(key, 'md') }] : []),
            ...(agents[key] && tabs.find((t) => t.key === key)?.provider === 'opencode' ? [
              { label: 'Export as JSON…', icon: 'file' as const, disabled: !agents[key].sessionId, run: () => onExport(key, 'json') },
              { label: 'Fork', icon: 'branch' as const, disabled: !agents[key].sessionId || agents[key].exited, run: () => onFork(key) },
            ] : []),
            { label: 'Split beside the current tab', icon: 'split', disabled: key === activeKey, run: () => splitWith(key) },
            { label: 'Close tab', icon: 'close', sep: true, run: () => onCloseTab(key) },
          ] };
          return;
        }
        onLaunch();
      }}
    >
      <OpenList bind:this={openRows} {tabs} {activeKey} {query} {sessions} {contextFill} {worktrees} {changes} naming={namingTabs} onClose={onCloseTab} />
    </div>
    <!-- Collapses to its header, like the Outline pane under VS Code's explorer. -->
    <section class="notes-pane" style={notesOpen ? `height: ${notesHeight}px` : undefined}>
      {#if notesOpen}
        <!-- svelte-ignore a11y_no_static_element_interactions (the header's arrow keys resize too) -->
        <div
          class="sash"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize the notes"
          aria-valuenow={notesHeight}
          title="Drag to resize"
          onpointerdown={dragSash}
        ></div>
      {/if}
      <button
        class="notes-head"
        aria-expanded={notesOpen}
        onclick={toggleNotes}
        onkeydown={(e) => {
          if (notesOpen && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            e.preventDefault();
            setNotesHeight(notesHeight + (e.key === 'ArrowUp' ? 20 : -20));
          }
        }}
        title={notesOpen ? 'Collapse the notes (arrow keys resize)' : 'Show the notes'}
      >
        <span class="twisty" class:expanded={notesOpen}><Icon name="chevron" size={12} /></span>
        Notes <em>notes.md</em>
      </button>
      <div class="notes-body" hidden={!notesOpen}>{#if notesLoaded}{#await import('./NotesPad.svelte') then { default: NotesPad }}<NotesPad />{/await}{/if}</div>
    </section>
  </div>
  {#if menu}
    <ContextMenu x={menu.x} y={menu.y} items={menu.items} dropdown={menu.dropdown} onClose={() => (menu = null)} />
  {/if}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    class="list"
    hidden={view !== 'sessions'}
    tabindex="0"
    role="group"
    aria-label="Projects and sessions"
    bind:this={sessionList}
    onfocus={(e) => sessionList && enterList(e, sessionList, lastRow)}
    onfocusin={(e) => (lastRow = (e.target as HTMLElement).closest('[data-row]'))}
    onkeydown={(e) => sessionList && listKeys(e, sessionList, leave)}
  >
    <SessionList
      pins
      {query}
      {activeKey}
      {activeSessionId}
      {openProjectKeys}
      {sessionMarks}
      {onOpenProject}
      {onOpenSession}
      {onNewShell}
      {onNewAgent}
      {onNameSessions}
      {onProjectFiles}
      {onFreshFrom}
    />
    {#if appState.settings?.ui.showScratchGroup !== false && !appState.loading && !appState.error}
      <SessionList
        scratch
        {query}
        {activeKey}
        {activeSessionId}
        {openProjectKeys}
        {sessionMarks}
        {onOpenProject}
        {onOpenSession}
        {onNewShell}
        {onNewAgent}
        {onNameSessions}
        {onProjectFiles}
        {onFreshFrom}
      />
    {/if}
    <SessionList
      {query}
      {onOpenFolder}
      {onAsk}
      {activeKey}
      {activeSessionId}
      {openProjectKeys}
      {sessionMarks}
      {onOpenProject}
      {onOpenSession}
      {onNewShell}
      {onNewAgent}
      {onNameSessions}
      {onProjectFiles}
      {onFreshFrom}
    />
  </div>

  <Notices {onSetup} />
  <footer>
    {#if view === 'open'}
      {[`${tabs.length} open`, asking && `${asking} asking`, working && `${working} working`, waiting && `${waiting} waiting on you`].filter(Boolean).join(', ')}
    {:else}
      {appState.index.projects.filter((p) => !p.kind).length} projects, {appState.index.sessionCount - scratchSessions} sessions
    {/if}
    {#if update}
      <button class="update" onclick={() => (installing = 'ask')} title="ATC {update.version}, you have {update.current}">New version</button>
    {:else if upToDate}
      <span>ATC is up to date</span>
    {/if}
  </footer>
</div>

{#if snoozing}
  <ConfirmDialog
    danger={false}
    confirmLabel="Snooze"
    onConfirm={() => {
      const { session, n, unit } = snoozing!;
      if (!(n > 0)) return;
      snoozing = null;
      void snooze(session, Date.now() + n * unit);
    }}
    onCancel={() => (snoozing = null)}
  >
    Snooze {snoozing.title} for
    <span class="snooze">
      <input type="number" min="1" aria-label="How many" bind:value={snoozing.n} />
      <select aria-label="Minutes, hours or days" bind:value={snoozing.unit}>
        <option value={60_000}>minutes</option>
        <option value={3_600_000}>hours</option>
        <option value={86_400_000}>days</option>
      </select>
    </span>
  </ConfirmDialog>
{/if}

{#if update && installing}
  <ConfirmDialog danger={false} confirmLabel={update.installable ? 'Install' : 'Open release page'} onConfirm={() => void install()} onCancel={() => (installing = null)}>
    {#if installing === 'busy'}
      Downloading ATC {update.version}…
    {:else if installing !== 'ask'}
      Could not install: {installing}
    {:else if update.installable}
      Install <strong>ATC {update.version}</strong>? You have {update.current}. ATC downloads it, closes and runs the installer. Open terminals and agents end.
    {:else}
      The latest version is <strong>ATC {update.version}</strong>. You have {update.current}. This build cannot update itself.
    {/if}
    <button class="update" onclick={() => void openUrl(update!.url)}>Release notes</button>
  </ConfirmDialog>
{/if}

<style>
  .snooze {
    display: flex;
    gap: 6px;
    margin-top: 8px;
  }
  .snooze input,
  .snooze select {
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    background: var(--bg);
    color: var(--fg-bright);
    font: inherit;
  }
  .snooze input {
    width: 5em;
  }
  .panel {
    display: flex;
    height: 100%;
    flex-direction: column;
    border-right: 1px solid var(--border);
    background: var(--glass-bg);
    overflow: hidden;
  }
  :global([data-sidebar-right]) .panel {
    border-right: none;
    border-left: 1px solid var(--border);
  }
  :global([data-hide-view-switcher]) .views,
  :global([data-hide-sidebar-search]) .search,
  :global([data-hide-notes-pane]) .notes-pane,
  :global([data-hide-update-banner]) footer .update {
    display: none;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 8px 8px 10px;
    color: var(--fg-faint);
    font-size: calc(12px * var(--ui-scale, 1));
    font-weight: 600;
  }
  .actions {
    display: flex;
    gap: 2px;
  }
  .views {
    display: flex;
    gap: 10px;
  }
  .views button {
    position: relative;
    padding: 0 0 4px;
    white-space: nowrap;
    border: none;
    background: transparent;
    color: var(--fg-faint);
    font: inherit;
    cursor: pointer;
  }
  .views button:hover {
    color: var(--fg);
  }
  .views button[aria-selected='true'] {
    color: var(--fg-bright);
  }
  .views button::after {
    position: absolute;
    right: 0;
    bottom: 0;
    left: 0;
    height: 2px;
    border-radius: calc(1px * var(--radius-scale, 1));
    background: var(--accent);
    content: '';
    transform: scaleX(0);
    transition: transform var(--enter) var(--ease-out);
  }
  .views button[aria-selected='true']::after {
    transform: scaleX(1);
  }
  .views .n {
    margin-left: 1px;
    color: var(--fg-faint);
    font-weight: 400;
    font-variant-numeric: tabular-nums;
  }
  .icon {
    display: grid;
    width: 22px;
    height: 22px;
    place-items: center;
    border: none;
    border-radius: calc(4px * var(--radius-scale, 1));
    background: transparent;
    color: var(--fg-faint);
    cursor: pointer;
  }
  .icon:hover {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  .icon.on {
    color: var(--accent);
  }
  .icon:active {
    transform: scale(0.92);
  }
  .icon.spin :global(svg) {
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .search {
    padding: 0 8px 8px;
  }
  .search input {
    min-width: 0;
    width: 100%;
    box-sizing: border-box;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    background: var(--bg);
    color: var(--fg-bright);
    font: inherit;
    font-size: calc(12px * var(--ui-scale, 1));
  }
  .search input:focus {
    border-color: var(--accent);
    outline: none;
  }
  .open {
    display: flex;
    flex: 1;
    min-height: 0;
    flex-direction: column;
  }
  .open[hidden] {
    display: none;
  }
  .notes-pane {
    position: relative;
    display: flex;
    flex: none;
    flex-direction: column;
    min-height: 0;
    border-top: 1px solid var(--border);
  }
  /* Straddles the pane's top border; the line lights up while it is the drag target. */
  .sash {
    position: absolute;
    top: -3px;
    right: 0;
    left: 0;
    z-index: 2;
    height: 6px;
    cursor: row-resize;
  }
  .sash:hover,
  .sash:active {
    box-shadow: inset 0 3px 0 -1px var(--accent);
  }
  .notes-head {
    display: flex;
    flex: none;
    align-items: center;
    gap: 4px;
    height: 26px;
    padding: 0 10px 0 6px;
    border: none;
    background: transparent;
    color: var(--fg-dim);
    font: inherit;
    font-size: calc(12px * var(--ui-scale, 1));
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }
  .notes-head:hover {
    color: var(--fg-bright);
  }
  .notes-head:focus-visible {
    outline: 1px solid var(--accent);
    outline-offset: -1px;
  }
  .notes-head em {
    margin-left: auto;
    color: var(--fg-faint);
    font-size: calc(11px * var(--ui-scale, 1));
    font-style: normal;
    font-weight: 400;
  }
  .twisty {
    display: flex;
    flex-shrink: 0;
    color: var(--fg-faint);
    transition: transform var(--fast) var(--ease-out);
  }
  .twisty.expanded {
    transform: rotate(90deg);
  }
  .notes-body {
    display: flex;
    flex: 1;
    min-height: 0;
    flex-direction: column;
  }
  .notes-body[hidden] {
    display: none;
  }
  .list {
    flex: 1;
    overflow-y: auto;
  }
  .list :global([data-row]:focus-visible) {
    outline: 1px solid var(--accent);
    outline-offset: -1px;
  }
  footer {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 10px;
    border-top: 1px solid var(--border);
    color: var(--fg-faint);
    font-size: calc(11px * var(--ui-scale, 1));
    font-variant-numeric: tabular-nums;
  }
  .update {
    padding: 0;
    border: none;
    background: none;
    color: var(--accent);
    font: inherit;
    cursor: pointer;
  }
  .update:hover {
    text-decoration: underline;
  }
</style>
