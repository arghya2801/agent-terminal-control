<script lang="ts">
  import { onMount } from 'svelte';
  import { agents, ask, contextOf } from '../agent/agent.svelte';
  import Icon from '../lib/Icon.svelte';
  import { providerName } from '../lib/agents';
  import { formatTokens, formatUsd, modelLabel, monetary, sessionStats } from '../lib/costs';
  import { changesText, duration } from '../lib/format';
  import { machine, openInExplorer, openUrl, pullRequest, type GitChanges, type Machine, type PullRequest } from '../lib/ipc';
  import { loadCosts, planState } from '../lib/limits.svelte';
  import { codexLimits, planLimits, resetsIn, type PlanLimit } from '../lib/plan';
  import { appState, saveSettings } from '../lib/stores.svelte';
  import { side } from '../lib/viewed.svelte';
  import type { TabSummary } from '../types';

  /** The focused tab's folder, session and limits at a glance (#361). */
  let { tab, session, changes, copied, onCopySession, onUsage, onStorage, onFiles }: { tab: TabSummary; session: string | null; changes?: GitChanges | null; copied: boolean; onCopySession: () => void; onUsage: () => void; onStorage: () => void; onFiles?: () => void } = $props();

  const s = $derived(agents[tab.key]);
  const stats = $derived(session ? sessionStats(planState.costRows, session) : null);
  const ctx = $derived(contextOf(tab.key, session));
  /** Of OpenCode's own plan, when it is signed in to one. Only a chat that is awake can ask. */
  let own = $state<{ key: string; limits: PlanLimit[] } | null>(null);
  const limits = $derived(tab.provider === 'opencode' ? (own?.key === tab.key ? own.limits : []) : tab.provider === 'codex' ? (planState.codex ? codexLimits(planState.codex) : []) : tab.provider === 'claude' && planState.claude ? planLimits(planState.claude) : []);
  const working = $derived(tab.activity === 'working');
  const running = $derived(s?.subagents.filter((a) => a.state === 'running').length ?? 0);
  /** What this chat has done, from its own items; a terminal tab has none. */
  const work = $derived.by(() => {
    const items = s?.items ?? [];
    return {
      prompts: items.filter((i) => i.kind === 'user' && !i.parent).length,
      ms: items.reduce((n, i) => n + (i.kind === 'turn' ? (i.durationMs ?? 0) : 0), 0),
      calls: items.filter((i) => i.kind === 'tool').length,
      failed: items.filter((i) => i.kind === 'tool' && i.error && !i.declined).length,
    };
  });

  // Plain values: the tab is a new object after every change to any tab.
  const key = $derived(tab.key);
  const provider = $derived(tab.provider);
  $effect(() => {
    const of = key;
    if (provider === 'opencode' && s?.ready && !s.dormant && !s.exited && !working) void ask<PlanLimit[]>(of, 'limits').then((limits) => (own = { key: of, limits }), () => {});
  });

  let pr = $state<PullRequest | null>(null);
  let prOf = '';
  // Asked when the folder or branch changes and when the agent stops; checks that run, once a minute.
  $effect(() => {
    const dir = tab.cwd;
    const branch = changes?.branch;
    if (`${dir} ${branch}` !== prOf) pr = null;
    prOf = `${dir} ${branch}`;
    if (!dir || !branch || working) return;
    let live = true;
    const read = () => void pullRequest(dir).then((p) => live && (pr = p), () => {});
    read();
    const timer = setInterval(() => pr?.pending && read(), 60_000);
    return () => ((live = false), clearInterval(timer));
  });

  let pc = $state<Machine | null>(null);
  $effect(() => {
    const dir = tab.cwd ?? '';
    const read = () => document.hidden || void machine(dir).then((m) => (pc = m), () => {});
    read();
    // The first reading has no CPU use: that is measured between two.
    const soon = setTimeout(read, 1000);
    const timer = setInterval(read, 5000);
    return () => (clearTimeout(soon), clearInterval(timer));
  });
  /** How This computer is drawn. */
  const VIEWS = ['tiles', 'bars', 'line'] as const;
  const view = $derived(VIEWS.find((v) => v === appState.settings?.ui.machineView) ?? 'tiles');
  function show(machineView: string) {
    if (appState.settings) void saveSettings({ ...appState.settings, ui: { ...appState.settings.ui, machineView } });
  }
  onMount(() => void loadCosts());

  const open = (p: Promise<void>) => void p.catch((e) => (appState.error = String(e)));
  const gb = (n: number) => `${(n / 2 ** 30).toFixed(n < 100 * 2 ** 30 ? 1 : 0)} GB`;
  const checks = (p: PullRequest) => [p.failed && `${p.failed} failed`, p.pending && `${p.pending} running`, p.passed && `${p.passed} passed`].filter(Boolean).join(', ') || 'No checks';
</script>

{#snippet meter(label: string, percent: number, value: string, note = '')}
  <div class="metered">
    <div class="line"><span>{label}</span><span class="value">{value}</span></div>
    <div class="meter" class:high={percent >= 80} role="img" aria-label="{label}: {Math.round(percent)}%"><span style:width="{Math.min(100, percent)}%"></span></div>
    {#if note}<p class="note">{note}</p>{/if}
  </div>
{/snippet}

{#if tab.cwd}
  {@const cwd = tab.cwd}
  <section>
    <h2>Project</h2>
    <button class="row" onclick={() => open(openInExplorer(cwd))} title="Open {cwd} in Explorer"><Icon name="folder" size={14} /><span class="text">{cwd}</span></button>
    {#if changes}
      <div class="row"><Icon name="branch" size={14} /><span class="text">{changes.branch || 'No commits yet'}</span></div>
      <button class="row" onclick={() => (side.page = 'changes')}><Icon name="pencil" size={14} /><span class="text" title="{changesText(changes)}, since the agent last stopped">
        {#if changes.files || changes.untracked}{changes.files + changes.untracked} changed <ins>+{changes.insertions}</ins> <del>−{changes.deletions}</del>{:else}No changes{/if}
      </span></button>
    {/if}
    {#if onFiles}<button class="row" onclick={onFiles}><Icon name="file" size={14} /><span class="text">Instructions and memory</span></button>{/if}
    {#if pr}
      {@const p = pr}
      <button class="row" onclick={() => open(openUrl(p.url))} title="{p.title}. Open on GitHub">
        <Icon name="merge" size={14} />
        <span class="text">#{p.number} {p.title}</span>
        <span class="value" class:bad={p.failed} class:good={!p.failed && !p.pending && p.passed}>{p.state === 'OPEN' ? (p.isDraft ? 'Draft, ' : '') + checks(p) : p.state.toLowerCase()}</span>
      </button>
    {/if}
  </section>
{/if}

{#if tab.provider}
  <section>
    <h2>Session</h2>
    {#if session}<button class="row" onclick={onCopySession} title={copied ? 'Copied' : 'Copy session id'}><Icon name={copied ? 'check' : 'copy'} size={14} /><span class="id">{session.replace(/^\w+:/, '')}</span></button>{/if}
    {#if ctx}{@render meter('Context', (ctx.used / ctx.window) * 100, `${formatTokens(ctx.used)} of ${formatTokens(ctx.window)}`)}{/if}
    {#if stats || work.prompts}
      <dl>
        {#if stats}
          <div><dt>Cost</dt><dd title="At API prices">{monetary(stats)}{stats.partial ? '+' : ''}</dd></div>
          <div><dt>Tokens</dt><dd>{formatTokens(stats.tokens)}</dd></div>
          <div><dt>From cache</dt><dd>{Math.round(stats.cacheShare * 100)}%</dd></div>
        {/if}
        {#if work.prompts}
          <div><dt>Prompts</dt><dd>{work.prompts}</dd></div>
          <div><dt>Worked</dt><dd>{duration(work.ms)}</dd></div>
          <div><dt>Tool calls</dt><dd>{work.calls}{#if work.failed}<small>{work.failed} failed</small>{/if}</dd></div>
        {/if}
      </dl>
      {#if stats && stats.byModel.length}
        {#each stats.byModel as m (m.model)}
          <div class="line model"><span>{modelLabel(m.model)}</span><span class="value">{formatTokens(m.input + m.output + m.cacheRead + m.cacheWrite)}{m.cost === null ? '' : `, ${formatUsd(m.cost)}`}</span></div>
        {/each}
      {/if}
    {:else}
      <p class="note">Nothing sent yet.</p>
    {/if}
    {#if s?.subagents.length}
      <button class="row" onclick={() => side.showAgent(null)}><Icon name="agent" size={14} /><span class="text">{s.subagents.length} {s.subagents.length === 1 ? 'subagent' : 'subagents'}</span>{#if running}<span class="value">{running} running</span>{/if}</button>
    {/if}
    {#if provider === 'opencode'}<button class="row" onclick={() => (side.page = 'tools')}><Icon name="tool" size={14} /><span class="text">Tools and automations</span></button>{/if}
  </section>
{/if}

{#if limits.length}
  <section>
    <h2>{providerName(tab.provider!)} plan limits</h2>
    {#each limits as l (l.key)}{@render meter(l.label, l.percent, `${Math.round(l.percent)}%`, resetsIn(l.resetsAt))}{/each}
  </section>
{/if}

{#if pc}
  {@const memory = pc.memoryTotal ? (pc.memoryUsed / pc.memoryTotal) * 100 : 0}
  {@const disk = pc.diskTotal ? (pc.diskUsed / pc.diskTotal) * 100 : 0}
  {@const memoryText = `${gb(pc.memoryUsed)} of ${gb(pc.memoryTotal)}`}
  {@const free = gb(pc.diskTotal - pc.diskUsed)}
  <section>
    <div class="line"><h2>This computer</h2><div class="views" role="group" aria-label="Show as">{#each VIEWS as v (v)}<button aria-pressed={v === view} onclick={() => show(v)} title="Show as {v}" aria-label={v}><Icon name={v} size={12} /></button>{/each}</div></div>
    {#if view === 'bars'}
      {@render meter('CPU', pc.cpu, `${Math.round(pc.cpu)}%`)}
      {#if pc.memoryTotal}{@render meter('Memory', memory, memoryText)}{/if}
      {#if pc.diskTotal}{@render meter(`Disk ${pc.drive}`, disk, `${free} free`)}{/if}
    {:else if view === 'tiles'}
      <dl class="tiles">
        <div><dt>CPU</dt><dd class:high={pc.cpu >= 80}>{Math.round(pc.cpu)}%</dd></div>
        {#if pc.memoryTotal}<div title={memoryText}><dt>Memory</dt><dd class:high={memory >= 80}>{Math.round(memory)}%</dd></div>{/if}
        {#if pc.diskTotal}<div title="{Math.round(disk)}% used"><dt>{pc.drive} free</dt><dd class:high={disk >= 80}>{free}</dd></div>{/if}
      </dl>
    {:else}
      <p class="brief">
        <span>CPU <b class:high={pc.cpu >= 80}>{Math.round(pc.cpu)}%</b></span>
        {#if pc.memoryTotal}<span title={memoryText}>Memory <b class:high={memory >= 80}>{Math.round(memory)}%</b></span>{/if}
        {#if pc.diskTotal}<span title="{Math.round(disk)}% used">{pc.drive} <b class:high={disk >= 80}>{free} free</b></span>{/if}
      </p>
    {/if}
    <button class="row" onclick={onStorage}><Icon name="folder" size={14} /><span class="text">Free disk space</span></button>
  </section>
{/if}

<button class="row usage" onclick={onUsage}><Icon name="usage" size={14} /><span class="text">Usage and spend</span>{#if planState.today !== null}<span class="value">{formatUsd(planState.today)} today</span>{/if}</button>

<style>
  section {
    margin-bottom: 22px;
  }
  h2 {
    margin: 0 0 8px;
    color: var(--fg-dim);
    font-size: calc(12px * var(--ui-scale, 1));
    font-weight: 600;
  }
  .row {
    display: flex;
    box-sizing: border-box;
    width: calc(100% + 16px);
    min-height: 30px;
    align-items: center;
    gap: 9px;
    margin: 0 -8px;
    padding: 4px 8px;
    border: none;
    border-radius: calc(7px * var(--radius-scale, 1));
    background: none;
    color: var(--fg);
    font: inherit;
    text-align: left;
  }
  .row > :global(svg) {
    flex: none;
    color: var(--fg-dim);
  }
  button.row {
    cursor: pointer;
  }
  button.row:hover {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  button.row:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent);
    outline-offset: -2px;
  }
  .text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .id {
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: calc(12px * var(--ui-scale, 1));
  }
  .value {
    flex: none;
    color: var(--fg-dim);
    font-variant-numeric: tabular-nums;
  }
  .good,
  ins {
    color: var(--ok);
    text-decoration: none;
  }
  .bad,
  del {
    color: var(--danger);
    text-decoration: none;
  }
  .line {
    display: flex;
    justify-content: space-between;
    gap: 12px;
  }
  .views {
    display: flex;
    margin: -4px -6px 4px 0;
  }
  .views button {
    display: grid;
    width: 24px;
    height: 22px;
    place-items: center;
    padding: 0;
    border: none;
    border-radius: calc(5px * var(--radius-scale, 1));
    background: none;
    color: var(--fg-faint);
    cursor: pointer;
  }
  .views button:hover {
    color: var(--fg-bright);
  }
  .views button[aria-pressed='true'] {
    background: var(--bg-surface);
    color: var(--fg-bright);
  }
  .tiles {
    margin: 4px 0 10px;
  }
  .brief {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 14px;
    margin: 0 0 8px;
    color: var(--fg-dim);
    font-variant-numeric: tabular-nums;
  }
  .brief b {
    color: var(--fg);
    font-weight: 500;
  }
  .brief b.high,
  dd.high {
    color: var(--warn);
  }
  .line.model {
    padding: 3px 0;
  }
  .metered {
    margin-bottom: 12px;
  }
  .meter {
    height: 5px;
    margin-top: 6px;
    overflow: hidden;
    border-radius: 3px;
    background: var(--bg-surface);
  }
  .meter span {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--accent);
  }
  .meter.high span {
    background: var(--warn);
  }
  .note {
    margin: 5px 0 0;
    color: var(--fg-faint);
  }
  dl {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 12px 10px;
    margin: 14px 0 12px;
  }
  dt {
    color: var(--fg-dim);
  }
  dd {
    margin: 2px 0 0;
    color: var(--fg-bright);
    font-size: calc(15px * var(--ui-scale, 1));
    font-variant-numeric: tabular-nums;
  }
  small {
    margin-left: 6px;
    color: var(--danger);
    font-size: calc(12px * var(--ui-scale, 1));
  }
</style>
