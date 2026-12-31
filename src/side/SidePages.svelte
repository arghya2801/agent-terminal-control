<script lang="ts">
  import { agents, readAgents } from '../agent/agent.svelte';
  import Page from '../lib/Page.svelte';
  import Viewer from '../lib/Viewer.svelte';
  import type { GitChanges } from '../lib/ipc';
  import { appState } from '../lib/stores.svelte';
  import { side, viewer } from '../lib/viewed.svelte';
  import Agents from './Agents.svelte';
  import Changes from './Changes.svelte';
  import Tools from './Tools.svelte';
  import type { TabSummary } from '../types';

  /** The pages about the focused tab that cover its chat: its changes, its subagents,
   *  OpenCode's tools, and an enlarged preview above any of them. */
  let { tab, changes }: { tab: TabSummary | null; changes?: GitChanges | null } = $props();

  const s = $derived(tab ? agents[tab.key] : undefined);
  // The list comes from transcripts on disk, so it is read when the session or its state
  // changes, and on a timer only while something runs.
  const key = $derived(tab?.key);
  const id = $derived(s?.sessionId);
  const busy = $derived(!!s && (s.working || s.background.length > 0));
  // Reading them would wake an OpenCode chat, and its server.
  const asleep = $derived(tab?.provider === 'opencode' && !!s?.dormant);
  const wanted = $derived(side.open || side.page === 'agents');
  $effect(() => {
    const of = key;
    if (!of || !id || !wanted || asleep) return;
    readAgents(of);
    if (!busy) return;
    const timer = setInterval(() => readAgents(of), 2000);
    return () => clearInterval(timer);
  });
</script>

{#snippet pane(title: string, onClose: () => void, body: 'changes' | 'agents' | 'tools' | 'preview')}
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
        {#if body === 'changes'}<Changes {tab} {changes} />{:else if body === 'tools'}<div class="column">{#key tab.key}<Tools {tab} />{/key}</div>{:else}<Agents {tab} />{/if}
      {/if}
    </div>
  </Page>
{/snippet}

{#if tab && side.page === 'changes'}{@render pane('Changes', () => (side.page = null), 'changes')}{/if}
{#if tab && side.page === 'agents'}{@render pane('Subagents', () => (side.page = null), 'agents')}{/if}
{#if tab?.provider === 'opencode' && side.page === 'tools'}{@render pane('Tools', () => (side.page = null), 'tools')}{/if}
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
  .column {
    box-sizing: border-box;
    width: min(760px, 100%);
    height: 100%;
    margin: 0 auto;
    padding: 16px 20px;
    overflow-y: auto;
  }
</style>
