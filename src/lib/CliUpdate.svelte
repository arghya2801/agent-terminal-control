<script lang="ts">
  import ConfirmDialog from './ConfirmDialog.svelte';
  import { AGENTS } from './agents';
  import { cliState, updateCli } from './clis.svelte';
  import { listTabs } from '../terminal/manager';
  import type { Cli } from '../types';

  /** Runs the CLI's own `update`, asking first when tabs may be running it. */
  let { cli }: { cli: Cli } = $props();
  let asking = $state(0);

  function start() {
    asking = listTabs().filter((t) => t.provider === cli.provider && !t.exited).length;
    if (!asking) void updateCli(cli.provider);
  }
</script>

<button class="btn" disabled={cliState.updating !== null} onclick={start}>{cliState.updating === cli.provider ? 'Updating…' : 'Update'}</button>
{#if asking}
  <ConfirmDialog
    danger={false}
    confirmLabel="Update"
    onConfirm={() => {
      asking = 0;
      void updateCli(cli.provider);
    }}
    onCancel={() => (asking = 0)}
  >
    Update <strong>{AGENTS[cli.provider].cli}</strong> to {cli.latest} with {asking} {asking === 1 ? 'tab' : 'tabs'} open? A running session can keep Windows from replacing the CLI, and stays on the old version until you reopen it.
  </ConfirmDialog>
{/if}

<style>
  .btn {
    padding: 2px 8px;
    border: 1px solid var(--border);
    border-radius: calc(5px * var(--radius-scale, 1));
    background: var(--bg-surface);
    color: var(--fg);
    font: inherit;
    font-size: calc(11px * var(--ui-scale, 1));
    cursor: pointer;
  }
  .btn:hover:not(:disabled) {
    border-color: var(--accent);
  }
  .btn:disabled {
    opacity: 0.6;
    cursor: default;
  }
</style>
