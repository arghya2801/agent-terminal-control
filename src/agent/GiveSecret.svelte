<script lang="ts">
  import { onMount } from 'svelte';
  import { secretGive, secretList } from '../lib/ipc';
  import type { TabKey } from '../types';
  import { secretFolder, secretNote } from './tools';

  /** Hands the agent a secret before it asks (#445). The message gets the file's path, never the value. */
  let { tabKey, onText, onClose }: { tabKey: TabKey; onText: (text: string) => void; onClose: () => void } = $props();

  let kept = $state<string[]>([]);
  let name = $state('');
  let value = $state('');
  let keep = $state(false);
  let error = $state('');
  const saved = $derived(kept.includes(name.trim()));
  const ready = $derived(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(name.trim()) && (!!value || saved));

  onMount(() => {
    const project = secretFolder(tabKey)?.toLowerCase();
    void secretList().then((l) => (kept = l.filter((s) => s.project.toLowerCase() === project).map((s) => s.name)), () => {});
  });

  async function give() {
    const project = secretFolder(tabKey);
    if (!ready || !project) return;
    try {
      const path = await secretGive(project, name.trim(), value, keep);
      onText(`${name.trim()}: ${secretNote(tabKey, path)}`);
      onClose();
    } catch (e) {
      error = String(e);
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions (Esc in its fields) -->
<form
  aria-label="Give the agent a secret"
  onsubmit={(e) => (e.preventDefault(), void give())}
  onkeydown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}
>
  <input {@attach (el) => el.focus()} list="{tabKey}-secrets" autocomplete="off" spellcheck="false" placeholder="Name, such as API_TOKEN" aria-label="Name" bind:value={name} />
  <datalist id="{tabKey}-secrets">{#each kept as k (k)}<option value={k}></option>{/each}</datalist>
  <textarea rows="1" autocomplete="off" spellcheck="false" placeholder={saved ? 'Kept for this project. Leave empty to use it' : 'Paste or type the value'} aria-label="Value" bind:value onkeydown={(e) => e.key === 'Enter' && !e.shiftKey && !e.isComposing && (e.preventDefault(), void give())}></textarea>
  <button class="primary" disabled={!ready}>Add to message</button>
  <button type="button" onclick={onClose}>Cancel</button>
  {#if value || !saved}<label><input type="checkbox" bind:checked={keep} />Keep for this project, encrypted for your Windows user</label>{/if}
  <p>{error || "The value goes to a file the agent's commands can read. The message gets only the file's path."}</p>
</form>

<style>
  form {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: calc(8px * var(--radius-scale, 1));
    background: var(--bg-surface);
    font-size: calc(13px * var(--chat-scale, 1));
  }
  input:not([type]),
  textarea {
    box-sizing: border-box;
    min-width: 0;
    height: 32px;
    padding: 6px 10px;
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    background: var(--bg);
    color: var(--fg-bright);
    font: inherit;
    line-height: 18px;
  }
  input:not([type]) {
    width: 200px;
  }
  textarea {
    flex: 1;
    min-width: 160px;
    resize: none;
    -webkit-text-security: disc;
  }
  input:focus-visible,
  textarea:focus-visible {
    border-color: var(--accent);
    outline: none;
  }
  button {
    height: 32px;
    padding: 0 12px;
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    background: var(--bg);
    color: var(--fg);
    font: inherit;
    cursor: pointer;
  }
  button.primary {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--on-accent);
  }
  button:disabled {
    opacity: 0.6;
    cursor: default;
  }
  label {
    display: flex;
    width: 100%;
    align-items: center;
    gap: 6px;
  }
  p {
    width: 100%;
    margin: 0;
    color: var(--fg-dim);
    font-size: calc(12px * var(--chat-scale, 1));
  }
</style>
