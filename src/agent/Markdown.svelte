<script lang="ts">
  // Markdown as Svelte elements, never {@html}: transcripts hold tool output and fetched
  // pages, which must not be able to put markup in the app.
  import { fromMarkdown } from 'mdast-util-from-markdown';
  import { gfm } from 'micromark-extension-gfm';
  import { gfmFromMarkdown } from 'mdast-util-gfm';
  import type { Nodes } from 'mdast';
  import { getContext, onDestroy, untrack } from 'svelte';
  import { openLink } from '../lib/ipc';
  import { codePath, linkTarget, localPath } from '../lib/links';
  import { appState } from '../lib/stores.svelte';
  import { viewable, viewedCode, type Viewed } from '../lib/viewed.svelte';
  import Viewer from '../lib/Viewer.svelte';
  import Tokens from './Tokens.svelte';

  let { text }: { text: string } = $props();
  const cwd = getContext<(() => string | null) | undefined>('cwd');
  // A streaming reply changes `text` with every token, and each parse reads all of it. So the
  // tree follows at most every 80 ms, always catching up to the latest text.
  let shown = $state(untrack(() => text));
  let pending: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    void text;
    pending ??= setTimeout(() => {
      pending = undefined;
      shown = text;
    }, 80);
  });
  onDestroy(() => clearTimeout(pending));
  const tree = $derived(fromMarkdown(shown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }));

  function copy(e: MouseEvent, text: string) {
    const button = e.currentTarget as HTMLButtonElement;
    void navigator.clipboard.writeText(text).then(
      () => {
        button.textContent = 'Copied';
        setTimeout(() => (button.textContent = 'Copy'), 1500);
      },
      () => (appState.error = 'Could not copy to the clipboard'),
    );
  }

  /** Code blocks drawn below their text, by where they start, and files a link opened. */
  let drawn = $state<Record<number, boolean>>({});
  let files = $state<Viewed[]>([]);
  const intoView = (el: HTMLElement) => el.scrollIntoView({ block: 'nearest' });

  function open(e: MouseEvent, url: string) {
    e.preventDefault();
    const path = localPath(url, cwd?.());
    if (path && viewable(path)) {
      const at = files.findIndex((f) => 'path' in f && f.path === path);
      return void (at < 0 ? files.push({ path }) : files.splice(at, 1));
    }
    void openLink(url, cwd?.()).catch((err) => (appState.error = String(err)));
  }
</script>

<!-- `linked`: already inside a link, so code in it must not be a link too. -->
{#snippet kids(n: Nodes, linked = false)}
  {#if 'children' in n}{#each n.children as c}{@render node(c, linked)}{/each}{/if}
{/snippet}

{#snippet node(n: Nodes, linked: boolean)}
  {#if n.type === 'paragraph'}<p>{@render kids(n)}</p>
  {:else if n.type === 'heading'}
    <svelte:element this={n.depth === 1 ? 'h3' : n.depth === 2 ? 'h4' : 'h5'}>{@render kids(n)}</svelte:element>
  {:else if n.type === 'text'}{n.value}
  {:else if n.type === 'strong'}<strong>{@render kids(n, linked)}</strong>
  {:else if n.type === 'emphasis'}<em>{@render kids(n, linked)}</em>
  {:else if n.type === 'delete'}<del>{@render kids(n, linked)}</del>
  {:else if n.type === 'inlineCode'}
    {@const path = linked ? null : codePath(n.value, cwd?.())}
    {#if path}<a href={n.value} title={path} data-path={path} onclick={(e) => open(e, n.value)}><code>{n.value}</code></a>{:else}<code>{n.value}</code>{/if}
  {:else if n.type === 'code'}
    {@const view = viewedCode(n.lang, n.value)}
    {@const at = n.position?.start.offset ?? 0}
    <div class="code"><pre><code><Tokens text={n.value} lang={n.lang} /></code></pre><div class="copy">{#if view}<button aria-pressed={!!drawn[at]} onclick={() => (drawn[at] = !drawn[at])}>{drawn[at] ? 'Hide preview' : 'Preview'}</button>{/if}<button onclick={(e) => copy(e, n.value)}>Copy</button></div></div>
    {#if view && drawn[at]}<div use:intoView><Viewer inline shown={view} onShow={() => (drawn[at] = false)} /></div>{/if}
  {:else if n.type === 'break'}<br />
  {:else if n.type === 'thematicBreak'}<hr />
  {:else if n.type === 'blockquote'}<blockquote>{@render kids(n)}</blockquote>
  {:else if n.type === 'link'}
    {@const url = linkTarget(shown.slice(n.position?.start.offset, n.position?.end.offset), n.url)}
    <a href={url} title={url} data-path={localPath(url, cwd?.())} onclick={(e) => open(e, url)}>{@render kids(n, true)}</a>
  {:else if n.type === 'image'}<a href={n.url} data-path={localPath(n.url, cwd?.())} onclick={(e) => open(e, n.url)}>{n.alt || n.url}</a>
  {:else if n.type === 'list'}
    <svelte:element this={n.ordered ? 'ol' : 'ul'} start={n.start ?? undefined}>{@render kids(n)}</svelte:element>
  {:else if n.type === 'listItem'}
    <li class:task={n.checked != null}>{#if n.checked != null}<input type="checkbox" checked={n.checked} disabled />{/if}{@render kids(n)}</li>
  {:else if n.type === 'table'}
    <div class="table"><table><tbody>
      {#each n.children as row, r}
        <tr>
          {#each row.children as cell, i}
            <svelte:element this={r === 0 ? 'th' : 'td'} style:text-align={n.align?.[i] ?? undefined}>{@render kids(cell)}</svelte:element>
          {/each}
        </tr>
      {/each}
    </tbody></table></div>
  {:else if n.type === 'html'}{n.value}
  {:else}{@render kids(n)}
  {/if}
{/snippet}

<div class="md">{@render kids(tree)}</div>
{#each files as f, i (f)}<div use:intoView><Viewer inline shown={f} onShow={(v) => (v ? (files[i] = v) : files.splice(i, 1))} /></div>{/each}

<style>
  .md {
    line-height: calc(var(--chat-line, 1.6) - 0.05);
    overflow-wrap: anywhere;
  }
  .md :global(:is(p, ul, ol, pre, blockquote, .table, h3, h4, h5)) {
    margin: 0 0 0.75em;
  }
  .md :global(:last-child) {
    margin-bottom: 0;
  }
  .md :global(:is(h3, h4, h5)) {
    color: var(--fg-bright);
    font-weight: 600;
    line-height: 1.3;
    margin-top: 1em;
  }
  .md :global(h3) { font-size: calc(17px * var(--chat-scale, 1)); }
  .md :global(h4) { font-size: calc(15px * var(--chat-scale, 1)); }
  .md :global(h5) { font-size: calc(13px * var(--chat-scale, 1)); }
  .md :global(ul) {
    padding-left: 1.4em;
  }
  /* Room for three-digit numbers. */
  .md :global(ol) {
    padding-left: 2.4em;
  }
  .md :global(li.task) {
    list-style: none;
    margin-left: -1.4em;
    display: flex;
    gap: 0.5em;
    align-items: baseline;
  }
  .md :global(li.task > input) {
    margin: 0;
  }
  .md :global(code) {
    font-family: var(--mono);
    font-size: 0.9em;
    background: var(--bg-surface);
    border-radius: calc(5px * var(--radius-scale, 1));
    padding: 0.1em 0.35em;
  }
  .md :global(pre) {
    background: var(--bg-chrome);
    border: 1px solid var(--border);
    border-radius: calc(10px * var(--radius-scale, 1));
    padding: 12px 14px;
    overflow-x: auto;
    line-height: 1.5;
  }
  :global([data-code-wrap]) .md :global(pre) {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .md :global(pre code) {
    background: none;
    padding: 0;
  }  .md :global(.code) {
    position: relative;
    /* Room above for Copy, which sits on the top border. */
    margin: 14px 0 0.75em;
  }
  .md :global(.code pre) {
    margin: 0;
  }
  .md :global(.code .copy) {
    /* On the top border, outside the scrolling code, so it never covers a line. */
    position: absolute;
    top: -10px;
    right: 10px;
    display: flex;
    gap: 6px;
    opacity: 0;
  }
  .md :global(.code .copy button) {
    font: inherit;
    font-size: calc(11px * var(--chat-scale, 1));
    color: var(--fg-dim);
    background: var(--bg-surface);
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    padding: 1px 8px;
    cursor: pointer;
  }
  .md :global(.code:hover .copy),
  .md :global(.code .copy:focus-within) {
    opacity: 1;
  }
  .md :global(blockquote) {
    border-left: 2px solid var(--border);
    color: var(--fg-dim);
    padding-left: 10px;
    margin-left: 0;
  }
  .md :global(a) {
    color: var(--accent);
  }
  .md :global(a > code) {
    color: inherit;
  }
  .md :global(hr) {
    border: 0;
    border-top: 1px solid var(--border);
  }
  .md :global(.table) {
    overflow-x: auto;
    width: fit-content;
    max-width: 100%;
    border: 1px solid var(--border);
    border-radius: calc(10px * var(--radius-scale, 1));
  }
  .md :global(table) {
    border-collapse: collapse;
    font-size: calc(13px * var(--chat-scale, 1));
  }
  .md :global(:is(th, td)) {
    padding: 6px 12px;
    text-align: left;
    vertical-align: top;
    overflow-wrap: normal;
    border-top: 1px solid var(--border);
  }
  .md :global(tr:first-child > *) {
    border-top: none;
  }
  .md :global(th) {
    color: var(--fg-bright);
    font-weight: 600;
    background: var(--bg-chrome);
  }
  .md :global(td code) {
    white-space: nowrap;
  }
</style>
