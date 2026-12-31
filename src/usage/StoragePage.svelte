<script lang="ts">
  import { onMount } from 'svelte';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import ConfirmDialog from '../lib/ConfirmDialog.svelte';
  import Icon from '../lib/Icon.svelte';
  import Page from '../lib/Page.svelte';
  import { formatBytes, relativeTime } from '../lib/format';
  import { openInExplorer, storageDelete, storageFolder, storageRoots, storageScan, storageSuggested, type StorageEntry } from '../lib/ipc';
  import { appState } from '../lib/stores.svelte';

  /** What ATC and the agents keep on disk, to delete (#436). `openIds`: the sessions open in tabs. */
  let { openIds, onClose }: { openIds: string[]; onClose: () => void } = $props();

  const DAY = 86_400_000;
  /** Rows shown of a folder before "Show all". */
  const FIRST = 50;

  let roots = $state<StorageEntry[]>([]);
  const folders = new SvelteMap<string, StorageEntry[]>();
  const errors = new SvelteMap<string, string>();
  const open = new SvelteSet<string>();
  const whole = new SvelteSet<string>();
  const picked = new SvelteMap<string, StorageEntry>();
  let busy = $state('');
  let status = $state('');
  /** The sizes shown are from an earlier scan, and a new one runs. */
  let updating = $state(false);
  let failed = $state<{ path: string; error: string }[]>([]);
  let asking = $state(false);
  let forGood = $state(false);

  const inside = (path: string, folder: string) => path.toLowerCase().startsWith(folder.toLowerCase() + '\\');
  const sum = (list: Iterable<StorageEntry>) => [...list].reduce((n, e) => n + e.size, 0);
  const size = $derived(sum(picked.values()));
  const recent = $derived([...picked.values()].filter((e) => Date.now() - e.modified < DAY).length);
  const chats = $derived([...picked.values()].filter((e) => e.kind === 'chats').length);
  const yours = $derived([...picked.values()].filter((e) => e.kind === 'yours'));

  async function load(path: string) {
    try {
      const list = await storageFolder(path);
      folders.set(path, list);
      for (const e of list) if (picked.has(e.path)) picked.set(e.path, e);
      errors.delete(path);
    } catch (e) {
      folders.delete(path);
      errors.set(path, String(e));
    }
  }
  const loadAll = () => Promise.all([...new Set([...roots.map((r) => r.path), ...folders.keys()])].map(load));
  async function refresh(force: boolean) {
    updating = true;
    status = '';
    await storageScan(force).catch((e) => (status = String(e)));
    await loadAll();
    updating = false;
  }
  onMount(async () => {
    busy = 'Measuring…';
    roots = await storageRoots().catch(() => []);
    await loadAll();
    busy = '';
    await refresh(false);
  });

  async function toggle(e: StorageEntry) {
    if (open.delete(e.path)) return;
    open.add(e.path);
    if (!folders.has(e.path)) await load(e.path);
  }
  function pick(e: StorageEntry) {
    if (picked.delete(e.path)) return;
    for (const path of [...picked.keys()]) if (inside(path, e.path)) picked.delete(path);
    picked.set(e.path, e);
  }
  async function suggest() {
    busy = 'Looking…';
    status = '';
    const found = await storageSuggested().catch(() => []);
    picked.clear();
    for (const e of found) if (!isOpen(e)) picked.set(e.path, e);
    if (!picked.size) status = 'Nothing to clean up.';
    busy = '';
  }
  async function remove() {
    asking = false;
    const paths = [...picked.keys()];
    const total = size;
    busy = forGood ? 'Deleting…' : 'Moving to the Recycle Bin…';
    failed = await storageDelete(paths, forGood).catch((e) => [{ path: '', error: String(e) }]);
    picked.clear();
    if (!failed.length) status = forGood ? `Freed ${formatBytes(total)}.` : `Moved ${formatBytes(total)} to the Recycle Bin. Empty it to free the space.`;
    else status = '';
    busy = 'Measuring…';
    for (const p of paths) open.delete(p);
    await Promise.all([...folders.keys()].map((f) => {
      if (paths.some((p) => f === p || inside(f, p))) return void folders.delete(f);
      if (paths.some((p) => inside(p, f))) return load(f);
    }));
    busy = '';
  }

  const isOpen = (e: StorageEntry) => openIds.some((id) => e.name.includes(id));
  const titles = $derived(new Map(appState.index.projects.flatMap((p) => p.sessions.map((s) => [s.id, s.label] as const))));
  /** The chat a file or folder is named after. */
  const titleOf = (name: string) => titles.get(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/.exec(name)?.[0] ?? '') ?? '';
  const KINDS: Record<string, string> = { safe: 'Safe to delete', temp: 'Temporary', chats: 'Chats', yours: '' };
</script>

{#snippet label(name: string, title: string)}
  <span class="text">{title || name}</span>{#if title}<span class="muted id">{name.slice(0, 8)}</span>{/if}
{/snippet}

{#snippet row(e: StorageEntry, depth: number, largest: number)}
  {@const above = [...picked.keys()].some((p) => inside(e.path, p))}
  {@const used = isOpen(e)}
  {@const title = titleOf(e.name)}
  <div class="row" class:picked={above || picked.has(e.path)} style:padding-left="{depth * 18}px">
    <input
      class:none={!e.kind}
      type="checkbox"
      aria-label="Select {title || e.name}"
      checked={above || picked.has(e.path)}
      disabled={!!busy || above || used || !e.kind}
      title={used ? 'Open in a tab' : undefined}
      onchange={() => pick(e)}
    />
    {#if e.dir}
      <button class="name" aria-expanded={open.has(e.path)} onclick={() => void toggle(e)} title={e.path}>
        <Icon name={open.has(e.path) ? 'chevronDown' : 'chevron'} size={11} />{@render label(e.name, title)}
      </button>
    {:else}
      <span class="name" title={e.path}><Icon name="file" size={12} />{@render label(e.name, title)}</span>
    {/if}
    <span class="muted note">{used ? 'Open in a tab' : e.note || KINDS[e.kind] || ''}</span>
    <span class="muted age" title={e.modified ? `Last changed ${new Date(e.modified).toLocaleString()}` : undefined}>{relativeTime(e.modified)}</span>
    <span class="bar"><span style:width="{largest ? (e.size / largest) * 100 : 0}%"></span></span>
    <span class="size" title="{e.files.toLocaleString()} {e.files === 1 ? 'file' : 'files'}">{formatBytes(e.size)}</span>
  </div>
  {#if e.dir && open.has(e.path)}{@render list(e.path, depth + 1)}{/if}
{/snippet}

{#snippet list(path: string, depth: number)}
  {@const entries = folders.get(path)}
  {#if errors.has(path)}
    <p class="err">{errors.get(path)}</p>
  {:else if !entries}
    <p class="muted" style:padding-left="{depth * 18 + 26}px">Measuring…</p>
  {:else}
    {#each whole.has(path) ? entries : entries.slice(0, FIRST) as e (e.path)}{@render row(e, depth, entries[0].size)}{/each}
    {#if entries.length > FIRST && !whole.has(path)}
      <button class="btn more" style:margin-left="{depth * 18 + 26}px" onclick={() => whole.add(path)}>Show {entries.length - FIRST} smaller ones ({formatBytes(sum(entries.slice(FIRST)))})</button>
    {/if}
    {#if !entries.length}<p class="muted" style:padding-left="{depth * 18 + 26}px">Empty.</p>{/if}
  {/if}
{/snippet}

<Page title="Free disk space" {onClose}>
  <div class="storage">
    <p class="muted intro">What ATC and the agents keep on disk, largest first. Rows without a checkbox are still needed.</p>
    <div class="tools">
      <button class="btn" disabled={!!busy} onclick={() => void suggest()} title="Caches, old logs and installers, older Codex versions, and temporary files unchanged for a week">Select what is safe to delete</button>
      <button class="btn" disabled={!!busy || updating} onclick={() => void refresh(true)}>Refresh</button>
      <span class="muted" role="status">{busy || (updating ? 'Updating sizes…' : status)}</span>
    </div>
    {#if failed.length}
      <div class="err" role="alert">
        <p>Not deleted:</p>
        <ul>{#each failed as f (f.path)}<li>{f.path}{f.path ? ': ' : ''}{f.error}</li>{/each}</ul>
      </div>
    {/if}

    {#each roots as r (r.path)}
      <div class="root">
        <h3>{r.name}</h3>
        <button class="path muted" onclick={() => void openInExplorer(r.path)} title="Open in Explorer">{r.path}</button>
        <span class="size">{folders.has(r.path) ? formatBytes(sum(folders.get(r.path)!)) : ''}</span>
      </div>
      {@render list(r.path, 0)}
    {/each}

    {#if picked.size}
      <div class="foot">
        <span><strong>{formatBytes(size)}</strong> in {picked.size} {picked.size === 1 ? 'item' : 'items'}</span>
        <button class="btn" onclick={() => picked.clear()}>Clear selection</button>
        <button class="btn danger" disabled={!!busy} onclick={() => (asking = true)}>Delete…</button>
      </div>
    {/if}
  </div>
</Page>

{#if asking}
  <ConfirmDialog confirmLabel={forGood ? 'Delete for good' : 'Move to Recycle Bin'} onConfirm={() => void remove()} onCancel={() => (asking = false)}>
    <p class="ask">Delete <strong>{formatBytes(size)}</strong> in {picked.size} {picked.size === 1 ? 'item' : 'items'}?</p>
    <details class="ask"><summary>Show them</summary><ul>{#each picked.values() as e (e.path)}<li>{e.path}</li>{/each}</ul></details>
    {#if chats}<p class="ask">This deletes conversations. They can no longer be opened or resumed.</p>{/if}
    {#if yours.length}<p class="ask">Not made again: {[...new Set(yours.map((e) => e.note || e.name))].join('; ')}.</p>{/if}
    {#if recent}<p class="ask warn">{recent} {recent === 1 ? 'item' : 'items'} changed within the last day. A running session may still use {recent === 1 ? 'it' : 'them'}.</p>{/if}
    <label class="ask good"><input type="checkbox" bind:checked={forGood} /> Delete for good. The Recycle Bin frees no space until you empty it.</label>
  </ConfirmDialog>
{/if}

<style>
  .storage {
    container-type: inline-size;
    font-size: calc(12px * var(--ui-scale, 1));
  }
  .intro {
    margin: 12px 0;
  }
  .tools {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .root {
    display: flex;
    align-items: baseline;
    gap: 10px;
    margin-top: 22px;
    padding-bottom: 5px;
    border-bottom: 1px solid var(--border);
  }
  h3 {
    flex: none;
    margin: 0;
    color: var(--fg-bright);
    font-size: calc(13px * var(--ui-scale, 1));
    font-weight: 600;
  }
  .path {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    padding: 0;
    border: 0;
    background: none;
    cursor: pointer;
    font: inherit;
    text-align: left;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .path:hover {
    color: var(--fg);
    text-decoration: underline;
  }
  .row {
    display: flex;
    min-height: 26px;
    align-items: center;
    gap: 10px;
  }
  .row:hover,
  .row.picked {
    background: var(--bg-hover);
  }
  .row input {
    flex: none;
    width: 14px;
    margin: 0;
  }
  .row .none {
    visibility: hidden;
  }
  .name {
    display: flex;
    flex: 1;
    min-width: 0;
    align-items: center;
    gap: 7px;
    padding: 3px 0;
    border: 0;
    background: none;
    color: var(--fg);
    font: inherit;
    text-align: left;
  }
  button.name {
    cursor: pointer;
  }
  .text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .note {
    flex: none;
    max-width: 40%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .age {
    flex: none;
    width: 30px;
    text-align: right;
  }
  .bar {
    flex: none;
    width: 70px;
    height: 5px;
    overflow: hidden;
    border-radius: 3px;
    background: var(--bg-surface);
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--accent);
  }
  .size {
    flex: none;
    width: 62px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .more {
    margin-block: 4px;
  }
  .foot {
    position: sticky;
    bottom: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 14px;
    padding: 10px 0;
    border-top: 1px solid var(--border);
    background: var(--bg);
  }
  .foot > span {
    flex: 1;
  }
  .id {
    flex: none;
  }
  .foot .danger {
    color: var(--danger);
  }
  ul {
    margin: 0;
    padding-left: 18px;
    overflow-wrap: anywhere;
  }
  .ask {
    margin: 0 0 8px;
  }
  details ul {
    max-height: 180px;
    margin-top: 6px;
    overflow: auto;
    font-size: calc(11px * var(--ui-scale, 1));
  }
  summary {
    cursor: pointer;
  }
  .warn {
    color: var(--warning, var(--fg-bright));
  }
  .good {
    display: flex;
    align-items: baseline;
    gap: 7px;
  }
  @container (max-width: 560px) {
    .note,
    .bar {
      display: none;
    }
  }
</style>
