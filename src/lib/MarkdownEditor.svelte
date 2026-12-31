<script lang="ts">
  import { onMount } from 'svelte';
  import { Editor, defaultValueCtx, editorViewCtx, remarkStringifyOptionsCtx, rootCtx } from '@milkdown/core';
  import { commonmark } from '@milkdown/preset-commonmark';
  import { gfm } from '@milkdown/preset-gfm';
  import { history } from '@milkdown/plugin-history';
  import { listener, listenerCtx } from '@milkdown/plugin-listener';
  import { getMarkdown, replaceAll } from '@milkdown/utils';
  import { openLink } from './ipc';
  import { appState } from './stores.svelte';

  /** Markdown edited in place as formatted text. Sizes follow the font size around it. */
  let { value, label, placeholder = '', onChange, onReady }: {
    value: string;
    label: string;
    placeholder?: string;
    onChange: (md: string) => void;
    /** What the editor makes of `value` before any edit. */
    onReady?: (md: string) => void;
  } = $props();

  let root: HTMLDivElement;
  let editor: Editor | undefined;
  /** The Markdown the editor last produced or was given, so an echo is not re-applied. */
  let shown = '';
  let empty = $state(false);

  /** Hands over what the listener, 200 ms behind the keyboard, has not yet. */
  export function flush() {
    const md = editor?.action(getMarkdown());
    if (md === undefined || md === shown) return;
    shown = md;
    onChange(md);
  }

  onMount(() => {
    let alive = true;
    const given = value;
    empty = !given.trim();
    void Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, root);
        ctx.set(defaultValueCtx, given);
        // `-` bullets, as people write them by hand and the old notes used.
        ctx.update(remarkStringifyOptionsCtx, (o) => ({ ...o, bullet: '-' as const }));
        ctx.get(listenerCtx).markdownUpdated((_, md) => {
          empty = !md.trim();
          if (md === shown) return;
          shown = md;
          onChange(md);
        });
      })
      .use(commonmark)
      .use(gfm)
      .use(history)
      .use(listener)
      .create()
      .then((e) => {
        if (!alive) return void e.destroy();
        shown = e.action(getMarkdown());
        root.querySelector('.ProseMirror')?.setAttribute('aria-label', label);
        onReady?.(shown);
        editor = e;
      });
    return () => {
      flush();
      alive = false;
      void editor?.destroy();
    };
  });

  // The text changed elsewhere. Not while typing: the save's own echo can lag the keyboard.
  $effect(() => {
    const md = value;
    if (!editor || md === shown || root.contains(document.activeElement)) return;
    empty = !md.trim();
    editor.action(replaceAll(md));
    shown = editor.action(getMarkdown());
  });

  function onMouseDown(e: MouseEvent) {
    const target = e.target as HTMLElement;
    // The checkbox is drawn in the task item's left padding.
    const task = target.closest<HTMLElement>('li[data-item-type="task"]');
    if (task && editor && e.offsetX < 18 && target === task) {
      e.preventDefault();
      editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        const pos = view.posAtDOM(task, 0) - 1;
        const node = view.state.doc.nodeAt(pos);
        if (node) view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: !node.attrs.checked }));
      });
      return;
    }
    // Ctrl+click opens a link in the browser; a plain click edits its text.
    const link = target.closest('a');
    if (link && e.ctrlKey) {
      e.preventDefault();
      void openLink(link.href).catch((err) => (appState.error = String(err)));
    }
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="editor" class:empty style:--placeholder={JSON.stringify(placeholder)} bind:this={root} onmousedown={onMouseDown} onfocusout={flush}></div>

<style>
  .editor {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    color: var(--fg);
    line-height: 1.6;
    cursor: text;
  }
  .editor :global(.ProseMirror) {
    min-height: 100%;
    box-sizing: border-box;
    padding: var(--pad, 6px 12px 12px);
    outline: none;
    white-space: pre-wrap;
  }
  .editor:focus-within {
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent);
  }
  .empty :global(.ProseMirror > p:only-child::before) {
    content: var(--placeholder);
    color: var(--fg-faint);
    pointer-events: none;
    position: absolute;
  }
  .editor :global(:is(p, ul, ol, blockquote, pre)) {
    margin: 0 0 4px;
  }
  .editor :global(:is(h1, h2, h3, h4)) {
    margin: 8px 0 4px;
    color: var(--fg-bright);
    line-height: 1.3;
  }
  .editor :global(h1) {
    font-size: 1.25em;
  }
  .editor :global(h2) {
    font-size: 1.125em;
  }
  .editor :global(:is(h3, h4)) {
    font-size: 1em;
  }
  .editor :global(:is(ul, ol)) {
    padding-left: 18px;
  }
  /* A single newline in notes.md is a line, not a space: migrated task notes rely on it. */
  .editor :global(span[data-type='hardbreak']) {
    display: block;
    height: 0;
    overflow: hidden;
  }
  .editor :global(li > p) {
    margin: 0;
  }
  .editor :global(li[data-item-type='task']) {
    position: relative;
    margin-left: -18px;
    padding-left: 20px;
    list-style: none;
  }
  .editor :global(li[data-item-type='task']::before) {
    position: absolute;
    top: 4px;
    left: 1px;
    box-sizing: border-box;
    width: 12px;
    height: 12px;
    border: 1px solid var(--fg-faint);
    border-radius: calc(3px * var(--radius-scale, 1));
    content: '';
    cursor: pointer;
  }
  .editor :global(li[data-checked='true']::before) {
    border-color: var(--accent);
    background: var(--accent)
      url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M2.5 6.2l2.3 2.3 4.7-5' fill='none' stroke='white' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")
      center / 10px no-repeat;
  }
  .editor :global(li[data-checked='true'] > p) {
    color: var(--fg-faint);
    text-decoration: line-through;
  }
  .editor :global(blockquote) {
    padding-left: 8px;
    border-left: 2px solid var(--border);
    color: var(--fg-dim);
  }
  .editor :global(code) {
    padding: 0 4px;
    border-radius: calc(3px * var(--radius-scale, 1));
    background: var(--bg-surface);
    font-family: var(--mono, ui-monospace), monospace;
  }
  .editor :global(pre) {
    padding: 6px 8px;
    border-radius: calc(4px * var(--radius-scale, 1));
    background: var(--bg-surface);
    white-space: pre-wrap;
  }
  .editor :global(pre code) {
    padding: 0;
    background: none;
  }
  .editor :global(a) {
    color: var(--accent);
  }
  .editor :global(hr) {
    border: none;
    border-top: 1px solid var(--border);
  }
  .editor :global(table) {
    margin: 0 0 8px;
    border-collapse: collapse;
  }
  .editor :global(:is(th, td)) {
    padding: 4px 10px;
    border: 1px solid var(--border);
    text-align: left;
  }
  .editor :global(:is(th, td) p) {
    margin: 0;
  }
  .editor :global(img) {
    max-width: 100%;
  }
</style>
