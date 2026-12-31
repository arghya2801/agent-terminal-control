<script lang="ts">
  import { untrack } from 'svelte';
  import { agents } from '../agent/agent.svelte';
  import { quotesOf } from '../agent/quotes.svelte';
  import Tokens from '../agent/Tokens.svelte';
  import { langOf } from '../agent/work';
  import Icon from '../lib/Icon.svelte';
  import { commentOn, parseDiff, type DiffFile } from '../lib/diff';
  import { gitDiff, type GitChanges } from '../lib/ipc';
  import type { TabSummary } from '../types';

  /** Everything uncommitted in the tab's folder, with comments on lines that go into the
   *  chat's message box (#414). `changes` is read when the agent stops, which is when this
   *  reads again. */
  let { tab, changes }: { tab: TabSummary; changes?: GitChanges | null } = $props();

  /** Larger files start folded, and an opened one shows this many lines at first. */
  const FOLD = 300;
  const FIRST = 1500;

  let files = $state.raw<DiffFile[] | null>(null);
  let truncated = $state(false);
  let error = $state('');
  let loading = $state(false);
  let opened = $state<Record<string, boolean>>({});
  let whole = $state<Record<string, boolean>>({});
  /** The lines being commented on, by their place in one hunk. */
  let picked = $state<{ path: string; hunk: number; from: number; to: number } | null>(null);
  let comment = $state('');

  const canComment = $derived(!!agents[tab.key] && !agents[tab.key].exited);
  const total = $derived((files ?? []).reduce((n, f) => ({ add: n.add + f.add, del: n.del + f.del }), { add: 0, del: 0 }));
  const size = (f: DiffFile) => f.hunks.reduce((n, h) => n + h.lines.length, 0);
  const isOpen = (f: DiffFile) => opened[f.path] ?? size(f) <= FOLD;
  const anyOpen = $derived((files ?? []).some(isOpen));

  let list = $state<HTMLElement>();
  const rows: Record<string, HTMLElement | null> = {};
  function show(f: DiffFile) {
    opened[f.path] = true;
    rows[f.path]?.scrollIntoView({ block: 'start' });
  }
  /** Files that have been near the window. The rest hold their place empty: drawing every
   *  line of a large change at once freezes the app. */
  let drawn = $state<Record<string, boolean>>({});
  function near(el: HTMLElement, path: string) {
    const seen = new IntersectionObserver(([e]) => e.isIntersecting && ((drawn[path] = true), seen.disconnect()), { root: list, rootMargin: '800px' });
    seen.observe(el);
    return { destroy: () => seen.disconnect() };
  }

  let seq = 0;
  async function load() {
    const dir = tab.cwd;
    const mine = ++seq;
    if (!dir) return void (files = null);
    loading = true;
    try {
      const d = await gitDiff(dir);
      if (mine !== seq) return;
      files = d && parseDiff(d.text);
      truncated = !!d?.truncated;
      error = '';
    } catch (e) {
      if (mine === seq) error = e instanceof Error ? e.message : String(e);
    } finally {
      if (mine === seq) loading = false;
    }
  }
  // New line numbers under a comment being written would make it point elsewhere, so that waits.
  let stale = false;
  $effect(() => {
    void changes;
    void tab.cwd;
    untrack(() => (picked && comment.trim() ? (stale = true) : (drop(), void load())));
  });
  let key = untrack(() => tab.key);
  $effect(() => {
    if (key === tab.key) return;
    key = tab.key;
    untrack(() => (drop(), (files = null), (opened = {}), (drawn = {}), void load()));
  });
  function drop() {
    picked = null;
    comment = '';
    if (!stale) return;
    stale = false;
    void load();
  }

  function pick(e: MouseEvent, path: string, hunk: number, line: number) {
    if (e.shiftKey && picked?.path === path && picked.hunk === hunk) picked = { ...picked, from: Math.min(picked.from, line), to: Math.max(picked.to, line) };
    else picked = { path, hunk, from: line, to: line };
  }
  const within = (path: string, hunk: number, line: number) => picked?.path === path && picked.hunk === hunk && line >= picked.from && line <= picked.to;
  function add() {
    const p = picked;
    const lines = files?.find((f) => f.path === p?.path)?.hunks[p!.hunk]?.lines.slice(p!.from, p!.to + 1);
    if (!lines?.length || !comment.trim()) return;
    quotesOf[tab.key] = [...(quotesOf[tab.key] ?? []), commentOn(p!.path, lines, comment)];
    drop();
  }
  const focus = (el: HTMLTextAreaElement) => el.focus();
  const dirOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);
</script>

<div class="top">
  <span class="sum">{#if files?.length}{files.length} {files.length === 1 ? 'file' : 'files'} <ins>+{total.add}</ins> <del>−{total.del}</del>{:else}Uncommitted changes{/if}</span>
  {#if files?.length}<button class="btn" onclick={() => ((drawn = {}), (opened = Object.fromEntries(files!.map((f) => [f.path, !anyOpen]))))}>{anyOpen ? 'Collapse all' : 'Expand all'}</button>{/if}
  <button class="tool" onclick={() => (drop(), void load())} disabled={loading} title="Read again" aria-label="Read the changes again"><Icon name="refresh" size={14} /></button>
</div>
<div class="panes">
{#if files?.length}
  <nav aria-label="Changed files">
    {#each files as f (f.path)}
      <button onclick={() => show(f)} title={f.path}>
        <span class="names"><span>{f.path.slice(dirOf(f.path).length)}</span>{#if dirOf(f.path)}<small>{dirOf(f.path).slice(0, -1)}</small>{/if}</span>
        <ins>+{f.add}</ins><del>−{f.del}</del>
      </button>
    {/each}
  </nav>
{/if}
<div class="list" bind:this={list}>
  {#if error}<p class="note err">{error}</p>{/if}
  {#if files?.length}
    {#if canComment}<p class="note">Click a line number to comment on it, Shift+click another to include the lines between.</p>{/if}
    {#each files as f (f.path)}
      {@const open = isOpen(f)}
      {@const n = size(f)}
      <section bind:this={rows[f.path]}>
        <button class="file" aria-expanded={open} onclick={() => (opened[f.path] = !open)} title={f.from ? `${f.from} is now ${f.path}` : f.path}>
          <span class="chev" class:turned={open}><Icon name="chevron" size={12} /></span>
          <span class="path"><span class="dir">{dirOf(f.path)}</span>{f.path.slice(dirOf(f.path).length)}</span>
          {#if f.status !== 'changed'}<span class="state">{f.status === 'added' ? 'new' : f.status}</span>{/if}
          <ins>+{f.add}</ins><del>−{f.del}</del>
        </button>
        {#if open}
          {#if f.binary}<p class="note">Not shown: it isn't text, or it's too large.</p>
          {:else if !n}<p class="note">{f.status === 'renamed' ? `Renamed from ${f.from}, no other change.` : 'No text changed.'}</p>{/if}
          {#if !drawn[f.path]}<div use:near={f.path} style:height="{Math.min(n, FIRST) * 18}px"></div>{:else}
          <div class="code">
            {#each f.hunks as h, hi}
              {@const before = f.hunks.slice(0, hi).reduce((k, x) => k + x.lines.length, 0)}
              {#if whole[f.path] || before < FIRST}
                {#if hi || h.header}<div class="hunk">{h.header || '⋯'}</div>{/if}
                {#each whole[f.path] ? h.lines : h.lines.slice(0, FIRST - before) as l, li}
                  <div class="row" class:add={l.kind === '+'} class:del={l.kind === '-'} class:on={within(f.path, hi, li)}>
                    {#if canComment}
                      <button class="n" tabindex="-1" onclick={(e) => pick(e, f.path, hi, li)} aria-label="Comment on line {l.new ?? l.old}">{l.new ?? l.old}</button>
                    {:else}<span class="n">{l.new ?? l.old}</span>{/if}
                    <span class="sign">{l.kind}</span><span class="text"><Tokens text={l.text} lang={langOf(f.path)} /></span>
                  </div>
                  {#if picked?.path === f.path && picked.hunk === hi && picked.to === li}
                    <form class="comment" onsubmit={(e) => (e.preventDefault(), add())}>
                      <textarea use:focus bind:value={comment} rows="3" placeholder="What should change here?" aria-label="Comment" onkeydown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); drop(); } else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); add(); } }}></textarea>
                      <div><button class="btn primary" disabled={!comment.trim()}>Add to message</button><button class="btn" type="button" onclick={drop}>Cancel</button></div>
                    </form>
                  {/if}
                {/each}
              {/if}
            {/each}
          </div>
          {#if n > FIRST && !whole[f.path]}<p class="note"><button class="btn" onclick={() => (whole[f.path] = true)}>Show all {n.toLocaleString()} lines</button></p>{/if}
          {/if}
        {/if}
      </section>
    {/each}
    {#if truncated}<p class="note">There are more changes than this shows. Large files were left out.</p>{/if}
  {:else if files}
    <p class="note">No uncommitted changes.</p>
  {:else if !loading && !error}
    <p class="note">This folder is not in a git repository.</p>
  {/if}
</div>
</div>

<style>
  .panes {
    container-type: inline-size;
    display: flex;
    flex: 1;
    min-height: 0;
  }
  nav {
    width: 280px;
    flex: none;
    padding: 8px;
    border-right: 1px solid var(--border);
    overflow-y: auto;
  }
  @container (max-width: 720px) {
    nav {
      display: none;
    }
  }
  nav button {
    display: flex;
    width: 100%;
    align-items: center;
    gap: 8px;
    padding: 5px 8px;
    border: none;
    border-radius: calc(6px * var(--radius-scale, 1));
    background: none;
    color: var(--fg);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  nav button:hover {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  .names {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .names > * {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .names small {
    color: var(--fg-dim);
    font-size: calc(11px * var(--ui-scale, 1));
  }
  .top {
    display: flex;
    gap: 8px;
    flex: none;
    align-items: center;
    padding: 8px 16px 8px 24px;
    border-bottom: 1px solid var(--border);
  }
  .sum {
    flex: 1;
    font-variant-numeric: tabular-nums;
  }
  ins,
  del {
    flex: none;
    font-variant-numeric: tabular-nums;
    text-decoration: none;
  }
  ins {
    color: var(--ok);
  }
  del {
    color: var(--danger);
  }
  .list {
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow-y: auto;
  }
  .note {
    margin: 0;
    padding: 10px 16px;
    color: var(--fg-dim);
  }
  .note.err {
    color: var(--danger);
    overflow-wrap: anywhere;
  }
  section {
    border-bottom: 1px solid var(--border);
    content-visibility: auto;
    contain-intrinsic-size: auto 200px;
  }
  .file {
    position: sticky;
    z-index: 1;
    top: 0;
    display: flex;
    width: 100%;
    align-items: center;
    gap: 8px;
    padding: 7px 12px 7px 10px;
    border: none;
    background: var(--bg-chrome);
    color: var(--fg-bright);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .file:hover {
    background: var(--bg-hover);
  }
  .chev {
    display: grid;
    flex: none;
    color: var(--fg-dim);
  }
  .chev.turned {
    transform: rotate(90deg);
  }
  .path {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    direction: rtl;
    text-align: left;
    text-overflow: ellipsis;
    unicode-bidi: plaintext;
    white-space: nowrap;
  }
  .dir,
  .state {
    color: var(--fg-dim);
  }
  .code {
    padding-bottom: 6px;
    font-family: var(--mono);
    font-size: calc(12px * var(--ui-scale, 1));
    line-height: 1.5;
    user-select: text;
  }
  .hunk {
    padding: 4px 12px 4px 52px;
    overflow: hidden;
    color: var(--fg-faint);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .row {
    display: flex;
  }
  .row.add {
    background: color-mix(in srgb, var(--ok) 12%, transparent);
  }
  .row.del {
    background: color-mix(in srgb, var(--danger) 12%, transparent);
  }
  .row.on {
    box-shadow: inset 3px 0 var(--accent);
  }
  .n {
    width: 44px;
    flex: none;
    align-self: flex-start;
    padding: 0 8px 0 0;
    border: none;
    background: none;
    color: var(--fg-faint);
    font: inherit;
    text-align: right;
    user-select: none;
  }
  button.n {
    cursor: pointer;
  }
  button.n:hover,
  .row.on .n {
    color: var(--accent);
  }
  .sign {
    width: 14px;
    flex: none;
    color: var(--fg-faint);
    user-select: none;
    white-space: pre;
  }
  .text {
    min-width: 0;
    padding-right: 12px;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  .comment {
    display: grid;
    gap: 8px;
    margin: 6px 12px 8px;
    font-family: var(--ui-font, inherit);
  }
  .comment textarea {
    box-sizing: border-box;
    width: 100%;
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-radius: calc(8px * var(--radius-scale, 1));
    background: var(--bg-surface);
    color: var(--fg-bright);
    font: inherit;
    resize: vertical;
  }
  .comment textarea:focus {
    border-color: var(--accent);
    outline: none;
  }
  .comment div {
    display: flex;
    gap: 6px;
  }
  .btn {
    padding: 4px 12px;
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    background: var(--bg-surface);
    color: var(--fg);
    font: inherit;
    cursor: pointer;
  }
  .btn:hover {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  .btn.primary {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--on-accent);
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: default;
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
  button:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent);
    outline-offset: -2px;
  }
</style>
