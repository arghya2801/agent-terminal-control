<script lang="ts">
  import { agents, readAgents } from '../agent/agent.svelte';
  import Icon from '../lib/Icon.svelte';
  import Viewer from '../lib/Viewer.svelte';
  import type { GitChanges } from '../lib/ipc';
  import { appState } from '../lib/stores.svelte';
  import { side, viewer, type SideTab } from '../lib/viewed.svelte';
  import ConfigSection from '../settings/ConfigSection.svelte';
  import Agents from './Agents.svelte';
  import Changes from './Changes.svelte';
  import Overview from './Overview.svelte';
  import Tools from './Tools.svelte';
  import type { TabSummary } from '../types';

  /** The pane right of the chat. It follows the focused tab (#361). */
  let { tab, session, project, changes, onUsage, onStorage }: {
    tab: TabSummary | null;
    session: string | null;
    /** The tab's project folder, whose instructions and memory Files lists. */
    project: string;
    changes?: GitChanges | null;
    onUsage: () => void;
    onStorage: () => void;
  } = $props();

  const s = $derived(tab ? agents[tab.key] : undefined);
  const running = $derived(s?.subagents.filter((a) => a.state === 'running').length ?? 0);
  const tabs = $derived<{ id: SideTab; label: string }[]>([
    { id: 'overview', label: 'Overview' },
    ...(tab?.cwd ? [{ id: 'changes' as const, label: 'Changes' }] : []),
    ...(tab?.provider ? [{ id: 'agents' as const, label: running ? `Agents (${running})` : 'Agents' }] : []),
    ...(tab?.provider === 'opencode' ? [{ id: 'tools' as const, label: 'Tools' }] : []),
    { id: 'files', label: 'Instructions' },
    ...(viewer.shown ? [{ id: 'preview' as const, label: 'Preview' }] : []),
  ]);
  const current = $derived(tabs.some((t) => t.id === side.tab) ? side.tab : 'overview');

  // The list comes from transcripts on disk, so it is read when the session or its state
  // changes, and on a timer only while something runs.
  const id = $derived(s?.sessionId);
  const busy = $derived(!!s && (s.working || s.background.length > 0));
  const key = $derived(tab?.key);
  // Reading them would wake an OpenCode chat, and its server.
  const asleep = $derived(tab?.provider === 'opencode' && !!s?.dormant);
  $effect(() => {
    if (!key || !id || asleep) return;
    readAgents(key);
    if (!busy) return;
    const timer = setInterval(() => readAgents(key), 2000);
    return () => clearInterval(timer);
  });
  // Another tab's agent means nothing here.
  let last: string | undefined;
  $effect(() => {
    if (last !== undefined && last !== tab?.key) side.agent = null;
    last = tab?.key;
  });

  function arrows(e: KeyboardEvent) {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const at = tabs.findIndex((t) => t.id === current);
    side.tab = tabs[(at + step + tabs.length) % tabs.length].id;
    ((e.currentTarget as HTMLElement).children[(at + step + tabs.length) % tabs.length] as HTMLElement).focus();
  }
</script>

<header>
  <!-- svelte-ignore a11y_interactive_supports_focus (its tabs take the focus) -->
  <div class="tabs" role="tablist" aria-label="Sidebar" onkeydown={arrows}>
    {#each tabs as t (t.id)}
      <button role="tab" aria-selected={current === t.id} tabindex={current === t.id ? 0 : -1} class:on={current === t.id} onclick={() => (side.tab = t.id)}>{t.label}</button>
    {/each}
  </div>
  <button class="tool" onclick={() => side.close()} title="Close" aria-label="Close the sidebar"><Icon name="close" size={14} /></button>
</header>
<div
  class="body"
  role="tabpanel"
  aria-label={tabs.find((t) => t.id === current)?.label}
  style:--mono={appState.settings?.ui.codeFontFamily?.trim() || appState.settings?.terminal.fontFamily}
  style:--mono-size="{Math.max(11, (appState.settings?.terminal.fontSize ?? 13) - 1)}px"
  style:--chat-scale={(appState.settings?.ui.chatFontSize || 13) / 13}
>
  {#if current === 'preview' && viewer.shown}
    <Viewer shown={viewer.shown} />
  {:else if current === 'files'}
    <div class="pad">
      {#if project}
        {#key project}<ConfigSection {project} only />{/key}
      {:else}
        <p class="empty">This tab belongs to no project.</p>
      {/if}
    </div>
  {:else if !tab}
    <p class="empty">Nothing open.</p>
  {:else if current === 'changes'}
    <Changes {tab} {changes} />
  {:else if current === 'agents'}
    <Agents {tab} />
  {:else if current === 'tools'}
    <div class="pad">{#key tab.key}<Tools {tab} />{/key}</div>
  {:else}
    <div class="pad"><Overview {tab} {session} {changes} {onUsage} {onStorage} /></div>
  {/if}
</div>

<style>
  header {
    display: flex;
    flex: none;
    align-items: center;
    height: 34px;
    padding: 0 6px;
    border-bottom: 1px solid var(--border);
    background: var(--glass-chrome);
  }
  .tabs {
    display: flex;
    flex: 1;
    min-width: 0;
    align-self: stretch;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .tabs button {
    padding: 0 10px;
    border: none;
    border-bottom: 2px solid transparent;
    background: none;
    color: var(--fg-dim);
    font: inherit;
    font-size: calc(12px * var(--ui-scale, 1));
    white-space: nowrap;
    cursor: pointer;
  }
  .tabs button:hover {
    color: var(--fg-bright);
  }
  .tabs button.on {
    border-bottom-color: var(--accent);
    color: var(--fg-bright);
  }
  .tabs button:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent);
    outline-offset: -3px;
  }
  .tool {
    display: grid;
    width: 28px;
    height: 26px;
    flex: none;
    padding: 0;
    place-items: center;
    border: none;
    border-radius: calc(6px * var(--radius-scale, 1));
    background: transparent;
    color: var(--fg-dim);
    cursor: pointer;
  }
  .tool:hover {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  .body {
    display: flex;
    flex: 1;
    min-height: 0;
    flex-direction: column;
    color: var(--fg);
    font-size: calc(12px * var(--ui-scale, 1));
  }
  .pad {
    flex: 1;
    min-height: 0;
    padding: 16px;
    overflow-y: auto;
  }
  .empty {
    margin: 0;
    padding: 16px;
    color: var(--fg-dim);
  }
</style>
