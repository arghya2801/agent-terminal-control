<script module lang="ts">
  /** Files with unsaved edits, kept while ATC runs: as read from disk, and as edited. */
  const drafts = $state<Record<string, { disk: string; text: string }>>({});
  let source = $state(false);
  const lf = (text: string) => text.replace(/\r\n/g, '\n');
</script>

<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import { jsonError, langOf, restoreEol } from '../agent/work';
  import CodeEditor from '../lib/CodeEditor.svelte';
  import { configFiles, createConfigFile, readTextFile, subfolderConfigFiles, writeTextFile } from '../lib/ipc';
  import { mergeable, mergeMarkdown } from '../lib/mergeMarkdown';
  import Page from '../lib/Page.svelte';
  import { appState } from '../lib/stores.svelte';
  import type { ConfigFile } from '../types';

  /** A project's CLAUDE.md, AGENTS.md, rules, Claude's memory of it and its settings (#388, #447). */
  let { path, name, onClose }: { path: string; name: string; onClose: () => void } = $props();

  let near = $state<ConfigFile[] | null>(null);
  /** From the subfolders, which take seconds to read in a big project; null until then. */
  let below = $state<ConfigFile[] | null>(null);
  const files = $derived(near && [...near, ...(below ?? [])]);
  let at = $state('');
  let error = $state('');
  let saved = $state('');
  /** The formatted editor would drop part of this file, so it is shown as source. */
  let unsafe = $state<string | null>(null);
  let editor = $state<{ flush: () => void }>();
  /** Changes when the open file's text is replaced from outside the editor. */
  let turn = $state(0);

  const groups = $derived(
    ['This project', 'Subfolders', 'Folders above', 'Memory', 'All projects']
      .map((g) => [g, (files ?? []).filter((f) => f.group === g)] as const)
      .filter(([, list]) => list.length),
  );
  const file = $derived(files?.find((f) => f.path === at));
  const open = $derived(drafts[at]);
  const markdown = $derived(/\.md$/i.test(at));
  const formatted = $derived(markdown && !source && unsafe !== at);
  /** What the formatted editor starts from: the YAML header, the body, and its own version of the body. */
  const start = $derived.by(() => {
    void [turn, formatted];
    const p = at;
    const text = untrack(() => drafts[p]?.text ?? '');
    const head = /^---\n[\s\S]*?\n---(\n|$)/.exec(text)?.[0] ?? '';
    return { head, body: text.slice(head.length), plain: null as string | null };
  });
  const dirty = (p: string) => !!drafts[p] && drafts[p].text !== lf(drafts[p].disk);

  async function refresh() {
    try {
      const got = (near = await configFiles(path));
      if (!files?.some((f) => f.path === at)) at = '';
      if (!at) await pick((got.find((f) => f.project && f.exists) ?? got.find((f) => f.exists))?.path ?? '');
      else if (drafts[at] && !dirty(at)) await read(at);
    } catch (e) {
      error = String(e);
    }
  }
  async function read(p: string) {
    const disk = await readTextFile(p);
    if (drafts[p]?.disk === disk) return;
    editor?.flush();
    if (dirty(p)) return;
    drafts[p] = { disk, text: lf(disk) };
    turn++;
  }
  async function pick(p: string) {
    if (!p) return;
    editor?.flush();
    error = saved = '';
    try {
      if (!dirty(p)) await read(p);
      at = p;
    } catch (e) {
      error = String(e);
    }
  }
  async function create(p: string) {
    try {
      await createConfigFile(p, path);
      near = await configFiles(path);
      await pick(p);
    } catch (e) {
      error = String(e);
    }
  }
  async function save() {
    editor?.flush();
    const p = at;
    const d = drafts[p];
    if (!d || !dirty(p)) return;
    error = langOf(p) === 'json' ? jsonError(d.text) : '';
    if (error) return;
    try {
      const text = d.text;
      if ((await readTextFile(p)) !== d.disk) {
        error = 'The file changed on disk. Copy your edits, then Discard to read it again.';
        return;
      }
      const out = restoreEol(d.disk, text);
      await writeTextFile(p, out);
      d.disk = out;
      saved = p;
    } catch (e) {
      error = String(e);
    }
  }
  async function discard() {
    const p = at;
    delete drafts[p];
    error = '';
    await read(p).catch((e) => (error = String(e)));
  }

  function ready(plain: string) {
    start.plain = plain;
    if (!mergeable(start.body, plain)) unsafe = at;
  }
  function edited(md: string) {
    if (start.plain !== null && drafts[at]) drafts[at].text = start.head + mergeMarkdown(start.body, start.plain, md);
  }

  onMount(() => {
    void refresh();
    void subfolderConfigFiles(path).then((got) => (below = got), (e) => ((below = []), (error = String(e))));
  });
  onDestroy(() => {
    editor?.flush();
    for (const p of Object.keys(drafts)) if (!dirty(p)) delete drafts[p];
  });
</script>

<svelte:window
  onfocus={() => void refresh()}
  onkeydown={(e) => {
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void save();
    }
  }}
/>

{#snippet actions()}
  {#if error}<span class="err" role="alert">{error}</span>{:else if saved === at && at && !dirty(at)}<span class="muted" role="status">Saved</span>{/if}
  {#if markdown}
    <button class="btn" aria-pressed={!formatted} disabled={unsafe === at} title={unsafe === at ? 'This file has Markdown the formatted editor would drop, so only its source can be edited' : undefined} onclick={() => (editor?.flush(), (source = !source))}>{formatted ? 'Source' : 'Formatted'}</button>
  {/if}
  {#if dirty(at)}<button class="btn" onclick={discard}>Discard</button>{/if}
  <button class="btn primary" disabled={!dirty(at)} title="Save (Ctrl+S)" onclick={save}>Save</button>
{/snippet}

<Page title="Instructions and memory: {name}" fill {actions} {onClose}>
  <div class="split">
    <nav aria-label="Files">
      {#each groups as [group, list] (group)}
        <h2>{group}</h2>
        {#each list as f (f.path)}
          <button class="file" class:missing={!f.exists} aria-current={f.path === at || undefined} title={f.exists ? f.path : `Create ${f.path}`} onclick={() => (f.exists ? pick(f.path) : create(f.path))}>
            <span class="name">{f.label}</span>
            {#if dirty(f.path)}<span class="dot" title="Not saved"></span>{/if}
            {#if !f.exists}<small>Create</small>{/if}
          </button>
        {/each}
      {/each}
      {#if near && !below}<p class="muted looking" role="status">Looking in subfolders...</p>{/if}
    </nav>
    <section style:--mono={appState.settings?.ui.codeFontFamily?.trim() || appState.settings?.terminal.fontFamily}>
      {#if file && open}
        <p class="muted path">{file.path}</p>
        {#key `${at} ${turn}`}
          {#if formatted}
            <div class="rich">
              {#await import('../lib/MarkdownEditor.svelte') then { default: MarkdownEditor }}
                <MarkdownEditor bind:this={editor} value={start.body} label={file.label} placeholder="Write what the agent should know." onReady={ready} onChange={edited} />
              {/await}
            </div>
          {:else}
            <div class="source"><CodeEditor bind:value={open.text} lang={langOf(at)} /></div>
          {/if}
        {/key}
      {:else if files && !error}
        <p class="muted path">Pick a file, or create one.</p>
      {/if}
    </section>
  </div>
</Page>

<style>
  .split {
    display: flex;
    flex: 1;
    min-width: 0;
    min-height: 0;
  }
  nav {
    width: 260px;
    flex: none;
    padding: 0 8px 16px;
    border-right: 1px solid var(--border);
    overflow-y: auto;
  }
  nav h2 {
    margin: 16px 8px 6px;
    color: var(--fg-dim);
    font-size: calc(12px * var(--ui-scale, 1));
  }
  .file {
    display: flex;
    width: 100%;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border: none;
    border-radius: calc(6px * var(--radius-scale, 1));
    background: none;
    color: var(--fg);
    font: inherit;
    font-size: calc(12.5px * var(--ui-scale, 1));
    text-align: left;
    cursor: pointer;
  }
  .file:hover {
    background: var(--bg-hover);
  }
  .file[aria-current] {
    background: var(--bg-surface);
    color: var(--fg-bright);
  }
  .file.missing {
    color: var(--fg-faint);
  }
  .name {
    flex: 1;
    overflow-wrap: anywhere;
  }
  .dot {
    width: 7px;
    height: 7px;
    flex: none;
    border-radius: 50%;
    background: var(--accent);
  }
  section {
    display: flex;
    flex: 1;
    min-width: 0;
    flex-direction: column;
  }
  .looking {
    margin: 16px 8px 0;
    font-size: calc(12px * var(--ui-scale, 1));
  }
  .path {
    margin: 0;
    padding: 10px 24px;
    overflow-wrap: anywhere;
  }
  .rich,
  .source {
    display: flex;
    flex: 1;
    min-height: 0;
  }
  .rich {
    --pad: 8px max(24px, 50% - 380px) 80px 24px;
    font-size: calc(14px * var(--ui-scale, 1));
  }
  .source {
    padding: 0 16px 16px;
  }
  .source :global(.editor) {
    height: auto;
    max-height: none;
    resize: none;
  }
</style>
