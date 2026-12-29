<script lang="ts">
  import { quoteParts } from './work';

  /** A sent message's text, cut to 10 lines until opened (#390). */
  let { text }: { text: string } = $props();

  let open = $state(false);
  let long = $state(false);
  // On resize, not on mount: turns offscreen have no layout until they are scrolled to.
  function measure(el: HTMLElement) {
    const ro = new ResizeObserver(() => requestAnimationFrame(() => { if (!open) long = el.scrollHeight > el.clientHeight + 1; }));
    ro.observe(el);
    return { destroy: () => ro.disconnect() };
  }
</script>

<div class="said" class:folded={!open} class:long use:measure>{#each quoteParts(text) as p}{#if p.quote}<blockquote>{p.text}</blockquote>{:else}<div>{p.text}</div>{/if}{/each}</div>
{#if long}<button class="more" aria-expanded={open} onclick={() => (open = !open)}>{open ? 'Show less' : 'Show more'}</button>{/if}

<style>
  .said {
    white-space: pre-wrap;
  }
  .said > :global(* + *) {
    margin-top: 8px;
  }
  blockquote {
    margin: 0;
    padding-left: 10px;
    border-left: 3px solid var(--accent);
    color: var(--fg-dim);
  }
  .folded {
    max-height: 10lh;
    overflow: hidden;
  }
  .folded.long {
    mask-image: linear-gradient(#000 calc(100% - 2lh), transparent);
  }
  .more {
    margin-top: 4px;
    padding: 0;
    border: none;
    background: none;
    color: var(--fg-dim);
    font: inherit;
    font-size: calc(12px * var(--chat-scale, 1));
    cursor: pointer;
  }
  .more:hover {
    color: var(--fg-bright);
    text-decoration: underline;
  }
  .more:focus-visible {
    outline: 1px solid var(--accent);
  }
</style>
