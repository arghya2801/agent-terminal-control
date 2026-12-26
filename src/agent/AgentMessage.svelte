<script lang="ts">
  import Icon from '../lib/Icon.svelte';
  import Markdown from './Markdown.svelte';
  import { thoughtLine } from './work';

  /** What one agent said to another: a row like the other steps, never the user's bubble (#442). */
  let { from, text }: { from: string; text: string } = $props();
</script>

<details>
  <summary>
    <span class="icon"><Icon name="agent" size={14} /></span>
    <span class="from">{from}</span>
    <span class="line">{thoughtLine(text)}</span>
    <span class="chev" aria-hidden="true"><Icon name="chevron" size={12} /></span>
  </summary>
  <div class="text"><Markdown {text} /></div>
</details>

<style>
  details {
    margin: 4px 0;
    font-size: calc(13px * var(--chat-scale, 1));
    color: var(--fg-dim);
  }
  summary {
    display: flex;
    box-sizing: border-box;
    width: calc(100% + 16px);
    min-height: 28px;
    margin-left: -8px;
    padding: 0 8px;
    align-items: center;
    gap: 8px;
    border-radius: calc(7px * var(--radius-scale, 1));
    white-space: nowrap;
    cursor: pointer;
    list-style: none;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  summary:hover {
    background: var(--bg-hover);
    color: var(--fg);
  }
  summary:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent);
    outline-offset: -2px;
  }
  .icon {
    display: grid;
    width: 16px;
    flex: none;
    place-items: center;
    color: var(--fg-faint);
  }
  .from {
    overflow: hidden;
    max-width: 60%;
    flex: none;
    color: var(--fg);
    text-overflow: ellipsis;
  }
  .line {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  details[open] .line {
    display: none;
  }
  .chev {
    display: grid;
    flex: none;
    color: var(--fg-faint);
    transition: transform var(--enter) var(--ease-out);
  }
  details[open] .chev {
    transform: rotate(90deg);
  }
  .text {
    margin: 2px 0 8px 7px;
    padding-left: 15px;
    border-left: 1px solid var(--border);
  }
</style>
