<script lang="ts">
  import Icon from '../lib/Icon.svelte';
  import type { GitChanges } from '../lib/ipc';
  import { side } from '../lib/viewed.svelte';
  import Overview from './Overview.svelte';
  import type { TabSummary } from '../types';

  /** The column right of the chat. It follows the focused tab (#361). */
  let { tab, session, changes, copied, onCopySession, onUsage, onStorage, onFiles }: {
    tab: TabSummary | null;
    session: string | null;
    changes?: GitChanges | null;
    /** The session id was just copied. */
    copied: boolean;
    onCopySession: () => void;
    onUsage: () => void;
    onStorage: () => void;
    /** Opens the project's instructions. Missing when the tab has no folder. */
    onFiles?: () => void;
  } = $props();
</script>

<header>
  <h1>Overview</h1>
  <button class="tool" onclick={() => (side.open = false)} title="Close" aria-label="Close the overview"><Icon name="close" size={14} /></button>
</header>
<div class="body">
  {#if tab}<Overview {tab} {session} {changes} {copied} {onCopySession} {onUsage} {onStorage} {onFiles} />{:else}<p>Nothing open.</p>{/if}
</div>

<style>
  header {
    display: flex;
    flex: none;
    align-items: center;
    height: 34px;
    padding: 0 6px 0 16px;
    border-bottom: 1px solid var(--border);
    background: var(--glass-chrome);
  }
  h1 {
    flex: 1;
    margin: 0;
    color: var(--fg-bright);
    font-size: calc(12px * var(--ui-scale, 1));
    font-weight: 600;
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
    flex: 1;
    min-height: 0;
    padding: 10px;
    overflow-y: auto;
    color: var(--fg);
    font-size: calc(12px * var(--ui-scale, 1));
  }
  p {
    margin: 0;
    color: var(--fg-dim);
  }
</style>
