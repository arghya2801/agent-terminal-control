<script lang="ts">
  import { onMount } from 'svelte';
  import { agents, ask } from '../agent/agent.svelte';
  import Icon from '../lib/Icon.svelte';
  import { providerName } from '../lib/agents';
  import { compactsAt } from '../lib/claudeSettings';
  import { formatTokens, formatUsd, modelLabel, monetary, sessionStats } from '../lib/costs';
  import { changesText, duration } from '../lib/format';
  import { machine, openInExplorer, openUrl, pullRequest, type GitChanges, type Machine, type PullRequest } from '../lib/ipc';
  import { loadClaudeSettings, loadCosts, planState } from '../lib/limits.svelte';
  import { codexLimits, limitName, planLimits, resetsIn, resetsShort, type PlanLimit } from '../lib/plan';
  import { appState, saveSettings } from '../lib/stores.svelte';
  import { side } from '../lib/viewed.svelte';
  import type { TabSummary } from '../types';

  /** The focused tab's folder, session and limits at a glance (#361). */
  let { tab, session, changes, copied, onCopySession, onUsage, onStorage, onFiles }: { tab: TabSummary; session: string | null; changes?: GitChanges | null; copied: boolean; onCopySession: () => void; onUsage: () => void; onStorage: () => void; onFiles?: () => void } = $props();

  const s = $derived(agents[tab.key]);
  const stats = $derived(session ? sessionStats(planState.costRows, session) : null);
  /** The whole window, not the size picked for the chat: that is the line on the bar. */
  const ctx = $derived(session ? planState.context[session] : undefined);
  const compact = $derived(ctx && tab.provider === 'claude' ? compactsAt(planState.claudeSettings, s?.window, ctx.window) : null);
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
    if (key && provider === 'claude') void loadClaudeSettings();
  });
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
  let now = $state(Date.now());
  $effect(() => {
    const dir = tab.cwd ?? '';
    const read = () => {
      if (document.hidden) return;
      now = Date.now();
      void machine(dir).then((m) => (pc = m), () => {});
    };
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

{#snippet box(label: string, value: string | number, size = '', percent: number | null = null, more = '', title = '')}
  <div class="cell {size}" {title} style:--fill={percent === null ? null : percent >= 90 ? 'var(--danger)' : percent >= 80 ? 'var(--warn)' : 'var(--accent)'}>
    {#if percent !== null}<span class="fill" style:width="{Math.min(100, percent)}%"></span>{/if}
    <span class="label">{label}</span>
    <span class="text"><b>{value}</b>{#if more}<small>{more}</small>{/if}</span>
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
        {#if changes.files || changes.untracked}{changes.files + changes.untracked} changed{#if changes.files}{' '}<ins>+{changes.insertions}</ins> <del>−{changes.deletions}</del>{/if}{:else}No changes{/if}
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
    {#if ctx}
      {@const percent = (ctx.used / ctx.window) * 100}
      <div class="metered" title={compact ? `${formatTokens(ctx.used)} of ${formatTokens(ctx.window)}. Claude compacts the conversation as it nears ${formatTokens(compact)}` : null}>
        <div class="line"><span>Context</span><span class="value">{formatTokens(ctx.used)}{compact ? `, compacts at ${formatTokens(compact)}` : ` of ${formatTokens(ctx.window)}`}</span></div>
        <div class="meter" class:high={ctx.used >= (compact ?? ctx.window) * 0.8} role="img" aria-label="Context: {Math.round(percent)}%"><span style:width="{Math.min(100, percent)}%"></span>{#if compact}<i style:left="{(compact / ctx.window) * 100}%"></i>{/if}</div>
      </div>
    {/if}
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
  {@const plan = `${providerName(tab.provider!)} plan limits`}
  <section class="strip" aria-label={plan}>
    <div class="cell full"><span class="text">{plan}</span></div>
    {#each limits as l (l.key)}{@render box(limitName(l), `${Math.round(l.percent)}%`, 'half', l.percent, resetsShort(l.resetsAt, now), [`${plan}: ${l.label}`, resetsIn(l.resetsAt)].filter(Boolean).join(', '))}{/each}
  </section>
{/if}

<section class="strip" aria-label="This computer">
  {#if pc}
    {@const memory = pc.memoryTotal ? (pc.memoryUsed / pc.memoryTotal) * 100 : 0}
    {@const disk = pc.diskTotal ? (pc.diskUsed / pc.diskTotal) * 100 : 0}
    {@const memoryText = `${gb(pc.memoryUsed)} of ${gb(pc.memoryTotal)}`}
    {@const free = gb(pc.diskTotal - pc.diskUsed)}
    <div class="cell full"><span class="text">This computer</span><div class="views" role="group" aria-label="Show as">{#each VIEWS as v (v)}<button aria-pressed={v === view} onclick={() => show(v)} title="Show as {v}" aria-label={v}><Icon name={v} size={12} /></button>{/each}</div></div>
    {#if view === 'line'}
      <p class="cell full">
        <span>CPU <b class:high={pc.cpu >= 80}>{Math.round(pc.cpu)}%</b></span>
        {#if pc.memoryTotal}<span title={memoryText}>Memory <b class:high={memory >= 80}>{Math.round(memory)}%</b></span>{/if}
        {#if pc.diskTotal}<span title="{Math.round(disk)}% used">{pc.drive} <b class:high={disk >= 80}>{free} free</b></span>{/if}
      </p>
    {:else}
      {@const bars = view === 'bars'}
      {@const size = bars ? 'full' : ''}
      {@render box('CPU', `${Math.round(pc.cpu)}%`, size, pc.cpu)}
      {#if pc.memoryTotal}{@render box('Memory', `${Math.round(memory)}%`, size, memory, bars ? memoryText : '', memoryText)}{/if}
      {#if pc.diskTotal}{@render box(`${pc.drive} free`, free, size, disk, bars ? `${Math.round(disk)}% used` : '', `${Math.round(disk)}% used`)}{/if}
    {/if}
  {/if}
  <button class="cell half" onclick={onStorage}><span class="text">Free disk space</span></button>
  <button class="cell half" onclick={onUsage} title="Usage and spend{planState.today === null ? '' : `, ${formatUsd(planState.today)} today`}"><span class="text">Usage</span>{#if planState.today !== null}<span class="value">{formatUsd(planState.today)}</span>{/if}</button>
</section>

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
  .id {
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: calc(12px * var(--ui-scale, 1));
  }
  .line {
    display: flex;
    justify-content: space-between;
    gap: 12px;
  }
  .line.model {
    padding: 3px 0;
  }
  .metered {
    margin-bottom: 12px;
  }
  .meter {
    position: relative;
    height: 5px;
    margin-top: 6px;
    border-radius: 3px;
    background: var(--bg-surface);
  }
  .meter span {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--accent);
  }
  .meter i {
    position: absolute;
    inset: -3px auto;
    width: 2px;
    margin-left: -1px;
    border-radius: 1px;
    background: var(--fg);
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
  /* A strip: boxes a line apart, each row filled by what is in it. */
  .strip {
    --line: color-mix(in srgb, var(--border) 55%, var(--bg));
    display: flex;
    flex-wrap: wrap;
    gap: 1px;
    margin-bottom: 10px;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: calc(4px * var(--radius-scale, 1));
    background: var(--line);
  }
  .cell {
    position: relative;
    display: flex;
    box-sizing: border-box;
    min-width: 0;
    min-height: 30px;
    flex: 1 1 calc(33.33% - 1px);
    flex-direction: column;
    justify-content: center;
    margin: 0;
    padding: 5px 8px;
    border: none;
    background: var(--bg);
    color: var(--fg);
    font: inherit;
    font-variant-numeric: tabular-nums;
    text-align: left;
  }
  .half {
    flex-basis: calc(50% - 1px);
  }
  .full {
    flex-basis: 100%;
  }
  .cell:not(:has(.label)) {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  button.cell {
    cursor: pointer;
  }
  button.cell:hover {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  button:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent);
    outline-offset: -2px;
  }
  .fill {
    position: absolute;
    inset: 0 auto 0 0;
    box-sizing: border-box;
    border-right: 1px solid color-mix(in srgb, var(--fill) 45%, transparent);
    background: color-mix(in srgb, var(--fill) 20%, transparent);
    transition: width var(--enter);
  }
  .row .text {
    flex: 1;
  }
  .label,
  .text {
    position: relative;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .label,
  .value,
  p,
  .cell small {
    color: var(--fg-dim);
  }
  .text b {
    color: var(--fg-bright);
    font-size: calc(15px * var(--ui-scale, 1));
    font-weight: 600;
  }
  .cell small {
    margin-left: 6px;
  }
  .value {
    flex: none;
  }
  p.cell {
    flex-wrap: wrap;
    gap: 2px 8px;
  }
  p span {
    white-space: nowrap;
  }
  p b {
    color: var(--fg);
    font-weight: 500;
  }
  p b.high {
    color: var(--warn);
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
  .views {
    display: flex;
    margin: -2px -4px -2px 0;
  }
  .views button {
    display: grid;
    width: 24px;
    height: 22px;
    place-items: center;
    padding: 0;
    border: none;
    border-radius: calc(4px * var(--radius-scale, 1));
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
</style>
