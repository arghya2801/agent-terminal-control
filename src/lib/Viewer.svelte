<script lang="ts">
  import { untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import { openPath, openUrl, viewFile } from './ipc';
  import { localPath } from './links';
  import { parseCsv, sandboxed, usesWeb } from './preview';
  import { appState } from './stores.svelte';
  import { viewable, viewer, type Viewed } from './viewed.svelte';

  /** `inline`: a card in the chat, as tall as what it shows, up to a limit. */
  let { shown, inline = false, onShow }: { shown: Viewed; inline?: boolean; onShow: (v: Viewed | null) => void } = $props();

  const path = $derived('path' in shown ? shown.path : null);
  const title = $derived('path' in shown ? shown.path.split('\\').pop()! : shown.title);
  let loaded = $state.raw<{ kind: string; text: string; modified: number } | null>(null);
  let error = $state('');
  let online = $state(false);
  let actual = $state(false);
  let rowsShown = $state(500);
  let frame = $state<HTMLIFrameElement>();
  let height = $state(320);

  const kind = $derived('path' in shown ? loaded?.kind : shown.kind);
  const text = $derived('path' in shown ? (loaded?.text ?? '') : shown.text);
  const rows = $derived(kind === 'csv' ? parseCsv(text) : []);
  const columns = $derived(rows.reduce((n, r) => Math.max(n, r.length), 0));
  const page = $derived(kind === 'html' ? sandboxed(text, online) : '');

  async function load(p: string, again = false) {
    try {
      const v = await viewFile(p, again ? 0 : (loaded?.modified ?? 0));
      if (p !== path) return;
      if (v.text || !loaded) loaded = v;
      error = '';
    } catch (e) {
      if (p === path) error = e instanceof Error ? e.message : String(e);
    }
  }
  // Follows the file while it is shown, so a page an agent is working on stays current.
  $effect(() => {
    const p = path;
    loaded = null;
    error = '';
    online = false;
    actual = false;
    rowsShown = 500;
    if (!p) return;
    untrack(() => void load(p));
    const timer = setInterval(() => void load(p), 2000);
    return () => clearInterval(timer);
  });

  /** A link clicked in the page. A script can send one too, so only right after a real click. */
  function onMessage(e: MessageEvent) {
    if (!frame || e.source !== frame.contentWindow) return;
    if (Number.isFinite(e.data?.atcHeight)) height = Math.min(640, Math.max(80, e.data.atcHeight));
    const href = e.data?.atcLink;
    if (typeof href !== 'string' || !navigator.userActivation.isActive) return;
    if (/^https?:/i.test(href)) return void openUrl(href).catch((err) => (appState.error = String(err)));
    const to = path && localPath(href.replace(/[?#].*$/, ''), path.replace(/\\[^\\]*$/, ''));
    if (to && viewable(to)) onShow({ path: to });
  }
</script>

<svelte:window onmessage={onMessage} />

<div class="viewer" class:inline>
<header>
  <span class="name" title={path ?? undefined}>{title}</span>
  {#if path}
    <button class="tool" onclick={() => load(path, true)} title="Reload" aria-label="Reload"><Icon name="refresh" size={14} /></button>
    <button class="tool" onclick={() => openPath(path).catch((e) => (appState.error = String(e)))} title="Open in its own app" aria-label="Open in its own app"><Icon name="globe" size={14} /></button>
  {/if}
  {#if inline}
    <button class="tool" onclick={() => (viewer.shown = shown)} title="Enlarge" aria-label="Enlarge {title}"><Icon name="expand" size={14} /></button>
    <button class="tool" onclick={() => onShow(null)} title="Close" aria-label="Close the preview"><Icon name="close" size={14} /></button>
  {/if}
</header>
{#if error}
  <p class="note err">{error}</p>
{:else if kind === 'html'}
  {#if !online && usesWeb(text)}
    <p class="note">This page loads files from the web, which is off. <button class="btn" onclick={() => (online = true)}>Load them</button></p>
  {/if}
  <!-- Keyed: a new policy needs a new document. -->
  {#key page}<iframe bind:this={frame} {title} sandbox="allow-scripts" srcdoc={page} style:height={inline ? `${height}px` : undefined}></iframe>{/key}
{:else if kind === 'image'}
  <button class="image" class:actual onclick={() => (actual = !actual)} title={actual ? 'Fit' : 'Show at its own size'}><img src={text} alt={title} /></button>
{:else if kind === 'csv'}
  <div class="table">
    <table>
      <thead><tr>{#each { length: columns } as _, i}<th>{rows[0]?.[i] ?? ''}</th>{/each}</tr></thead>
      <tbody>
        {#each rows.slice(1, rowsShown + 1) as r}
          <tr>{#each { length: columns } as _, i}<td class:num={/^\s*[-+]?[\d.,]*\d%?\s*$/.test(r[i] ?? '')}>{r[i] ?? ''}</td>{/each}</tr>
        {/each}
      </tbody>
    </table>
  </div>
  <p class="note foot">
    {(rows.length - 1).toLocaleString()} rows
    {#if rows.length - 1 > rowsShown}<button class="btn" onclick={() => (rowsShown += 2000)}>Showing the first {rowsShown.toLocaleString()}. Show more</button>{/if}
  </p>
{/if}
</div>

<style>
  .viewer {
    display: flex;
    flex: 1;
    min-width: 0;
    min-height: 0;
    flex-direction: column;
  }
  .viewer.inline {
    max-height: 680px;
    margin: 6px 0 10px;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: calc(10px * var(--radius-scale, 1));
  }
  .inline iframe {
    flex: none;
  }
  header {
    display: flex;
    flex: none;
    align-items: center;
    gap: 2px;
    height: 34px;
    padding: 0 6px 0 12px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-chrome);
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--fg-bright);
    font-size: calc(12px * var(--ui-scale, 1));
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tool {
    display: grid;
    width: 28px;
    height: 26px;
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
  .note {
    flex: none;
    margin: 0;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border);
    color: var(--fg-dim);
    font-size: calc(12px * var(--ui-scale, 1));
    overflow-wrap: anywhere;
  }
  .foot {
    border-top: 1px solid var(--border);
    border-bottom: none;
  }
  .err {
    color: var(--danger);
  }
  .btn {
    margin-left: 6px;
    padding: 3px 10px;
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    background: var(--bg-surface);
    color: var(--fg);
    font: inherit;
    cursor: pointer;
  }
  .btn:hover {
    background: var(--bg-hover);
  }
  iframe {
    flex: 1;
    min-height: 0;
    width: 100%;
    border: 0;
    background: #fff;
  }
  .image {
    display: flex;
    flex: 1;
    min-height: 0;
    padding: 12px;
    border: none;
    background: none;
    overflow: auto;
    cursor: zoom-in;
  }
  .image.actual {
    cursor: zoom-out;
  }
  /* Auto margins centre it and, unlike centring, leave its top reachable when it overflows. */
  .image img {
    max-width: 100%;
    max-height: 100%;
    margin: auto;
    object-fit: contain;
  }
  .image.actual img {
    max-width: none;
    max-height: none;
  }
  .table {
    flex: 1;
    min-height: 0;
    overflow: auto;
    user-select: text;
  }
  table {
    border-collapse: separate;
    border-spacing: 0;
    font-size: calc(12px * var(--ui-scale, 1));
  }
  th,
  td {
    max-width: 420px;
    padding: 5px 12px;
    border-bottom: 1px solid var(--border);
    text-align: left;
    vertical-align: top;
    white-space: pre-wrap;
  }
  th {
    position: sticky;
    top: 0;
    background: var(--bg-surface);
    color: var(--fg-bright);
    font-weight: 600;
  }
  .num {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
</style>
