<script lang="ts">
  import { onMount } from 'svelte';
  import { enabledAgents, setAgent } from '../lib/agents';
  import CliUpdate from '../lib/CliUpdate.svelte';
  import { checkClis, CLI_DOCS, CLI_NAMES, cliState } from '../lib/clis.svelte';
  import { openUrl } from '../lib/ipc';
  import Page from '../lib/Page.svelte';
  import { appState, saveSettings, themeState } from '../lib/stores.svelte';
  import type { AgentProvider, Settings } from '../types';

  /** The few choices worth making before the first session (#363). Each applies at once. */
  let { onClose, onSettings }: { onClose: () => void; onSettings: () => void } = $props();

  const PROVIDERS: AgentProvider[] = ['claude', 'codex'];
  const on = $derived(enabledAgents(appState.settings));

  function change(edit: (s: Settings) => void) {
    if (!appState.settings) return;
    const next = structuredClone($state.snapshot(appState.settings)) as Settings;
    edit(next);
    void saveSettings(next);
  }

  onMount(() => {
    if (!appState.settings?.ui.setupSeen) change((s) => (s.ui.setupSeen = true));
    void checkClis();
  });
</script>

<Page title="Set up ATC" modal {onClose}>
  {#if appState.settings}
    {@const ui = appState.settings.ui}
    <h2>Agents</h2>
    <p class="muted">ATC runs the CLIs you have installed. One you turn off is left out of menus, limits and update checks; its past sessions stay listed.</p>
    {#each PROVIDERS as p (p)}
      {@const c = cliState.list.find((x) => x.provider === p)}
      <div class="agent">
        <label>
          <input type="checkbox" checked={on.includes(p)} disabled={on.length === 1 && on.includes(p)} onchange={(e) => { const use = e.currentTarget.checked; change((s) => setAgent(s, p, use)); }} />
          {CLI_NAMES[p]}
        </label>
        <span class="muted">
          {#if !c}{cliState.checking ? 'Checking…' : 'Not checked'}{:else if c.missing}Not installed{:else}{c.installed || 'Unknown version'}{c.outdated ? `, latest ${c.latest}` : c.latest && c.installed ? ', up to date' : ''}{/if}
        </span>
        {#if c?.missing}<button class="btn" onclick={() => void openUrl(CLI_DOCS[p])}>How to install</button>
        {:else if c?.outdated}<CliUpdate cli={c} />{/if}
      </div>
    {/each}
    {#if cliState.error}<p class="err" role="alert">{cliState.error}</p>{/if}
    <button class="btn" disabled={cliState.checking} onclick={() => void checkClis()}>{cliState.checking ? 'Checking…' : 'Check again'}</button>

    <h2>Preferences</h2>
    <div class="grid">
      <label for="su-view">Agent tabs open as</label>
      <div>
        <select id="su-view" value={ui.agentView} onchange={(e) => { const v = e.currentTarget.value as 'chat' | 'terminal'; change((s) => (s.ui.agentView = v)); }}>
          <option value="chat">Chat</option>
          <option value="terminal">Terminal, the CLI's own screen</option>
        </select>
      </div>
      <label for="su-theme">Theme</label>
      <div>
        <select id="su-theme" value={ui.theme} onchange={(e) => { const v = e.currentTarget.value; change((s) => (s.ui.theme = v)); }}>
          {#each themeState.themes as t (t.name)}<option value={t.name}>{t.name}</option>{/each}
        </select>
      </div>
      <label for="su-tabs">Restore tabs</label>
      <label class="check"><input id="su-tabs" type="checkbox" checked={ui.restoreTabs} onchange={(e) => { const v = e.currentTarget.checked; change((s) => (s.ui.restoreTabs = v)); }} /> <span class="muted">Reopen last time's tabs on launch</span></label>
      <label for="su-notify">Notifications</label>
      <label class="check"><input id="su-notify" type="checkbox" checked={ui.notifications} onchange={(e) => { const v = e.currentTarget.checked; change((s) => (s.ui.notifications = v)); }} /> <span class="muted">When a background session finishes or needs you</span></label>
    </div>

    <div class="done">
      <button class="btn" onclick={onSettings}>All settings</button>
      <button class="btn primary" onclick={onClose}>Done</button>
    </div>
  {/if}
</Page>

<style>
  .agent {
    display: flex;
    min-height: 30px;
    align-items: center;
    gap: 12px;
  }
  .agent label {
    display: flex;
    width: 140px;
    align-items: center;
    gap: 8px;
    color: var(--fg-bright);
  }
  .grid {
    display: grid;
    grid-template-columns: 180px minmax(0, 1fr);
    align-items: center;
    gap: 12px 16px;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  select {
    padding: 5px 8px;
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    background: var(--bg);
    color: var(--fg-bright);
    font: inherit;
  }
  .done {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 24px;
  }
  .done .primary {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--on-accent);
  }
</style>
