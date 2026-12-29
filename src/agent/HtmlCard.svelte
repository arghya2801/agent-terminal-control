<script lang="ts">
  import Icon from '../lib/Icon.svelte';
  import { openUrl } from '../lib/ipc';
  import { sandboxed, themed } from '../lib/preview';
  import { appState } from '../lib/stores.svelte';
  import { viewer } from '../lib/viewed.svelte';

  /** A page the agent drew with `show_html` (#349), in the frame the viewer uses. */
  let { title, html }: { title: string; html: string } = $props();

  let frame = $state<HTMLIFrameElement>();
  let height = $state(160);
  // Drawn again with the new colours when the theme changes.
  const text = $derived((appState.settings?.ui.theme, appState.settings?.ui.accent, themed(html, getComputedStyle(document.documentElement))));

  function onMessage(e: MessageEvent) {
    if (!frame || e.source !== frame.contentWindow) return;
    const { atcHeight, atcLink } = e.data ?? {};
    if (Number.isFinite(atcHeight)) height = Math.min(640, Math.max(40, atcHeight));
    // A script can send a link too, so only right after a real click.
    else if (typeof atcLink === 'string' && /^https?:/i.test(atcLink) && navigator.userActivation.isActive) void openUrl(atcLink).catch((err) => (appState.error = String(err)));
  }
</script>

<svelte:window onmessage={onMessage} />

<figure>
  <figcaption>
    <span>{title}</span>
    <button onclick={() => (viewer.shown = { title, kind: 'html', text })} title="Open in the sidebar" aria-label="Open {title} in the sidebar"><Icon name="sideRight" size={14} /></button>
  </figcaption>
  {#key text}<iframe bind:this={frame} {title} sandbox="allow-scripts" loading="lazy" srcdoc={sandboxed(text)} style:height="{height}px"></iframe>{/key}
</figure>

<style>
  figure {
    margin: 6px 0 10px;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: calc(10px * var(--radius-scale, 1));
    background: var(--bg-chrome);
  }
  figcaption {
    display: flex;
    align-items: center;
    height: 32px;
    padding: 0 4px 0 12px;
    border-bottom: 1px solid var(--border);
    color: var(--fg-dim);
    font-size: calc(12px * var(--chat-scale, 1));
  }
  span {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  button {
    display: grid;
    width: 28px;
    height: 26px;
    padding: 0;
    place-items: center;
    border: none;
    border-radius: calc(6px * var(--radius-scale, 1));
    background: none;
    color: var(--fg-dim);
    cursor: pointer;
  }
  button:hover {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  iframe {
    display: block;
    width: 100%;
    border: 0;
  }
</style>
