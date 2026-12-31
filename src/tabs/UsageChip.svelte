<script lang="ts">
  import { onMount } from 'svelte';
  import { chipLimit, codexLimits, planLimits, resetsIn, resetsShort, type PlanLimit } from '../lib/plan';
  import { enabledAgents } from '../lib/agents';
  import { formatUsd } from '../lib/costs';
  import { loadCodexLimits, loadCosts, planState } from '../lib/limits.svelte';
  import { appState, refreshMs } from '../lib/stores.svelte';

  /**
   * The active tab's provider's 5-hour limit, in the pane header. Hovering shows every
   * limit and today's spend without opening anything; a click opens the usage page.
   */
  let { active = false, provider, onOpen, onClose }: {
    /** The usage tab is in front, so the chip closes it instead. */
    active?: boolean;
    provider?: string | null;
    onOpen: () => void;
    onClose: () => void;
  } = $props();

  const PEEK_DELAY = 400;
  const SPEND_STALE = 60_000;

  const on = $derived(enabledAgents(appState.settings));
  const claude = $derived(planState.claude && on.includes('claude') ? planLimits(planState.claude) : []);
  const codex = $derived(planState.codex && on.includes('codex') ? codexLimits(planState.codex) : []);
  const top = $derived(chipLimit(claude, codex, provider));
  // The reset countdown ticks between polls.
  let now = $state(Date.now());
  onMount(() => {
    const clock = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(clock);
  });
  // Each read starts a `codex app-server`, so only while a Codex tab is in front.
  $effect(() => {
    const age = Math.max(now, Date.now()) - planState.codexAt;
    if (provider === 'codex' && !document.hidden && !planState.codexMissing && age > refreshMs('codex')) void loadCodexLimits();
  });
  const reset = $derived(appState.settings?.ui.usageResetTime === false ? '' : resetsShort(top?.resetsAt ?? null, now));
  const level = (p: number) => (p >= 95 ? 'full' : p >= 80 ? 'hot' : '');

  let peek = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let spendAt = 0;
  onMount(() => () => clearTimeout(timer));

  function enter() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      peek = true;
      if (!planState.codexMissing && Date.now() - planState.codexAt > refreshMs('codex')) void loadCodexLimits();
      if (Date.now() - spendAt > SPEND_STALE) {
        spendAt = Date.now();
        void loadCosts();
      }
    }, peek ? 0 : PEEK_DELAY);
  }
  function leave() {
    clearTimeout(timer);
    // A moment's grace, so crossing the gap into the popover does not close it.
    timer = setTimeout(() => (peek = false), 150);
  }
  function open() {
    clearTimeout(timer);
    peek = false;
    onOpen();
  }
  function toggle() {
    if (!active) return open();
    clearTimeout(timer);
    peek = false;
    onClose();
  }
</script>

{#snippet rows(list: PlanLimit[])}
  {#each list as l (l.key)}
    <div class="row">
      <span class="name">{l.label}</span>
      <span class="pct {level(l.percent)}">{Math.round(l.percent)}%</span>
      <span class="meter"><span class="fill {level(l.percent)}" style="width: {l.percent}%"></span></span>
      <span class="when">{resetsIn(l.resetsAt)}</span>
    </div>
  {/each}
{/snippet}

{#if top}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="wrap" onmouseenter={enter} onmouseleave={leave}>
    <button class="chip" class:active onclick={toggle} title="{top.label}: {Math.round(top.percent)}% used, {resetsIn(top.resetsAt)}" aria-label="{top.label}: {Math.round(top.percent)}% used, {resetsIn(top.resetsAt)}. {active ? 'Close' : 'Open'} usage">
      <span class="pct {level(top.percent)}">{Math.round(top.percent)}%</span>
      <span class="meter"><span class="fill {level(top.percent)}" style="width: {top.percent}%"></span></span>
      {#if reset}<span class="reset">{reset}</span>{/if}
    </button>
    {#if peek}
      <div class="peek" role="dialog" aria-label="Plan limits">
        {#if claude.length}
          <h3>Claude</h3>
          {@render rows(claude)}
        {/if}
        {#if codex.length}
          <h3>Codex</h3>
          {@render rows(codex)}
        {:else if planState.codexLoading}
          <h3>Codex</h3>
          <div class="row"><span class="ghost" style="width: 18ch"></span></div>
        {/if}
        <div class="foot">
          <span>Today {planState.today === null ? '…' : formatUsd(planState.today)}</span>
          <button class="btn" onclick={open}>Open usage</button>
        </div>
      </div>
    {/if}
  </div>
{/if}

<style>
  @container bar (max-width: 720px) {
    .chip .meter,
    .chip .reset {
      display: none;
    }
  }
  :global([data-hide-usage-chip]) .wrap {
    display: none;
  }
  .wrap {
    position: relative;
    display: flex;
    align-self: center;
  }
  .chip {
    display: flex;
    height: 26px;
    align-items: center;
    gap: 6px;
    padding: 0 8px;
    border: none;
    border-radius: calc(6px * var(--radius-scale, 1));
    background: transparent;
    color: var(--fg-dim);
    font: inherit;
    cursor: pointer;
  }
  .chip:hover,
  .chip.active {
    background: var(--bg-hover);
  }
  .reset {
    color: var(--fg-faint);
    font-size: calc(11px * var(--ui-scale, 1));
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .chip .pct {
    font-size: calc(11px * var(--ui-scale, 1));
  }
  .chip .meter {
    width: 32px;
    height: 3px;
  }
  .pct {
    font-variant-numeric: tabular-nums;
  }
  .pct.hot {
    color: var(--warn);
  }
  .pct.full {
    color: var(--danger);
  }
  .meter {
    display: block;
    overflow: hidden;
    border-radius: calc(2px * var(--radius-scale, 1));
    background: var(--bg-surface);
  }
  .fill {
    display: block;
    height: 100%;
    border-radius: calc(2px * var(--radius-scale, 1));
    background: var(--accent);
    transition: width var(--enter) var(--ease-out);
  }
  .fill.hot {
    background: var(--warn);
  }
  .fill.full {
    background: var(--danger);
  }
  .peek {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    z-index: 30;
    width: 320px;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: calc(8px * var(--radius-scale, 1));
    background: var(--bg-chrome);
    box-shadow: var(--shadow-pop);
    font-size: calc(12px * var(--ui-scale, 1));
    animation: atc-pop var(--enter) var(--ease-out);
    transform-origin: top right;
  }
  h3 {
    margin: 8px 0 6px;
    color: var(--fg-bright);
    font-size: calc(12px * var(--ui-scale, 1));
    font-weight: 600;
  }
  h3:first-child {
    margin-top: 0;
  }
  .row {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 3px 8px;
    margin-bottom: 8px;
  }
  .name {
    color: var(--fg);
  }
  .row .meter {
    grid-column: 1 / -1;
    height: 4px;
  }
  .when {
    grid-column: 1 / -1;
    color: var(--fg-faint);
    font-size: calc(11px * var(--ui-scale, 1));
  }
  .foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-top: 8px;
    border-top: 1px solid var(--border);
    color: var(--fg-dim);
    font-variant-numeric: tabular-nums;
  }
  .btn {
    padding: 4px 10px;
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    background: var(--bg-surface);
    color: var(--fg);
    font: inherit;
    cursor: pointer;
  }
  .btn:hover {
    border-color: var(--accent);
  }
</style>
