<script lang="ts">
  import { onMount } from 'svelte';
  import { secretList, secretRemove, secretSave } from '../lib/ipc';

  type Secret = Awaited<ReturnType<typeof secretList>>[number];
  let list = $state<Secret[] | null>(null);
  let editing = $state<string | null>(null);
  let removing = $state<string | null>(null);
  let value = $state('');
  let error = $state('');

  const id = (s: Secret) => `${s.project}\n${s.name}`;
  const byProject = (a: Secret, b: Secret) => a.project.localeCompare(b.project) || a.name.localeCompare(b.name);

  async function run(change?: () => Promise<void>) {
    error = '';
    try {
      await change?.();
      editing = removing = null;
      value = '';
      list = (await secretList()).sort(byProject);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  onMount(() => void run());
</script>

<div class="secrets">
  <p class="muted hint">An agent that needs a token or password asks for it in a card. The value goes to a file it can use in commands, so it stays out of the chat. You can also give one first, with the key button under the message box. Tick Keep for this project and it is listed here, encrypted for your Windows user in <code>secrets.dat</code>. ATC never shows a value. Replacing one also changes the file an agent already has.</p>
  {#each list ?? [] as s (id(s))}
    <div class="row">
      <code class="name" title={s.name}>{s.name}</code>
      <span class="muted name" title={s.project}>{s.project.split(/[\\/]/).filter(Boolean).pop()}</span>
      {#if editing === id(s)}
        <form onsubmit={(e) => (e.preventDefault(), value && void run(() => secretSave(s.project, s.name, value)))}>
          <textarea class="hidden" rows="1" {@attach (el) => el.focus()} autocomplete="off" spellcheck="false" placeholder="New value" aria-label="New value of {s.name}" bind:value></textarea>
          <button class="btn primary" disabled={!value}>Save</button>
          <button type="button" class="btn" onclick={() => ((editing = null), (value = ''))}>Cancel</button>
        </form>
      {:else}
        <span class="acts">
          <button class="btn" onclick={() => ((editing = id(s)), (value = ''))}>Replace</button>
          <button class="btn" onclick={() => (removing === id(s) ? void run(() => secretRemove(s.project, s.name)) : (removing = id(s)))}>{removing === id(s) ? 'Delete?' : 'Delete'}</button>
        </span>
      {/if}
    </div>
  {:else}
    {#if list}<p class="muted">No secrets kept.</p>{/if}
  {/each}
  {#if error}<p class="err">{error}</p>{/if}
</div>

<style>
  .secrets {
    display: grid;
    gap: 8px;
  }
  .row {
    display: grid;
    grid-template-columns: minmax(80px, 200px) minmax(60px, 160px) minmax(0, 1fr);
    align-items: center;
    gap: 10px;
    font-size: calc(12px * var(--ui-scale, 1));
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  code.name {
    justify-self: start;
    max-width: 100%;
    box-sizing: border-box;
  }
  form,
  .acts {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
  }
  .hidden {
    flex: 1;
    min-width: 0;
    resize: none;
    font: inherit;
    -webkit-text-security: disc;
  }
  .hint {
    margin: 0;
    font-size: calc(11px * var(--ui-scale, 1));
  }
  code {
    padding: 0 3px;
    border-radius: calc(3px * var(--radius-scale, 1));
    background: var(--bg-chrome);
  }
</style>
