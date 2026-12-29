<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { flip } from 'svelte/animate';
  import Icon from '../../../src/lib/Icon.svelte';
  import StatusDot from '../../../src/lib/StatusDot.svelte';
  import { sparkPath } from '../../../src/lib/format';
  import { stateWord, triageGroup, triageOrder } from '../../../src/lib/triage';
  import { bars, NOTHING_RAN, past, start, type Item, type Provider, type Thread } from './demo';

  /** The markup and styles follow the app's own: App, Sidebar, OpenList, AgentView, Composer, RequestCard. */
  let { logo }: { logo: string } = $props();

  let threads = $state<Thread[]>(structuredClone(start));
  let active = $state('checkout');
  let view = $state<'sessions' | 'open'>('open');
  let sidebar = $state(true);
  let tui = $state(false);
  let hideTools = $state(false);
  let planOpen = $state(false);
  let notesOpen = $state(true);
  let notes = $state([{ text: 'Ask about internal API keys', done: false }, { text: 'Review the gift card PR', done: true }]);
  let folded = $state<Record<string, boolean>>({});
  let mode = $state(0);
  let now = $state(0);
  let task = $state('');
  let agent = $state<Provider>('claude');
  let draft = $state('');
  let toast = $state<{ key: string; title: string; body: string } | null>(null);
  let log = $state<HTMLElement>();
  let root: HTMLElement;
  /** Scrolled out of view: the clock and the animations stop. */
  let away = $state(false);
  let still = false;

  const MODES = ['Ask first', 'Accept edits', 'Plan'];
  const shown = $derived(triageOrder(threads).map((t) => ({ ...t, group: triageGroup(t.mark) })));
  const current = $derived(threads.find((t) => t.key === active)!);
  const count = (mark: string[]) => threads.filter((t) => mark.includes(t.mark)).length;
  const footer = $derived([`${threads.length} open`, count(['blocked']) && `${count(['blocked'])} asking`, count(['working']) && `${count(['working'])} working`, count(['attention', 'idle']) && `${count(['attention', 'idle'])} waiting on you`].filter(Boolean).join(', '));
  const projects = $derived(['storefront', 'api-gateway', 'dashboard'].map((name) => ({
    name,
    sessions: [
      ...threads.filter((t) => t.provider && t.project === name).map((t) => ({ ...t, age: 'open' })),
      ...past.filter((p) => p.project === name && !threads.some((t) => t.key === p.key)),
    ],
  })));
  const total = $derived(projects.reduce((n, p) => n + p.sessions.length, 0));

  const nameOf = (p: Provider | null) => (p === 'codex' ? 'Codex' : 'Claude');
  const ago = (since: number) => (now - since < 60 ? 'now' : `${Math.floor((now - since) / 60)}m`);
  const clock = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`);

  const timers = new Set<ReturnType<typeof setTimeout>>();
  function later(ms: number, fn: () => void) {
    const id = setTimeout(() => { timers.delete(id); fn(); }, ms);
    timers.add(id);
  }

  async function toEnd() {
    await tick();
    if (log) log.scrollTop = log.scrollHeight;
  }

  function setMark(t: Thread, mark: Thread['mark']) {
    t.mark = mark;
    t.since = now;
  }

  /** Each turn has a number, so a stopped one adds nothing more. */
  const turns: Record<string, number> = {};
  function work(key: string, items: Item[], pace = 1500) {
    const t = threads.find((x) => x.key === key)!;
    const turn = (turns[key] = (turns[key] ?? 0) + 1);
    if (t.mark !== 'working') setMark(t, 'working');
    const began = t.since;

    function next(i: number) {
      if (turns[key] !== turn) return;
      if (i === items.length) return finish();
      const item = items[i];
      if (item.kind !== 'say' || still) {
        t.items.push(item);
        if (key === active) toEnd();
        if (t.plan) t.planDone = Math.min(t.plan.length, (t.planDone ?? 0) + 1);
        return later(pace, () => next(i + 1));
      }
      // Replies stream in, a few words at a time.
      const words = item.text.split(' ');
      t.items.push({ kind: 'say', text: '' });
      const at = t.items.length - 1;
      const say = (n: number) => {
        if (turns[key] !== turn) return;
        t.items[at] = { kind: 'say', text: words.slice(0, n).join(' ') };
        if (key === active) toEnd();
        later(n < words.length ? 70 : 300, () => (n < words.length ? say(n + 2) : next(i + 1)));
      };
      say(2);
    }

    function finish() {
      t.items.push({ kind: 'end', secs: Math.max(1, now - began) });
      if (t.queued) {
        t.items.push({ kind: 'you', text: t.queued });
        t.queued = undefined;
        work(key, [{ kind: 'say', text: NOTHING_RAN }]);
      } else {
        setMark(t, key === active ? 'idle' : 'attention');
        if (key !== active) {
          const note = (toast = { key, title: t.title, body: `${nameOf(t.provider)} finished` });
          later(6000, () => { if (toast?.key === note.key) toast = null; });
        }
      }
      if (key === active) toEnd();
    }
    later(pace, () => next(0));
  }

  function stop() {
    turns[active]++;
    current.items.push({ kind: 'end', secs: Math.max(1, now - current.since) });
    setMark(current, 'idle');
  }

  function open(key: string) {
    if (!threads.some((t) => t.key === key)) {
      const { age: _, ...t } = structuredClone(past.find((p) => p.key === key)!);
      threads.push({ ...t, since: now });
    }
    active = key;
    if (toast?.key === key) toast = null;
    if (current.mark === 'attention') current.mark = 'idle';
    toEnd();
  }

  function answer(allow: boolean) {
    const command = current.ask!;
    current.ask = undefined;
    if (allow) window.dispatchEvent(new Event('atc:cleared'));
    work(active, allow
      ? [
          { kind: 'tool', icon: 'terminal', verb: 'Ran', target: command, meta: '4s', body: 'Tests  20 passed (20)\nTime   4.12s' },
          { kind: 'say', text: '20 of 20 passed. The fix is in tests/checkout.test.ts, ready for you to review.' },
        ]
      : [{ kind: 'say', text: "Okay, I won't run it. The edit is in tests/checkout.test.ts if you want to try it yourself." }]);
    toEnd();
  }

  function startTask(e: SubmitEvent) {
    e.preventDefault();
    const title = task.trim();
    if (!title) return;
    task = '';
    const key = `task-${threads.length}`;
    threads.push({ key, provider: agent, title, project: current.project, branch: 'main', mark: 'working', since: now, model: agent === 'codex' ? 'gpt-6.2-sol' : 'Opus 5.6', cost: 0.02, fill: 0.04, output: bars(1, 0), items: [{ kind: 'you', text: title }] });
    work(key, [{ kind: 'say', text: NOTHING_RAN }], 3000);
  }

  function send(e?: Event) {
    e?.preventDefault();
    const text = draft.trim();
    if (!text) return;
    draft = '';
    if (current.mark === 'working' || current.ask) current.queued = text;
    else {
      current.items.push({ kind: 'you', text });
      work(active, [{ kind: 'say', text: NOTHING_RAN }]);
    }
    toEnd();
  }

  onMount(() => {
    still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const seen = new IntersectionObserver(([e]) => (away = !e.isIntersecting));
    seen.observe(root);
    const tickId = setInterval(() => {
      if (away || document.hidden) return;
      now++;
      if (now % 2) return;
      for (const t of threads) if (t.provider) t.output = [...t.output.slice(1), t.mark === 'working' ? 600 + Math.random() * 3400 : 0];
    }, 1000);
    work('settings', [
      { kind: 'tool', icon: 'pencil', verb: 'Edited', target: 'src/settings/ThemePicker.svelte', add: 22, del: 30 },
      { kind: 'tool', icon: 'terminal', verb: 'Ran', target: 'npm run check', meta: '6s', body: 'svelte-check found 0 errors and 0 warnings' },
      { kind: 'say', text: 'The settings page now uses runes, and the type check passes. Two stores are still shared with the old header. Should I move those too?' },
    ], 6000);
    return () => {
      seen.disconnect();
      clearInterval(tickId);
      timers.forEach(clearTimeout);
    };
  });
</script>

{#snippet spark(t: Thread)}
  <svg class="spark" class:busy={t.mark === 'working'} viewBox="0 0 60 10" preserveAspectRatio="none" aria-hidden="true"><path d={sparkPath(t.output)} /></svg>
{/snippet}

<div class="window" class:closed={!sidebar} class:away bind:this={root} role="group" aria-label="A working demo of ATC">
  <div class="titlebar" aria-hidden="true">
    <img src={logo} width="16" height="16" alt="" />ATC
    <span class="caption"><i class="min"></i><i class="max"></i><Icon name="close" size={14} /></span>
  </div>

  <aside inert={!sidebar}>
    <div class="side-head">
      <div class="views" role="group" aria-label="Sidebar view">
        <button aria-pressed={view === 'sessions'} onclick={() => (view = 'sessions')}>Sessions <span>{total}</span></button>
        <button aria-pressed={view === 'open'} onclick={() => (view = 'open')}>Open <span>{threads.length}</span></button>
      </div>
      <div class="glyphs" aria-hidden="true"><Icon name="agent" size={14} /><Icon name="search" size={14} /><Icon name={view === 'open' ? 'plus' : 'refresh'} size={14} /></div>
    </div>

    {#if view === 'open'}
      <form class="task" onsubmit={startTask}>
        <button type="button" onclick={() => (agent = agent === 'claude' ? 'codex' : 'claude')} aria-label="Agent: {nameOf(agent)}. Click for {nameOf(agent === 'claude' ? 'codex' : 'claude')}" title="Switch agent"><Icon name={agent} size={12} /></button>
        <input bind:value={task} maxlength="80" placeholder="Task for {nameOf(agent)} in {current.project}" aria-label="Task" autocomplete="off" spellcheck="false" />
      </form>
      <div class="list">
        {#each shown as t, i (t.key)}
          <div class="item" animate:flip={{ duration: () => (still ? 0 : 320) }}>
            {#if i === 0 || shown[i - 1].group !== t.group}<div class="section">{t.group}&nbsp; {shown.filter((x) => x.group === t.group).length}</div>{/if}
            <button class="row {t.mark}" class:active={t.key === active} aria-current={t.key === active} onclick={() => open(t.key)}>
              <StatusDot mark={t.mark} title={t.group} />
              <span class="agent"><Icon name={t.provider ?? 'terminal'} size={12} /></span>
              <span class="title">{t.title}</span>
              <span class="meta">
                <span class="project">{t.project}</span>
                {#if t.provider}<time>{stateWord(t.mark)} {ago(t.since)}</time>{/if}
                {#if t.fill}<span class="ctx">{Math.round(t.fill * 100)}%</span>{/if}
              </span>
              {#if t.mark === 'working' || t.mark === 'open'}{@render spark(t)}{/if}
              {#if t.queued}<span class="next">Next: {t.queued}</span>{/if}
            </button>
          </div>
        {/each}
      </div>
      <div class="notes">
        <button class="notes-head" aria-expanded={notesOpen} onclick={() => (notesOpen = !notesOpen)}><span class="twisty" class:open={notesOpen}><Icon name="chevron" size={12} /></span>Notes <em>notes.md</em></button>
        {#if notesOpen}
          <div class="notes-body">
            {#each notes as n}<label class:done={n.done}><input type="checkbox" bind:checked={n.done} />{n.text}</label>{/each}
          </div>
        {/if}
      </div>
    {:else}
      <div class="list">
        {#each projects as p (p.name)}
          <button class="disclosure" aria-expanded={!folded[p.name]} onclick={() => (folded[p.name] = !folded[p.name])}>
            <span class="twisty" class:open={!folded[p.name]}><Icon name="chevron" size={12} /></span>{p.name}<span class="n">{p.sessions.length}</span>
          </button>
          {#if !folded[p.name]}
            {#each p.sessions as s (s.key)}
              <button class="session" class:active={s.key === active} onclick={() => open(s.key)}>
                {#if s.age === 'open'}<span class="mark"><StatusDot mark={s.mark} title={triageGroup(s.mark)} /></span>{/if}
                <Icon name={s.provider!} size={12} />
                <span class="label">{s.title}</span>
                <span class="branch" class:default={s.branch === 'main'}>{s.branch}</span>
                <span class="age">{s.age}</span>
              </button>
            {/each}
          {/if}
        {/each}
      </div>
    {/if}
    <div class="side-foot">{view === 'open' ? footer : `${projects.length} projects, ${total} sessions`}</div>
  </aside>

  <div class="main">
    <div class="bar">
      <button class="bar-btn" class:on={sidebar} onclick={() => (sidebar = !sidebar)} aria-label="Toggle sidebar" aria-pressed={sidebar} title="Toggle sidebar"><Icon name="sidebar" /></button>
      <span class="shown">
        <StatusDot mark={current.mark} title={triageGroup(current.mark)} />
        <Icon name={current.provider ?? 'terminal'} size={12} />
        <span class="where">{current.project}</span><span class="where sep">/</span><span class="where">{current.branch}</span><span class="where sep">/</span>
        <b>{current.title}</b>
        {#if current.provider}<span class="facts">{stateWord(current.mark)} {ago(current.since)}</span>{/if}
      </span>
      <span class="grow"></span>
      {#if current.provider}
        <span class="stats">
          <span>{current.model}</span>
          <span>${current.cost?.toFixed(2)}</span>
          {#if current.files}<span>{current.files[0]} <small>{current.files[0] === 1 ? 'file' : 'files'}</small> <ins>+{current.files[1]}</ins> <del>−{current.files[2]}</del></span>{/if}
          <span>{Math.round((current.fill ?? 0) * 100)}% <small>context</small></span>
          {@render spark(current)}
        </span>
      {/if}
      <span class="usage" title="Claude's 5-hour limit, as an example">41% <span class="meter"><i></i></span> <small>2h 10m</small></span>
      {#if current.provider}
        <button class="bar-btn" onclick={() => { tui = !tui; toEnd(); }} aria-label={tui ? 'Open as chat' : 'Open in terminal'} title={tui ? 'Open as chat' : 'Open in terminal'}><Icon name={tui ? 'chat' : 'terminal'} size={14} /></button>
      {/if}
      <span class="glyphs last" aria-hidden="true"><Icon name="plus" /><Icon name="chevronDown" size={12} /><Icon name="close" size={12} /><Icon name="more" /></span>
    </div>

    <div class="pane" class:tui={tui || !current.provider}>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (a scrolling region needs keyboard focus) -->
      <div class="log" bind:this={log} tabindex="0" role="region" aria-label={current.title}>
        <div class="column">
          {#if !current.provider}
            <pre class="term"><span class="ps">PS D:\storefront&gt;</span> git status --short
 <span class="del">M</span> tests/checkout.test.ts
<span class="ps">PS D:\storefront&gt;</span> <span class="cursor"></span></pre>
          {:else if tui}
            <pre class="term banner">{nameOf(current.provider)}{current.provider === 'claude' ? ' Code' : ''}
<span class="faint">{current.model}, D:\{current.project}</span></pre>
          {/if}
          {#each current.items as item, i (i)}
            {#if item.kind === 'tool'}
              {#if !hideTools}
                <div class="tool">
                  <svelte:element this={item.body ? 'button' : 'div'} class="line" role={item.body ? undefined : 'group'} aria-expanded={item.body ? !!item.open : undefined} onclick={() => item.body && (item.open = !item.open)}>
                    <span class="icon"><Icon name={item.icon} size={14} /></span>
                    <span class="verb">{item.verb}</span>
                    <code>{item.target}</code>
                    {#if item.body}<span class="chev" class:open={item.open}><Icon name="chevron" size={12} /></span>{/if}
                    <span class="out">{#if item.add !== undefined}<ins>+{item.add}</ins> <del>−{item.del}</del>{/if} {item.meta ?? ''}</span>
                  </svelte:element>
                  {#if item.open}<pre class="body">{#each item.body!.split('\n') as l}<span class:add={l[0] === '+'} class:del={l[0] === '-'}>{l}{'\n'}</span>{/each}</pre>{/if}
                </div>
              {/if}
            {:else if item.kind === 'end'}
              <div class="end">Worked for {clock(item.secs)}{#if item.cost}<span>{item.cost}</span>{/if}</div>
            {:else}
              <p class={item.kind}>{item.text}</p>
            {/if}
          {/each}
          {#if current.mark === 'working'}
            <div class="live"><span class="spinner"></span><span class="shimmer">Working</span><span class="secs">{clock(now - current.since)}</span></div>
          {/if}
        </div>
      </div>

      {#if current.provider}
        <div class="dock">
          {#if current.ask}
            <div class="card" role="group" aria-label="{nameOf(current.provider)} wants to run a command">
              <div class="card-head"><span class="badge"><Icon name="terminal" size={14} /></span>{nameOf(current.provider)} wants to run a command</div>
              <pre>{current.ask}</pre>
              <div class="actions">
                <button class="btn deny" onclick={() => answer(false)}>Deny</button>
                <button class="btn primary" onclick={() => answer(true)}>Allow</button>
              </div>
            </div>
          {/if}
          {#if current.plan && current.planDone! < current.plan.length}
            <div class="tasks">
              <button aria-expanded={planOpen} onclick={() => (planOpen = !planOpen)}><Icon name="list" size={14} />{current.planDone} of {current.plan.length} tasks done<span class="progress"><i style:transform="scaleX({current.planDone! / current.plan.length})"></i></span><span class="chev" class:open={planOpen}><Icon name="chevron" size={12} /></span></button>
              {#if planOpen}
                <ul>{#each current.plan as step, i}<li class={i < current.planDone! ? 'done' : i === current.planDone ? 'now' : ''}><span class="box">{#if i < current.planDone!}<Icon name="check" size={10} />{/if}</span>{step}</li>{/each}</ul>
              {/if}
            </div>
          {/if}
          {#if current.queued}
            <p class="aside"><span>Sends when {nameOf(current.provider)} finishes: {current.queued}</span><button onclick={() => (current.queued = undefined)}>Cancel</button></p>
          {/if}
          <form class="console" onsubmit={send}>
            <input bind:value={draft} maxlength="300" autocomplete="off" spellcheck="false" aria-label="Message {nameOf(current.provider)}"
              placeholder={current.ask ? `Answer ${nameOf(current.provider)} above, or type a message to send after this turn` : current.mark === 'working' ? 'Enter queues a message for when this turn ends' : `Ask ${nameOf(current.provider)}: / for commands${current.provider === 'codex' ? ', $ for skills' : ' and skills'}, @ for files`} />
            <div class="toolbar">
              <span class="tbtn" aria-hidden="true"><Icon name="image" size={15} /></span>
              <span class="chip"><Icon name={current.provider} size={12} />{current.model} <small>high</small></span>
              <button type="button" class="chip" onclick={() => (mode = (mode + 1) % MODES.length)} title="Permission mode">{MODES[mode]}</button>
              <span class="chip ctx-chip">{Math.round((current.fill ?? 0) * 100)}%</span>
              <button type="button" class="tbtn" class:on={hideTools} onclick={() => (hideTools = !hideTools)} aria-pressed={hideTools} aria-label="Hide tool calls" title={hideTools ? 'Show tool calls' : 'Hide tool calls'}><Icon name="tool" size={14} /></button>
              <span class="grow"></span>
              {#if current.mark === 'working'}<button type="button" class="round" onclick={stop} aria-label="Stop" title="Stop the turn"><Icon name="stop" size={13} /></button>{/if}
              <button class="round send" disabled={!draft.trim()} aria-label="Send" title="Send"><Icon name="up" size={16} /></button>
            </div>
          </form>
        </div>
      {/if}

      {#if toast}
        <button class="toast" onclick={() => open(toast!.key)}><strong>{toast.title}</strong>{toast.body}</button>
      {/if}
    </div>
  </div>
</div>

<style>
  .window {
    --mono: 'Cascadia Code', 'Cascadia Mono', Consolas, ui-monospace, monospace;
    --side: 270px;
    position: relative;
    display: grid;
    grid-template: 30px minmax(0, 1fr) / var(--side) minmax(0, 1fr);
    height: 670px;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: 9px;
    background: var(--bg);
    color: var(--fg);
    box-shadow: 0 24px 70px rgb(0 0 0 / 0.4);
    font: 13px/1.45 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif;
    text-align: left;
    transition: grid-template-columns 200ms var(--ease-out);
  }
  .window.closed { --side: 0px; }
  .away :global(*) { animation-play-state: paused !important; }
  button, input { color: inherit; font: inherit; }
  button { cursor: pointer; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  p { max-width: none; margin: 0; }
  ins, del { text-decoration: none; }
  ins, .add { color: var(--ok); }
  del, .del { color: var(--danger); }
  small, .faint { color: var(--fg-faint); font-size: inherit; }
  .grow { flex: 1; }
  .glyphs { display: flex; align-items: center; gap: 10px; color: var(--fg-faint); }

  .titlebar { display: flex; grid-column: 1 / -1; align-items: center; gap: 8px; padding: 0 14px 0 10px; background: color-mix(in srgb, var(--bg) 88%, black); color: var(--fg-dim); font-size: 12px; }
  .caption { display: flex; align-items: center; gap: 24px; margin-left: auto; }
  .min { width: 10px; border-top: 1px solid; }
  .max { width: 9px; height: 9px; border: 1px solid; border-radius: 1px; }

  aside { display: flex; min-width: 0; min-height: 0; flex-direction: column; overflow: hidden; border-right: 1px solid var(--border); background: color-mix(in srgb, var(--bg) 93%, black); }
  aside > * { min-width: 269px; }
  aside > .task { min-width: 0; width: 253px; }
  .closed aside { border-right: 0; }
  .side-head { display: flex; align-items: center; justify-content: space-between; padding: 9px 10px 7px; }
  .views { display: flex; gap: 10px; font-size: 12px; font-weight: 600; }
  .views button { position: relative; padding: 0 0 4px; border: 0; background: none; color: var(--fg-dim); }
  .views button[aria-pressed='true'] { color: var(--fg-bright); }
  .views button::after { position: absolute; inset: auto 0 0; height: 2px; border-radius: 1px; background: var(--accent); content: ''; transform: scaleX(0); transition: transform var(--enter) var(--ease-out); }
  .views button[aria-pressed='true']::after { transform: none; }
  .views span { color: var(--fg-faint); font-weight: 400; }

  .task { display: flex; margin: 0 8px 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); font-size: 12px; }
  .task:focus-within { border-color: var(--accent); }
  .task button { display: grid; width: 27px; flex: none; place-items: center; border: 0; border-right: 1px solid var(--border); background: none; color: var(--fg-dim); }
  .task button:hover { background: var(--bg-hover); }
  input { min-width: 0; }
  .task input { flex: 1; padding: 5px 8px; border: 0; outline: 0; background: none; color: var(--fg-bright); }
  input::placeholder { color: var(--fg-dim); opacity: 1; }

  .list { overflow-y: auto; flex: 1; border-top: 1px solid var(--border); }
  .section { padding: 10px 10px 4px; color: var(--fg-dim); font-size: 11px; }
  .row { display: grid; width: 100%; grid-template-columns: 10px 16px minmax(0, 1fr) auto; align-items: center; gap: 1px 6px; padding: 5px 10px; border: 0; background: none; color: var(--fg-dim); font-size: 12px; text-align: left; }
  .row:hover, .session:hover, .disclosure:hover { background: var(--bg-hover); color: var(--fg); }
  .row.active, .session.active { background: color-mix(in srgb, var(--accent-strong) 16%, transparent); color: var(--fg-bright); }
  .agent { display: grid; place-items: center; }
  .title { overflow: hidden; grid-column: 3 / 5; text-overflow: ellipsis; white-space: nowrap; }
  .meta { display: flex; min-width: 0; grid-row: 2; grid-column: 3; gap: 6px; color: var(--fg-dim); font-size: 10.5px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .meta > * + *::before { margin-right: 6px; content: '·'; }
  .project { overflow: hidden; text-overflow: ellipsis; }
  .attention time { color: var(--accent); }
  .blocked time { color: var(--info); }
  .spark { width: 60px; height: 10px; stroke: var(--fg-faint); stroke-width: 1.5; }
  .row .spark { width: 52px; grid-row: 2; grid-column: 4; }
  .spark.busy { stroke: var(--warn); }
  .next { overflow: hidden; grid-column: 3 / 5; color: var(--accent); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }

  .twisty, .chev { display: grid; color: var(--fg-faint); transition: transform var(--enter) var(--ease-out); }
  .twisty.open, .chev.open { transform: rotate(90deg); }
  .disclosure { display: flex; width: 100%; align-items: center; gap: 6px; padding: 7px 24px 7px 8px; border: 0; background: none; font-size: 12px; font-weight: 500; }
  .disclosure .n { margin-left: auto; color: var(--fg-faint); font-size: 11px; font-weight: 400; }
  .session { position: relative; display: flex; width: 100%; align-items: center; gap: 8px; padding: 4px 10px 4px 40px; border: 0; background: none; color: var(--fg-dim); font-size: 12px; text-align: left; }
  .session.active { box-shadow: inset 2px 0 0 var(--accent); }
  .mark { position: absolute; left: 26px; display: flex; }
  .label { overflow: hidden; flex: 1; text-overflow: ellipsis; white-space: nowrap; }
  .branch { overflow: hidden; max-width: 70px; color: var(--info); font-size: 10.5px; text-overflow: ellipsis; white-space: nowrap; }
  .branch.default, .age { color: var(--fg-dim); font-size: 10.5px; }

  .notes { border-top: 1px solid var(--border); font-size: 12px; }
  .notes-head { display: flex; width: 100%; height: 26px; align-items: center; gap: 4px; padding: 0 10px 0 6px; border: 0; background: none; color: var(--fg-dim); font-weight: 600; }
  .notes-head em { margin-left: auto; color: var(--fg-faint); font-size: 11px; font-style: normal; font-weight: 400; }
  .notes-body { height: 92px; padding: 4px 12px; }
  .notes label { display: flex; align-items: center; gap: 8px; padding: 2px 0; cursor: pointer; }
  .notes input { width: 13px; height: 13px; margin: 0; accent-color: var(--accent); }
  .notes .done { color: var(--fg-dim); text-decoration: line-through; }
  .side-foot { overflow: hidden; padding: 6px 10px; border-top: 1px solid var(--border); color: var(--fg-dim); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }

  .main { display: flex; min-width: 0; min-height: 0; flex-direction: column; }
  .bar { display: flex; height: 34px; flex: none; align-items: center; gap: 2px; padding: 0 8px 0 6px; border-bottom: 1px solid var(--border); background: var(--bg-chrome); font-size: 12px; white-space: nowrap; }
  .bar-btn { display: grid; width: 28px; height: 26px; flex: none; place-items: center; border: 0; border-radius: 6px; background: none; color: var(--fg-dim); }
  .bar-btn:hover { background: var(--bg-hover); color: var(--fg-bright); }
  .bar-btn.on { color: var(--accent); }
  .shown { display: flex; overflow: hidden; min-width: 0; align-items: center; gap: 7px; padding: 0 6px; color: var(--fg-bright); }
  .shown b { overflow: hidden; font-weight: 600; text-overflow: ellipsis; }
  .where { flex: none; color: var(--fg-dim); }
  .sep, .facts { color: var(--fg-faint); }
  .stats { display: flex; flex: none; align-items: center; gap: 11px; padding: 0 6px; color: var(--fg-dim); font-variant-numeric: tabular-nums; }
  .usage { display: flex; flex: none; align-items: center; gap: 6px; padding: 0 8px; color: var(--fg-dim); font-size: 11px; }
  .meter { overflow: hidden; width: 32px; height: 3px; border-radius: 2px; background: var(--bg-hover); }
  .meter i { display: block; width: 41%; height: 100%; background: var(--accent); }
  .last { gap: 7px; padding-left: 4px; }

  .pane { position: relative; display: flex; min-height: 0; flex: 1; flex-direction: column; }
  .log { overflow-y: auto; min-height: 0; flex: 1; padding: 24px 24px 12px; font-size: 14px; line-height: 1.6; }
  .column, .dock { width: 100%; max-width: 680px; margin: 0 auto; }
  .you { width: fit-content; max-width: 85%; margin: 0 0 16px auto; padding: 9px 14px; border: 1px solid var(--border); border-radius: 12px; background: color-mix(in srgb, var(--bg-surface) 60%, var(--bg)); color: var(--fg-bright); overflow-wrap: anywhere; }
  .end ~ .you { margin-top: 28px; }
  .say { margin: 10px 0; }
  .line { display: flex; width: calc(100% + 16px); min-height: 28px; align-items: center; gap: 8px; margin-left: -8px; padding: 0 8px; border: 0; border-radius: 7px; background: none; color: var(--fg-dim); font-size: 13px; text-align: left; white-space: nowrap; }
  button.line:hover { background: var(--bg-hover); color: var(--fg); }
  .icon { display: grid; width: 16px; flex: none; place-items: center; color: var(--fg-faint); }
  .verb { color: var(--fg); }
  code { overflow: hidden; min-width: 0; font: 12px var(--mono); text-overflow: ellipsis; }
  .out { flex: none; margin-left: auto; font-size: 12px; font-variant-numeric: tabular-nums; }
  pre { margin: 0; font: 12.5px/1.6 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; }
  .body { margin: 4px 0 10px 24px; padding: 8px 0; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-chrome); }
  .body span { display: block; padding: 0 12px; }
  .body .add { background: color-mix(in srgb, var(--ok) 11%, transparent); }
  .body .del { background: color-mix(in srgb, var(--danger) 11%, transparent); }
  .end { display: flex; gap: 12px; margin-top: 6px; color: var(--fg-dim); font-size: 12px; }
  .live { display: flex; min-height: 28px; align-items: center; gap: 11px; padding-left: 3px; font-size: 13px; }
  .spinner { width: 10px; height: 10px; border: 1.5px solid color-mix(in srgb, var(--warn) 30%, transparent); border-top-color: var(--warn); border-radius: 50%; animation: spin 0.8s linear infinite; }
  .shimmer { background: linear-gradient(90deg, var(--fg-dim) 35%, var(--fg-bright) 50%, var(--fg-dim) 65%) 0 0 / 300% 100%; background-clip: text; color: transparent; animation: shimmer 2.4s steps(24) infinite; }
  .secs { color: var(--fg-dim); font-size: 12px; font-variant-numeric: tabular-nums; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @keyframes shimmer { from { background-position: 100% 0; } to { background-position: 0 0; } }
  @keyframes rise { from { opacity: 0; transform: translateY(8px); } }

  .dock { display: flex; max-width: 728px; flex-direction: column; gap: 10px; padding: 4px 24px 16px; }
  .card { padding: 12px 14px; border: 1px solid color-mix(in srgb, var(--accent) 35%, var(--border)); border-radius: 14px; background: var(--bg-chrome); box-shadow: 0 8px 28px rgb(0 0 0 / 0.22); }
  .card-head { display: flex; align-items: center; gap: 10px; color: var(--fg-bright); font-size: 13.5px; font-weight: 600; }
  .badge { display: grid; width: 26px; height: 26px; place-items: center; border-radius: 8px; background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); }
  .card pre { margin: 10px 0; padding: 8px 12px; border: 1px solid var(--border); border-radius: 9px; background: var(--bg); color: var(--fg-bright); }
  .card pre::before { color: var(--fg-faint); content: '$ '; }
  .actions { display: flex; justify-content: flex-end; gap: 8px; }
  .btn { height: 32px; padding: 0 14px; border: 1px solid var(--border); border-radius: 8px; font-weight: 500; }
  .deny { background: none; color: var(--danger); }
  .deny:hover { background: color-mix(in srgb, var(--danger) 10%, transparent); }
  .primary { border-color: var(--accent); background: var(--accent); color: var(--on-accent); font-weight: 600; }
  .primary:hover, .send:hover:not(:disabled) { background: color-mix(in srgb, var(--accent) 85%, var(--fg-bright)); }

  .tasks { padding: 3px; border: 1px solid var(--border); border-radius: 12px; background: var(--bg-chrome); }
  .tasks button { display: flex; width: 100%; min-height: 30px; align-items: center; gap: 8px; padding: 0 9px; border: 0; border-radius: 9px; background: none; }
  .tasks button:hover { background: var(--bg-hover); }
  .progress { overflow: hidden; width: 72px; height: 4px; margin-left: auto; border-radius: 2px; background: var(--border); }
  .progress i { display: block; height: 100%; background: var(--ok); transform-origin: left; transition: transform 300ms var(--ease-out); }
  ul { display: grid; gap: 6px; margin: 2px 0 6px; padding: 0 10px; list-style: none; }
  li { display: flex; align-items: center; gap: 10px; color: var(--fg-dim); }
  li.now { color: var(--fg-bright); }
  .box { display: grid; width: 14px; height: 14px; place-items: center; border: 1.5px solid var(--fg-faint); border-radius: 50%; }
  .now .box { border-color: var(--warn); background: var(--warn); box-shadow: inset 0 0 0 2.5px var(--bg-chrome); }
  .done .box { border-color: var(--ok); background: var(--ok); color: var(--bg); }
  .aside { display: flex; gap: 1ch; margin: 0 6px; color: var(--fg-dim); font-size: 12px; }
  .aside span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .aside button { padding: 0; border: 0; background: none; color: var(--accent); }

  .console { border: 1px solid var(--border); border-radius: 16px; background: var(--bg-chrome); box-shadow: 0 8px 28px rgb(0 0 0 / 0.22); }
  .console:focus-within { border-color: color-mix(in srgb, var(--accent) 55%, var(--border)); }
  .console input { width: 100%; padding: 12px 16px 6px; border: 0; outline: 0; background: none; color: var(--fg-bright); font-size: 14px; text-overflow: ellipsis; }
  .toolbar { display: flex; align-items: center; gap: 6px; padding: 2px 8px 8px; color: var(--fg-dim); font-size: 12px; }
  .chip { display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border: 0; border-radius: 7px; background: var(--bg-surface); white-space: nowrap; }
  button.chip:hover, button.tbtn:hover { background: var(--bg-hover); color: var(--fg-bright); }
  .tbtn { display: grid; width: 28px; height: 28px; place-items: center; border: 0; border-radius: 8px; background: none; }
  .tbtn.on { color: var(--accent); }
  .round { display: grid; width: 30px; height: 30px; flex: none; place-items: center; padding: 0; border: 1px solid var(--border); border-radius: 50%; background: none; }
  .round:hover { border-color: var(--danger); color: var(--danger); }
  .send { border-color: transparent; background: var(--accent); color: var(--on-accent); }
  .send:hover { border-color: transparent; color: var(--on-accent); }
  .send:disabled { background: var(--bg-surface); color: var(--fg-faint); cursor: default; }

  .toast { position: absolute; top: 12px; right: 12px; display: grid; gap: 2px; padding: 8px 14px 8px 12px; border: 1px solid var(--border); border-left: 3px solid var(--accent); border-radius: 8px; background: var(--bg-chrome); box-shadow: 0 10px 32px rgb(0 0 0 / 0.35); color: var(--fg-dim); font-size: 12px; text-align: left; animation: rise 200ms var(--ease-out); }
  .toast strong { color: var(--fg-bright); font-weight: 600; }

  .tui .log { padding: 12px 14px; font: 13px/1.55 var(--mono); }
  .tui .column, .tui .dock { max-width: none; }
  .tui .dock { padding: 4px 14px 12px; }
  .term { font-size: 13px; }
  .banner { width: fit-content; margin-bottom: 14px; padding: 6px 14px; border: 1px solid var(--warn); border-radius: 6px; }
  .tui .you { width: auto; max-width: none; margin: 12px 0; padding: 2px 0; border: 0; border-radius: 0; background: var(--bg-surface); }
  .tui .you::before { color: var(--fg-dim); content: '> '; }
  .tui .say { padding-left: 2ch; text-indent: -2ch; }
  .tui .say::before { content: '● '; }
  .tui .icon { display: none; }
  .tui .verb::before { color: var(--ok); content: '● '; }
  .tui .out { margin-left: 0; }
  .tui .console { border-width: 1px 0; border-radius: 0; background: none; box-shadow: none; }
  .tui .console input { padding-inline: 4px; font: 13px var(--mono); }
  .ps { color: var(--accent); }
  .cursor { display: inline-block; width: 1ch; height: 1.1em; background: var(--fg); vertical-align: text-bottom; }

  @media (max-width: 1180px) { .stats { display: none; } }
  @media (max-width: 760px) {
    .window { grid-template: 30px auto minmax(0, 1fr) / minmax(0, 1fr); height: 780px; }
    aside > .task { width: auto; }
    aside { max-height: 290px; border-right: 0; border-bottom: 1px solid var(--border); }
    .closed aside { display: none; }
    .window.closed { grid-template-rows: 30px minmax(0, 1fr); }
    .notes, .side-foot, .where, .usage, .last, .ctx-chip { display: none; }
    .log { padding: 14px 14px 8px; }
    .dock { padding: 4px 10px 10px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .window, .window * { animation: none; transition: none; }
    .shimmer { background: none; color: var(--fg-dim); }
  }
</style>
