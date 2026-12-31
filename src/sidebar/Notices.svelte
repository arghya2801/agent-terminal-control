<script lang="ts">
  import CliUpdate from '../lib/CliUpdate.svelte';
  import Icon from '../lib/Icon.svelte';
  import { CLI_DOCS, CLI_NAMES, cliNotices, cliState, dismissCli } from '../lib/clis.svelte';
  import { setAgent } from '../lib/agents';
  import { openUrl } from '../lib/ipc';
  import { appState, saveSettings } from '../lib/stores.svelte';
  import type { AgentProvider, Settings } from '../types';

  let { onSetup }: { onSetup: () => void } = $props();

  function change(edit: (s: Settings) => void) {
    const next = structuredClone($state.snapshot(appState.settings)) as Settings;
    edit(next);
    void saveSettings(next);
  }
  const turnOff = (p: AgentProvider) => change((s) => setAgent(s, p, false));
</script>

{#if appState.settings?.ui.setupSeen === false}
  <div class="notice" role="status">
    <div class="text">
      Go through the main settings in a short <button class="link" onclick={onSetup}>setup</button>? It stays in Settings &gt; General.
    </div>
    <button class="dismiss" onclick={() => change((s) => (s.ui.setupSeen = true))} title="Dismiss" aria-label="Dismiss"><Icon name="close" size={12} /></button>
  </div>
{/if}
{#each cliNotices() as c (c.provider)}
  <div class="notice" role="status">
    <div class="text">
      {#if c.missing}
        <strong>{CLI_NAMES[c.provider]}</strong> is not installed.
        <button class="link" onclick={() => void openUrl(CLI_DOCS[c.provider])}>How to install</button> or
        <button class="link" onclick={() => turnOff(c.provider)}>turn it off</button>
      {:else}
        <strong>{CLI_NAMES[c.provider]}</strong> {c.installed} is out of date. The latest is {c.latest}.
        <CliUpdate cli={c} />
      {/if}
    </div>
    <button class="dismiss" onclick={() => dismissCli(c)} title="Dismiss" aria-label="Dismiss"><Icon name="close" size={12} /></button>
  </div>
{/each}
{#if appState.settingsError}
  <div class="notice" role="alert">
    <div class="text error">{appState.settingsError}</div>
    <button class="dismiss" onclick={() => (appState.settingsError = '')} title="Dismiss" aria-label="Dismiss"><Icon name="close" size={12} /></button>
  </div>
{/if}
{#if cliState.error}
  <div class="notice" role="alert">
    <div class="text error">{cliState.error}</div>
    <button class="dismiss" onclick={() => (cliState.error = '')} title="Dismiss" aria-label="Dismiss"><Icon name="close" size={12} /></button>
  </div>
{/if}

<style>
  .notice {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 8px 6px 8px 10px;
    border-top: 1px solid var(--border);
    color: var(--fg-dim);
    font-size: calc(12px * var(--ui-scale, 1));
    line-height: 1.4;
  }
  .text {
    flex: 1;
    min-width: 0;
  }
  .error {
    max-height: 9em;
    overflow-y: auto;
    color: var(--danger);
    overflow-wrap: anywhere;
    user-select: text;
  }
  strong {
    color: var(--fg-bright);
    font-weight: 600;
  }
  .link {
    padding: 0;
    border: none;
    background: none;
    color: var(--accent);
    font: inherit;
    cursor: pointer;
  }
  .link:hover {
    text-decoration: underline;
  }
  .dismiss {
    display: grid;
    padding: 2px;
    border: none;
    border-radius: calc(4px * var(--radius-scale, 1));
    background: transparent;
    color: var(--fg-faint);
    cursor: pointer;
  }
  .dismiss:hover {
    background: var(--bg-hover);
  }
</style>
