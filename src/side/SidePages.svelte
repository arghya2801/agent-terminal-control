<script lang="ts">
  import { agents, readAgents } from '../agent/agent.svelte';
  import Page from '../lib/Page.svelte';
  import Viewer from '../lib/Viewer.svelte';
  import type { GitChanges } from '../lib/ipc';
  import { appState } from '../lib/stores.svelte';
  import { side, viewer } from '../lib/viewed.svelte';
  import Agents from './Agents.svelte';
  import Changes from './Changes.svelte';
  import type { TabSummary } from '../types';

  /** The pages about the focused tab that cover its chat: its changes, its subagents, and
   *  an enlarged preview above either. */
  let { tab, changes }: { tab: TabSummary | null; changes?: GitChanges | null } = $props();

  const s = $derived(tab ? agents[tab.key] : undefined);
  // The list comes from transcripts on disk, so it is read when the session or its state
  // changes, and on a timer only while something runs.
  const key = $derived(tab?.key);
  const id = $derived(s?.sessionId);
  const busy = $derived(!!s && (s.working || s.background.length > 0));
  const wanted = $derived(side.open || side.page === 'agents');
  $effect(() => {
    const of = key;
    if (!of || !id || !wanted) return;
    readAgents(of);
    if (!busy) return;
    const timer = setInterval(() => readAgents(of), 2000);
    return () => clearInterval(timer);
  });
</script>

{#snippet pane(title: string, onClose: () => void, body: 'changes' | 'agents' | 'preview')}
  <Page {title} fill {onClose}>
    <div
      class="pane"
      style:--mono={appState.settings?.ui.codeFontFamily?.trim() || appState.settings?.terminal.fontFamily}
      style:--mono-size="{Math.max(11, (appState.settings?.terminal.fontSize ?? 13) - 1)}px"
      style:--chat-scale={(appState.settings?.ui.chatFontSize || 13) / 13}
    >
      {#if body === 'preview'}
        {#if viewer.shown}<Viewer shown={viewer.shown} onShow={(v) => (viewer.shown = v)} />{/if}
      {:else if tab}
        {#if body === 'changes'}<Changes {tab} {changes} />{:else}<Agents {tab} />{/if}
      {/if}
    </div>
  </Page>
{/snippet}

{#if tab && side.page === 'changes'}{@render pane('Changes', () => (side.page = null), 'changes')}{/if}
{#if tab && side.page === 'agents'}{@render pane('Subagents', () => (side.page = null), 'agents')}{/if}
{#if viewer.shown}{@render pane('Preview', () => (viewer.shown = null), 'preview')}{/if}

<style>
  .pane {
    display: flex;
    flex: 1;
    min-height: 0;
    flex-direction: column;
    color: var(--fg);
    font-size: calc(12px * var(--ui-scale, 1));
  }
</style>
