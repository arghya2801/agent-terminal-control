<script lang="ts">
  import { agents, ask, wake } from '../agent/agent.svelte';
  import Icon from '../lib/Icon.svelte';
  import { clockTime, fullTime } from '../lib/format';
  import { openPath, openUrl } from '../lib/ipc';
  import { atText, triggerOf, triggerText, type When } from './automation';
  import type { AgentTools, Automation } from '../../sidecar/protocol';
  import type { TabSummary } from '../types';

  /** What an OpenCode chat works with: MCP servers, automations, skills, plugins and what
   *  "Always allow" saved. All of it belongs to OpenCode, so its own apps show the same. */
  let { tab }: { tab: TabSummary } = $props();

  const key = $derived(tab.key);
  const s = $derived(agents[key]);
  const awake = $derived(!!s?.ready && !s.dormant && !s.exited);
  let tools = $state<AgentTools | null>(null);
  /** What an action got wrong, and what the last read of the panel did. */
  let error = $state('');
  let unread = $state('');
  /** The action that runs, such as `mcp.connect github`. */
  let busy = $state('');
  /** The button pressed once that deletes when pressed again. */
  let sure = $state('');

  async function read() {
    try {
      tools = await ask<AgentTools>(key, 'tools');
      unread = '';
    } catch (e) {
      unread = String((e as Error).message ?? e);
    }
  }
  $effect(() => {
    void s?.toolsAt;
    // An agent can make automations too, so it is read again after each turn.
    if (awake && !s?.working) void read();
  });

  async function run(what: string, args: Record<string, unknown> = {}) {
    error = sure = '';
    busy = `${what} ${args.name ?? args.id ?? ''}`;
    try {
      await ask(tab.key, what, args);
      return true;
    } catch (e) {
      error = String((e as Error).message ?? e);
      return false;
    } finally {
      busy = '';
      await read();
    }
  }
  const remove = (what: string, args: { name?: string; id?: string }) => {
    const key = `${what} ${args.name ?? args.id}`;
    if (sure === key) void run(what, args);
    else sure = key;
  };

  /** The sign-in that waits for the browser; `attempt` once OpenCode has begun it. */
  let signing = $state<{ name: string; integration: string; attempt?: string } | null>(null);
  async function signIn(name: string, integration: string) {
    error = '';
    signing = { name, integration };
    const mine = signing;
    try {
      const at = await ask<{ url: string; attempt: string }>(key, 'mcp.signIn', { integration });
      if (signing !== mine) return void ask(key, 'mcp.cancel', { integration, attempt: at.attempt }).catch(() => {});
      mine.attempt = at.attempt;
      await openUrl(at.url);
      await ask(key, 'mcp.signedIn', { integration, attempt: at.attempt });
    } catch (e) {
      // Cancelled: the attempt it waited for is gone.
      if (signing === mine) error = String((e as Error).message ?? e);
    }
    if (signing !== mine) return;
    signing = null;
    await read();
  }
  function cancelSignIn() {
    const was = signing;
    signing = null;
    if (was?.attempt) void ask(key, 'mcp.cancel', { integration: was.integration, attempt: was.attempt }).catch(() => {});
  }

  let server = $state<{ name: string; target: string; global: boolean } | null>(null);
  let plugin = $state<string | null>(null);

  /** The automation being written; `was` when it exists already. */
  let form = $state<{ was?: Automation; name: string; when: When; does: 'prompt' | 'shell'; text: string } | null>(null);
  const blank = () => ({ name: '', when: { type: 'every' as const, count: 1, unit: 'hours', at: atText(Date.now() + 3_600_000), cron: '0 9 * * 1-5' }, does: 'prompt' as const, text: '' });
  function edit(a: Automation) {
    const t = a.trigger;
    const [count = '1', unit = 'hours'] = t.type === 'every' ? t.every.split(/\s+/) : [];
    form = {
      was: a,
      name: a.name,
      when: { ...blank().when, type: t.type === 'event' ? 'every' : t.type, count: Number(count), unit: unit.replace(/s?$/, 's'), ...(t.type === 'at' ? { at: atText(Date.parse(t.at)) } : {}), ...(t.type === 'cron' ? { cron: t.cron } : {}) },
      does: a.action.type === 'shell' ? 'shell' : 'prompt',
      text: a.action.type === 'prompt' ? a.action.prompt : a.action.type === 'shell' ? a.action.command : '',
    };
  }
  async function save() {
    if (!form) return;
    const { was, name, when, does, text } = form;
    // Keeps where an existing prompt goes, as the chat or subagent it was made for.
    const kept = was?.action.type === does ? $state.snapshot(was.action) : {};
    const action = does === 'prompt' ? { ...kept, type: 'prompt', prompt: text } : { type: 'shell', command: text };
    if (await run('automation.save', { id: was?.id, name, trigger: triggerOf($state.snapshot(when)), action, here: was?.action.type !== 'prompt' })) form = null;
  }
  const STATUS = { connected: 'Connected', pending: 'Connecting', disabled: 'Disconnected', failed: 'Failed', needs_auth: 'Needs a sign-in' };
  const editable = (a: Automation) => a.trigger.type !== 'event' && a.action.type !== 'code';
  const facts = (a: Automation) =>
    [
      triggerText(a.trigger),
      a.status === 'paused' ? 'paused' : a.status === 'done' ? 'done' : a.next ? `next ${fullTime(a.next)}` : '',
      a.last ? `last ran ${clockTime(a.last)}${a.outcome === 'failed' ? ', failed' : ''}` : '',
    ].filter(Boolean).join(', ');
</script>

{#snippet act(label: string, what: string, args: Record<string, unknown>)}
  <button class="btn" disabled={!!busy} onclick={() => run(what, args)}>{label}</button>
{/snippet}
{#snippet del(label: string, what: string, args: { name?: string; id?: string })}
  <button class="btn" class:sure={sure === `${what} ${args.name ?? args.id}`} disabled={!!busy} onclick={() => remove(what, args)}>{sure === `${what} ${args.name ?? args.id}` ? `${label}?` : label}</button>
{/snippet}

{#if !s || s.exited}
  <p class="note">{s ? 'Resume the chat to see its tools.' : 'Open this tab as a chat to see its tools.'}</p>
{:else if s.dormant}
  <p class="note">This chat is asleep, to free memory.</p>
  <button class="btn" onclick={() => wake(tab.key)}>Wake it</button>
{:else if !tools}
  <p class="note">{unread || 'Asking OpenCode'}</p>
{:else}
  {#if error || unread}<p class="err" role="alert">{error || unread}</p>{/if}

  <section>
    <h2>MCP servers <button class="btn" onclick={() => (server = server ? null : { name: '', target: '', global: false })}>{server ? 'Cancel' : 'Add'}</button></h2>
    {#if server}
      {@const v = server}
      <form onsubmit={async (e) => { e.preventDefault(); if (await run('mcp.add', { ...v, name: v.name.trim() })) server = null; }}>
        <label>Name<input {@attach (el) => el.focus()} bind:value={v.name} spellcheck="false" placeholder="github" /></label>
        <label>URL or command<input bind:value={v.target} spellcheck="false" placeholder="https://… or npx -y some-server" /></label>
        <label class="check"><input type="checkbox" bind:checked={v.global} /> In every project, not only this one</label>
        <button class="btn primary" disabled={!v.name.trim() || !v.target.trim() || !!busy}>{busy.startsWith('mcp.add') ? 'Adding' : 'Add'}</button>
      </form>
    {/if}
    {#each tools.mcp as m (m.name)}
      <div class="item">
        <span class="dot {m.status}" aria-hidden="true"></span>
        <span class="text"><strong>{m.name}</strong><span title={m.error}>{signing?.name === m.name ? 'Finish the sign-in in your browser' : STATUS[m.status]}{m.status === 'failed' && m.error ? `: ${m.error}` : ''}</span></span>
        {#if signing?.name === m.name}<button class="btn" onclick={cancelSignIn}>Cancel</button>
        {:else if m.status === 'needs_auth' && m.integration}<button class="btn" disabled={!!signing} onclick={() => signIn(m.name, m.integration!)}>Sign in</button>
        {:else if m.status === 'connected' || m.status === 'pending'}{@render act('Disconnect', 'mcp.disconnect', { name: m.name })}
        {:else}{@render act(m.status === 'failed' ? 'Try again' : 'Connect', 'mcp.connect', { name: m.name })}{/if}
      </div>
    {:else}
      <p class="note">None. ATC's own tools need no server here.</p>
    {/each}
  </section>

  <section>
    <h2>Automations <button class="btn" onclick={() => (form = form ? null : blank())}>{form ? 'Cancel' : 'New'}</button></h2>
    {#if form}
      {@const f = form}
      <form onsubmit={(e) => (e.preventDefault(), void save())}>
        <label>Name<input {@attach (el) => el.focus()} bind:value={f.name} /></label>
        <label>When
          <span class="pair">
            <select bind:value={f.when.type} aria-label="When"><option value="every">Every</option><option value="at">Once at</option><option value="cron">Cron</option></select>
            {#if f.when.type === 'every'}
              <input type="number" min="1" bind:value={f.when.count} aria-label="How many" />
              <select bind:value={f.when.unit} aria-label="Unit"><option value="minutes">minutes</option><option value="hours">hours</option><option value="days">days</option></select>
            {:else if f.when.type === 'at'}<input type="datetime-local" bind:value={f.when.at} aria-label="Date and time" />
            {:else}<input bind:value={f.when.cron} spellcheck="false" aria-label="Cron expression" title="Minute, hour, day, month, weekday" />{/if}
          </span>
        </label>
        <label>What
          <select bind:value={f.does}><option value="prompt">Send a message to {f.was?.action.type === 'prompt' ? 'its' : 'this'} chat</option><option value="shell">Run a command</option></select>
        </label>
        <textarea rows="3" bind:value={f.text} aria-label={f.does === 'prompt' ? 'Message' : 'Command'} placeholder={f.does === 'prompt' ? 'Check whether CI passed and fix what failed' : 'git fetch --all'}></textarea>
        {#if f.does === 'shell'}<p class="note">OpenCode's permission settings must allow the command, since nobody is there to ask.</p>{/if}
        <button class="btn primary" disabled={!f.name.trim() || !f.text.trim() || !!busy}>Save</button>
      </form>
    {/if}
    {#each tools.automations as a (a.id)}
      <div class="item tall">
        <span class="dot {a.status === 'active' ? 'connected' : 'disabled'}" aria-hidden="true"></span>
        <span class="text">
          <strong>{a.name}</strong><span title={a.output}>{facts(a)}</span>
          {#if a.directory.toLowerCase() !== tab.cwd?.toLowerCase()}<span title={a.directory}>{a.directory}</span>{/if}
          <span class="acts">
            {@render act('Run now', 'automation.run', { id: a.id })}
            {#if a.status === 'paused'}{@render act('Resume', 'automation.resume', { id: a.id })}{:else if a.status === 'active'}{@render act('Pause', 'automation.pause', { id: a.id })}{/if}
            {#if editable(a)}<button class="btn" onclick={() => edit(a)}>Edit</button>{/if}
            {@render del('Delete', 'automation.delete', { id: a.id })}
          </span>
        </span>
      </div>
    {:else}
      <p class="note">None. OpenCode's server stays on while an automation is active, also after ATC closes.</p>
    {/each}
  </section>

  <section>
    <h2>Plugins <span class="acts">{#if tools.plugins.some((p) => p.package)}{@render act('Check for updates', 'plugin.check', {})}{/if}<button class="btn" onclick={() => (plugin = plugin === null ? '' : null)}>{plugin === null ? 'Add' : 'Cancel'}</button></span></h2>
    {#if plugin !== null}
      <form onsubmit={async (e) => { e.preventDefault(); if (await run('plugin.add', { name: plugin!.trim() })) plugin = null; }}>
        <label>npm or Git package<input {@attach (el) => el.focus()} bind:value={plugin} spellcheck="false" /></label>
        <p class="note">A plugin is code that runs with your rights, in every project.</p>
        <button class="btn primary" disabled={!plugin?.trim() || !!busy}>{busy.startsWith('plugin.add') ? 'Installing' : 'Install'}</button>
      </form>
    {/if}
    {#each tools.plugins as p (p.name)}
      <div class="item">
        <span class="dot {p.error ? 'failed' : 'connected'}" aria-hidden="true"></span>
        <span class="text"><strong title={p.name}>{p.name}</strong><span title={p.error}>{p.error ? `Failed: ${p.error}` : [p.version, p.updating ? 'updating' : p.outdated ? 'update available' : ''].filter(Boolean).join(', ') || (p.package ? 'On' : 'From a local file')}</span></span>
        {#if p.outdated && !p.updating}{@render act('Update', 'plugin.update', { name: p.name })}{/if}
        {#if p.package}{@render del('Remove', 'plugin.remove', { name: p.name })}{/if}
      </div>
    {:else}
      <p class="note">None installed.</p>
    {/each}
  </section>

  <section>
    <h2>Always allowed</h2>
    {#each tools.saved as r (r.id)}
      <div class="item"><span class="text"><strong>{r.action}</strong><span title={r.resource}>{r.resource}</span></span>{@render del('Remove', 'saved.remove', { id: r.id })}</div>
    {:else}
      <p class="note">Nothing yet. "Always allow" on a permission card adds to this list.</p>
    {/each}
  </section>

  <details>
    <summary><Icon name="chevron" size={12} />Skills <span class="count">{tools.skills.length}</span></summary>
    <p class="note">Type <kbd>/</kbd> and its name in the message box to use one.</p>
    {#each tools.skills as k (k.id)}
      <div class="item"><span class="text"><strong>{k.id}</strong><span title={k.description}>{k.description}</span></span>{#if k.path}<button class="btn" onclick={() => openPath(k.path!).catch((e) => (error = String(e)))}>Open</button>{/if}</div>
    {/each}
  </details>
{/if}

<style>
  section,
  details {
    margin-bottom: 22px;
  }
  h2,
  summary {
    display: flex;
    min-height: 26px;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin: 0 0 6px;
    color: var(--fg-dim);
    font-size: calc(12px * var(--ui-scale, 1));
    font-weight: 600;
  }
  summary {
    justify-content: flex-start;
    cursor: pointer;
    list-style: none;
  }
  details[open] summary > :global(svg) {
    transform: rotate(90deg);
  }
  .count {
    font-weight: 400;
  }
  .item {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 5px 0;
  }
  .item.tall {
    align-items: flex-start;
  }
  .text {
    display: grid;
    flex: 1;
    min-width: 0;
    gap: 2px;
  }
  .text > strong,
  .text > span:not(.acts) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .text > strong {
    font-weight: 500;
  }
  .text > span:not(.acts),
  .note {
    color: var(--fg-dim);
  }
  .tall .text > span:not(.acts) {
    white-space: normal;
  }
  .note {
    margin: 0 0 8px;
    line-height: 1.5;
  }
  .err {
    margin: 0 0 14px;
    color: var(--danger);
    overflow-wrap: anywhere;
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .tall .acts {
    margin-top: 4px;
  }
  .dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--fg-faint);
  }
  .tall .dot {
    margin-top: 6px;
  }
  .dot.connected {
    background: var(--ok);
  }
  .dot.failed {
    background: var(--danger);
  }
  .dot.needs_auth,
  .dot.pending {
    background: var(--warn);
  }
  form {
    display: grid;
    gap: 10px;
    margin-bottom: 12px;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: calc(8px * var(--radius-scale, 1));
  }
  form .btn {
    justify-self: start;
  }
  form .note {
    margin: 0;
  }
  label {
    display: grid;
    gap: 4px;
    color: var(--fg-dim);
  }
  label.check {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  .pair {
    display: flex;
    gap: 6px;
  }
  .pair input {
    flex: 1;
    min-width: 0;
  }
  input:not([type='checkbox']),
  select,
  textarea {
    box-sizing: border-box;
    min-width: 0;
    padding: 5px 8px;
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    background: var(--bg);
    color: var(--fg);
    font: inherit;
  }
  textarea {
    resize: vertical;
  }
  .btn {
    flex: none;
    padding: 3px 10px;
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    background: var(--bg-surface);
    color: var(--fg);
    font: inherit;
    font-weight: 400;
    cursor: pointer;
  }
  .btn:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .btn.sure {
    border-color: var(--danger);
    color: var(--danger);
  }
  .btn:focus-visible,
  summary:focus-visible,
  input:focus-visible,
  select:focus-visible,
  textarea:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent);
    outline-offset: -1px;
  }
</style>
