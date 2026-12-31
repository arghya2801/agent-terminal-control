<script lang="ts">
  import { onMount } from 'svelte';
  import { edited, FIELDS, read, type Field, type Json } from '../lib/claudeSettings';
  import { configFiles, createConfigFile, readTextFile, writeTextFile } from '../lib/ipc';
  import { loadClaudeSettings } from '../lib/limits.svelte';

  // Claude Code's own settings.json, not ATC's: each change is written at once, over what the
  // file holds then, so an edit made elsewhere meanwhile is kept.
  let path = $state('');
  let exists = true;
  let values = $state<Json>({});
  let error = $state('');

  async function load() {
    try {
      const f = (await configFiles('')).find((c) => c.label === 'Claude settings');
      if (!f) return;
      path = f.path;
      exists = f.exists;
      values = exists ? JSON.parse((await readTextFile(path)).trim() || '{}') : {};
      error = '';
    } catch (e) {
      error = `Can't read Claude's settings: ${e instanceof Error ? e.message : e}`;
    }
  }
  onMount(() => void load());

  async function set(f: Field, value: unknown) {
    try {
      if (!exists) await createConfigFile(path);
      exists = true;
      await writeTextFile(path, edited(await readTextFile(path), f.path, value));
    } catch (e) {
      error = `Can't save: ${e instanceof Error ? e.message : e}`;
      return;
    }
    await load();
    void loadClaudeSettings();
  }
  function setNumber(f: Field, input: HTMLInputElement) {
    if (input.value === '') return void set(f, undefined);
    if (!input.checkValidity()) return void input.reportValidity();
    void set(f, input.valueAsNumber);
  }
</script>

<p class="muted">Saved in Claude Code's own settings file, so they apply to Claude everywhere, from its next session. <span title={path}>{path}</span></p>
{#if error}<p class="err">{error}</p>{/if}
<div class="fields">
  {#each FIELDS as f (f.path)}
    {@const v = read(values, f.path)}
    {@const id = `cs-${f.path}`}
    <label for={id}>{f.label}</label>
    <div>
      {#if f.kind === 'switch' || f.kind === 'choice'}
        {@const choices = f.kind === 'switch' ? [['true', 'On'], ['false', 'Off']] : f.choices!}
        <select {id} value={v === undefined ? '' : String(v)} onchange={(e) => set(f, e.currentTarget.value === '' ? undefined : f.kind === 'switch' ? e.currentTarget.value === 'true' : e.currentTarget.value)}>
          <option value="">Default{f.unset ? ` (${f.unset})` : ''}</option>
          {#each choices as [value, label] (value)}<option {value}>{label}</option>{/each}
          <!-- A value set by hand that the list lacks. -->
          {#if v !== undefined && !choices.some(([c]) => c === String(v))}<option value={String(v)}>{v === 'custom' ? 'Custom' : String(v)}</option>{/if}
        </select>
      {:else if f.kind === 'number'}
        <input {id} type="number" min={f.min} step="1" placeholder={f.unset ?? 'Default'} value={typeof v === 'number' ? v : ''} onchange={(e) => setNumber(f, e.currentTarget)} />
      {:else}
        <input {id} placeholder="Default" value={typeof v === 'string' ? v : ''} onchange={(e) => set(f, e.currentTarget.value.trim() || undefined)} />
      {/if}
      <span class="muted">{f.hint}</span>
    </div>
  {/each}
</div>

<style>
  .fields {
    display: grid;
    grid-template-columns: 170px 1fr;
    align-items: center;
    gap: 8px 14px;
  }
  .fields > div {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .err {
    color: var(--danger);
  }
</style>
