<script lang="ts">
  import { onMount, tick } from 'svelte';
  import ProviderIcon from '../lib/ProviderIcon.svelte';
  import Highlight from '../lib/Highlight.svelte';
  import Icon from '../lib/Icon.svelte';
  import { changesText, markTitle, relativeTime, sparkPath, tabMark } from '../lib/format';
  import type { GitChanges } from '../lib/ipc';
  import { providerName } from '../lib/agents';
  import StatusDot from '../lib/StatusDot.svelte';
  import { appState, projectName, setArchived, snooze } from '../lib/stores.svelte';
  import { untilText } from '../lib/snooze';
  import { about } from '../lib/about.svelte';
  import { groupByProject, idleTooLong, isWaiting, stateWord, triageGroup, triageOrder } from '../lib/triage';
  import { activate, focusActiveTerminal, markDone, outputHistory, queuePrompt, sendText } from '../terminal/manager';
  import type { TabKey, TabSummary } from '../types';

  /** The sidebar's Open view: every tab, most urgent first, under a heading per state (#132). */
  let { tabs, activeKey, query, sessions, contextFill, changes, worktrees, naming, onClose }: {
    tabs: TabSummary[];
    activeKey: TabKey | null;
    query: string;
    /** Each tab's session key. */
    sessions: Map<TabKey, string>;
    /** How full each agent tab's context window is, 0..1. */
    contextFill: Map<TabKey, number>;
    /** What each tab's agent has changed in its working tree; null outside git. */
    changes: Record<TabKey, GitChanges | null>;
    /** The branch of each tab that runs in a git worktree. */
    worktrees: Map<TabKey, string>;
    /** Tabs whose session the rename model is naming now. */
    naming: Set<TabKey>;
    /** Asks first when something is still running in the tab. */
    onClose: (key: TabKey) => void;
  } = $props();

  // Screen text and output history are read on this tick rather than on every chunk.
  let now = $state(Date.now());
  onMount(() => {
    const timer = setInterval(() => (now = Date.now()), 5_000);
    return () => clearInterval(timer);
  });

  const graph = $derived(appState.settings?.ui.outputGraph !== false);
  const show = $derived({ project: appState.settings?.ui.rowProject !== false, state: appState.settings?.ui.rowState !== false, context: appState.settings?.ui.rowContext !== false });

  const ui = $derived(appState.settings?.ui);
  const idleColor = (t: (typeof shown)[number]) => (ui?.idleWarn && idleTooLong(t, now, ui.idleWarnMinutes) ? ui.idleWarnColor || 'var(--warn)' : null);

  const shown = $derived.by(() => {
    const q = query.trim().toLowerCase();
    const hits = q ? tabs.filter((t) => `${t.title} ${projectName(t.projectKey)}`.toLowerCase().includes(q)) : tabs;
    const rows = triageOrder(hits.map((t) => ({ ...t, mark: tabMark(t), group: triageGroup(tabMark(t), t.done, t.shelf) })));
    return ui?.openGroup === 'project' ? groupByProject(rows, (t) => projectName(t.projectKey)) : rows;
  });
  /** The Snoozed and Archived sections fold; a filter shows what is in them. */
  let folded = $state<Record<string, boolean>>({ Archived: true });

  // --- queue: a message for a working agent, typed in when it stops (#158).
  let queuing = $state<TabKey | null>(null);
  let draft = $state('');
  export async function startQueue(key: TabKey) {
    queuing = key;
    draft = tabs.find((t) => t.key === key)?.queued ?? '';
    await tick();
    document.getElementById(`queue-${key}`)?.focus();
  }
  function saveQueue(e: SubmitEvent) {
    e.preventDefault();
    if (queuing) queuePrompt(queuing, draft);
    queuing = null;
    // After the Enter's keypress, or the tab on screen gets an Enter too.
    setTimeout(focusActiveTerminal);
  }

  // --- broadcast: Ctrl+click picks tabs, the bar below types into all of them.
  let picked = $state(new Set<TabKey>());
  let line = $state('');
  const live = $derived([...picked].filter((k) => tabs.some((t) => t.key === k && !t.exited)));
  function pick(e: MouseEvent, key: TabKey) {
    if (!e.ctrlKey) {
      picked = new Set();
      activate(key);
      return;
    }
    const next = new Set(picked);
    if (!next.delete(key)) next.add(key);
    picked = next;
  }
  function broadcast(e: SubmitEvent) {
    e.preventDefault();
    if (!line.trim()) return;
    for (const k of live) sendText(k, line);
    line = '';
  }
</script>

{#if tabs.length === 0}
  <div class="hint">No tabs open.</div>
{:else if shown.length === 0}
  <div class="hint">Nothing matches “{query.trim()}”.</div>
{/if}
{#each shown as tab, i (tab.key)}
  {@const s = markTitle(tab.mark, providerName(tab.provider ?? 'claude'))}
  {@const wait = isWaiting(tab.mark) && !tab.done && !tab.shelf}
  {@const fill = contextFill.get(tab.key)}
  {#if i === 0 || shown[i - 1].group !== tab.group}
    {@const n = shown.filter((t) => t.group === tab.group).length}
    {#if tab.shelf}
      <button class="section fold" data-row tabindex="-1" aria-expanded={!folded[tab.group]} onclick={() => (folded[tab.group] = !folded[tab.group])}>{tab.group} <span class="n">{n}</span><span class="chev" class:open={!folded[tab.group]}><Icon name="chevron" size={10} /></span></button>
    {:else}
      <div class="section">{tab.group} <span class="n">{n}</span></div>
    {/if}
  {/if}
  {#if !tab.shelf || !folded[tab.group] || query.trim()}
  <div class="item">
  <button
    class="row {tab.mark}"
    class:wait
    class:active={tab.key === activeKey}
    class:picked={picked.has(tab.key)}
    class:exited={tab.exited}
    data-row
    data-tab-key={tab.key}
    tabindex="-1"
    onclick={(e) => pick(e, tab.key)}
    onmousedown={(e) => { if (e.button === 1) e.preventDefault(); }}
    onauxclick={(e) => { if (e.button === 1) onClose(tab.key); }}
    title={[`${tab.title} · ${s}`, about.by[sessions.get(tab.key) ?? '']?.text, changes[tab.key] && changesText(changes[tab.key]!), '(Ctrl+click to pick for broadcast, middle-click to close)'].filter(Boolean).join('\n')}
  >
    <StatusDot mark={tab.mark} title={s} />
    <span class="icon">{#if tab.provider}<ProviderIcon provider={tab.provider} />{:else}<Icon name="terminal" size={12} />{/if}</span>
    <span class="title"><Highlight text={tab.title} {query} /></span>
    <span class="meta">
      {#if show.project && ui?.openGroup !== 'project' && projectName(tab.projectKey)}<span class="project"><Highlight text={projectName(tab.projectKey)} {query} /></span>{/if}
      {#if tab.startedBy}<span class="project" title="Started by the agent in {tab.startedBy}">from {tab.startedBy}</span>{/if}
      {#if worktrees.get(tab.key)}<span class="project" title="In a git worktree on {worktrees.get(tab.key)}">{worktrees.get(tab.key)}</span>{/if}
      {#if tab.snoozedUntil && !naming.has(tab.key)}<time>until {untilText(tab.snoozedUntil, now)}</time>{:else if show.state || naming.has(tab.key)}<time style:color={idleColor(tab)}>{naming.has(tab.key) ? 'Naming…' : `${stateWord(tab.mark, tab.agents)} ${relativeTime(tab.since, now)}`}</time>{/if}
      {#if show.context && fill !== undefined}<span class="ctx" class:full={fill >= 0.8} title="Context window {Math.round(fill * 100)}% full">{Math.round(fill * 100)}%</span>{/if}
    </span>
    {#if !wait && graph}<svg class="spark" viewBox="0 0 60 10" preserveAspectRatio="none" aria-hidden="true"><path d={sparkPath((void now, outputHistory(tab.key)))} /></svg>{/if}
  </button>
  {#if tab.shelf}
    {@const back = tab.shelf === 'snoozed' ? 'Wake now' : 'Unarchive'}
    <button class="hover-btn" onclick={() => (tab.shelf === 'snoozed' ? snooze(tab.session!, null) : setArchived([tab.session!], false))} aria-label="{back}: {tab.title}">{back}</button>
  {:else if wait && !tab.exited}
    <button class="hover-btn" onclick={() => markDone(tab.key)} aria-label="Mark {tab.title} done" title="Done: move it out of Waiting on you until you send it something"><Icon name="check" size={12} /></button>
  {:else if tab.mark === 'working' && queuing !== tab.key}
    <button class="hover-btn" onclick={() => startQueue(tab.key)} aria-label="Queue a message for {tab.title}" title="Type the next message; it is sent when the agent stops">Queue</button>
  {/if}
  </div>
  {#if queuing === tab.key}
    <form class="queue" onsubmit={saveQueue}>
      <input
        id="queue-{tab.key}"
        bind:value={draft}
        placeholder="Sent when {tab.provider ? providerName(tab.provider) : 'it'} stops, Enter to queue"
        aria-label="Queue a message for {tab.title}"
        spellcheck="false"
        autocomplete="off"
        onkeydown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); queuing = null; focusActiveTerminal(); } }}
        onblur={() => (queuing = null)}
      />
    </form>
  {:else if tab.queued}
    <div class="queued">
      <span title={tab.queued}>Next: {tab.queued}</span>
      <button onclick={() => startQueue(tab.key)} aria-label="Edit the queued message" title="Edit"><Icon name="pencil" size={11} /></button>
      <button onclick={() => queuePrompt(tab.key, null)} aria-label="Cancel the queued message" title="Cancel"><Icon name="close" size={11} /></button>
    </div>
  {/if}
  {/if}
{/each}

{#if live.length > 0}
  <form class="broadcast" onsubmit={broadcast}>
    <!-- svelte-ignore a11y_autofocus -->
    <input bind:value={line} placeholder="Send to {live.length} tab{live.length === 1 ? '' : 's'}, Enter to send" aria-label="Broadcast" spellcheck="false" autocomplete="off" autofocus />
    <button type="button" onclick={() => (picked = new Set())} aria-label="Clear the picked tabs" title="Clear the picked tabs"><Icon name="close" size={12} /></button>
  </form>
{/if}

<style>
  .hint {
    padding: 10px 12px;
    color: var(--fg-faint);
    font-size: calc(11px * var(--ui-scale, 1));
  }
  .section {
    padding: 10px 10px 4px;
    color: var(--fg-faint);
    font-size: calc(11px * var(--ui-scale, 1));
  }
  .section .n {
    margin-left: 2px;
    font-variant-numeric: tabular-nums;
  }
  .fold {
    display: flex;
    width: 100%;
    align-items: center;
    gap: 4px;
    border: none;
    background: transparent;
    font-family: inherit;
    text-align: left;
    cursor: pointer;
  }
  .fold:hover {
    color: var(--fg);
  }
  .chev {
    transition: transform var(--fast) var(--ease-out);
  }
  .chev.open {
    transform: rotate(90deg);
  }
  .row {
    display: grid;
    grid-template-columns: 10px 16px minmax(0, 1fr) auto;
    column-gap: 6px;
    row-gap: 1px;
    align-items: center;
    width: 100%;
    padding: 5px 10px;
    border: none;
    background: transparent;
    color: var(--fg-dim);
    font: inherit;
    font-size: calc(12px * var(--ui-scale, 1));
    text-align: left;
    cursor: pointer;
  }
  .row:hover {
    background: var(--bg-hover);
    color: var(--fg);
  }
  .row.active {
    background: color-mix(in srgb, var(--accent-strong) 16%, transparent);
    color: var(--fg-bright);
  }
  .row.picked {
    box-shadow: inset 3px 0 0 var(--warn);
    background: color-mix(in srgb, var(--warn) 10%, transparent);
  }
  .row.exited .title {
    opacity: 0.6;
    text-decoration: line-through;
  }
  .icon {
    display: grid;
    place-items: center;
    color: var(--fg-faint);
  }
  .title {
    grid-column: 3 / 5;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    grid-column: 3;
    grid-row: 2;
    display: flex;
    min-width: 0;
    gap: 6px;
    color: var(--fg-faint);
    font-size: calc(10px * var(--ui-scale, 1));
    white-space: nowrap;
  }
  .meta > * + *::before {
    content: '·';
    margin-right: 6px;
  }
  .project {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  time,
  .ctx {
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
  }
  .attention time {
    color: var(--accent);
  }
  .blocked time {
    color: var(--info);
  }
  .ctx.full {
    color: var(--warn);
  }
  .spark {
    grid-column: 4;
    grid-row: 2;
    justify-self: end;
    width: 60px;
    height: 10px;
    stroke: var(--fg-faint);
    stroke-width: 1.5;
  }
  .working .spark {
    stroke: var(--warn);
  }
  .item {
    position: relative;
  }
  .hover-btn {
    position: absolute;
    top: 3px;
    right: 6px;
    display: grid;
    place-items: center;
    padding: 2px 4px;
    border: 1px solid var(--border);
    border-radius: calc(5px * var(--radius-scale, 1));
    background: var(--bg-chrome);
    color: var(--fg-dim);
    font: inherit;
    font-size: calc(11px * var(--ui-scale, 1));
    line-height: 1.2;
    cursor: pointer;
    opacity: 0;
  }
  .item:hover .hover-btn,
  .hover-btn:focus-visible {
    opacity: 1;
  }
  .hover-btn:hover {
    border-color: var(--accent);
    color: var(--fg-bright);
  }
  .queue {
    padding: 0 10px 6px 42px;
  }
  .queued {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 0 10px 6px 42px;
    color: var(--accent);
    font-size: calc(11px * var(--ui-scale, 1));
  }
  .queued span {
    min-width: 0;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .queued button {
    display: grid;
    place-items: center;
    padding: 2px;
    border: none;
    border-radius: calc(4px * var(--radius-scale, 1));
    background: transparent;
    color: var(--fg-faint);
    cursor: pointer;
  }
  .queued button:hover {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  input {
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    background: var(--bg);
    color: var(--fg-bright);
    font: inherit;
    font-size: calc(12px * var(--ui-scale, 1));
  }
  input:focus {
    border-color: var(--accent);
    outline: none;
  }
  .broadcast {
    position: sticky;
    bottom: 0;
    display: flex;
    gap: 4px;
    padding: 6px 8px;
    border-top: 1px solid var(--warn);
    background: var(--bg-chrome);
  }
  .broadcast button {
    display: grid;
    place-items: center;
    border: none;
    background: transparent;
    color: var(--fg-faint);
    cursor: pointer;
  }
  .broadcast button:hover {
    color: var(--fg-bright);
  }
  :global([data-compact]) .row {
    padding-top: 2px;
    padding-bottom: 2px;
  }
</style>
