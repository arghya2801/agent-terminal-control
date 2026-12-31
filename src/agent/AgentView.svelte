<script lang="ts">
  import { onDestroy, onMount, setContext, untrack } from 'svelte';
  import Composer from './Composer.svelte';
  import Markdown from './Markdown.svelte';
  import AgentMessage from './AgentMessage.svelte';
  import Said from './Said.svelte';
  import PromptRail from './PromptRail.svelte';
  import RequestCard from './RequestCard.svelte';
  import { MODES } from './delegate';
  import ToolLine, { toolIcon, toolStatus } from './ToolLine.svelte';
  import ChipMenu, { type MenuItem, type MenuSection } from './ChipMenu.svelte';
  import Icon from '../lib/Icon.svelte';
  import ModelIcon from '../lib/ModelIcon.svelte';
  import ProviderIcon from '../lib/ProviderIcon.svelte';
  import ConfirmDialog from '../lib/ConfirmDialog.svelte';
  import { agents, answer, ask, queuedImages, catalog, interrupt, askBtw, redo, runShell, sendNow, stopTask, switchAccount, knownCommands, listFiles, resume, resumeAfterLimit, rewind, send, wake, setEffort, setMode, setModel, setWindow, switchProvider } from './agent.svelte';
  import { attachments, drafts, quotesOf } from './quotes.svelte';
  import type { Attached } from './stash.svelte';
  import { activity, blocks, isComment, splitQuotes, withQuotes, STANDALONE, summarize, thoughtLine, type Block } from './work';
  import GiveSecret from './GiveSecret.svelte';
  import { families, keptEffort, versionOf } from './models';
  import { RESET_SLACK } from './idle';
  import { getActiveKey, queuePrompt } from '../terminal/manager';
  import { enabledAgents, PROVIDERS, providerName } from '../lib/agents';
  import { clockTime, fullTime } from '../lib/format';
  import { pageZoom } from '../lib/desktop';
  import { cacheTtl, formatTokens, switchNote } from '../lib/costs';
  import { modelInputPrices } from '../lib/ipc';
  import { accountLabel, accountState, appState, runtimeDownload, saveSettings } from '../lib/stores.svelte';
  import { viewer } from '../lib/viewed.svelte';
  const mb = (n: number) => Math.round(n / 1e6);
  import type { Answer, BackgroundTask, ChatItem, Model } from '../../sidecar/protocol';
  import type { AgentProvider, TabKey } from '../types';

  /** `queued`: a message waiting for the turn to end (the tab's queue, shared with the Open view).
   *  `ctx` and `lastMs`: the session's context size and when its transcript last changed. */
  let { tabKey, provider, cwd, queued, ctx, lastMs, onTerminal, onNewSession, onFork, onWorktree }: {
    tabKey: TabKey;
    provider: AgentProvider;
    cwd: string | null;
    queued: string | null;
    ctx?: { used: number; window: number; first?: number };
    lastMs?: number;
    onTerminal: () => void;
    onNewSession?: (model: string) => void;
    /** OpenCode: a new chat with the conversation up to before `prompt`. */
    onFork: (prompt: ChatItem) => void;
    /** OpenCode: this chat moves to a worktree just made there, with what is in its box. */
    onWorktree: (directory: string, text: string, images: Attached[]) => void;
  } = $props();

  setContext('cwd', () => cwd);
  const name = $derived(providerName(provider));
  const s = $derived(agents[tabKey]);
  const request = $derived(s?.requests[0]);
  // The CLI reports the full model id; the picker lists aliases that resolve to one.
  // Claude's `default` alias is shown as the family it stands for, so prefer that alias.
  const model = $derived.by(() => {
    if (!s) return '';
    const exact = s.models.find((m) => m.id === s.model);
    const resolved = exact?.resolved ?? s.model;
    const named = s.models.find((m) => m.id !== 'default' && /^[a-z]+$/.test(m.id) && m.resolved === resolved);
    return (exact?.id === 'default' || !exact ? named?.id : exact.id) ?? exact?.id ?? s.model ?? s.models[0]?.id ?? '';
  });
  const current = $derived(s?.models.find((m) => m.id === model));
  const chipLabel = $derived(current?.label ?? model);

  // Until the first message the picker offers every agent's models; picking another agent's
  // moves the tab to it. After that the conversation belongs to one CLI.
  let others = $state<Partial<Record<AgentProvider, Model[]>>>({});
  const rest = $derived(enabledAgents(appState.settings).filter((p) => p !== provider));
  $effect(() => {
    let stale = false;
    others = {};
    if (s?.fresh && s.ready) for (const p of rest) catalog(p).then((m) => void (stale || (others = { ...others, [p]: m })), () => {});
    return () => (stale = true);
  });
  const costs = $derived(appState.settings?.cost);
  const apiKey = $derived(accountState.list.find((a) => a.id === s?.account)?.kind === 'apiKey');
  let minute = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (minute = Date.now()), 30_000);
    return () => clearInterval(t);
  });
  const idle = $derived(!lastMs || s?.working ? 0 : Math.max(0, minute - lastMs));
  let prices = $state<Record<string, number>>({});
  $effect(() => {
    const ids = provider === 'claude' ? [...new Set((s?.models ?? []).map((m) => m.resolved ?? m.id))] : [];
    let stale = false;
    if (ids.length) modelInputPrices(ids).then((p) => void (stale || (prices = p)), () => {});
    return () => (stale = true);
  });
  /** What switching to `m` costs, said on its row (#290). */
  const switchHint = (m: Model | undefined) =>
    provider === 'claude' && costs?.switchHint && ctx && lastMs && s && !s.fresh && m ? switchNote(ctx.used, prices[m.resolved ?? m.id], idle, apiKey, costs.longCache) : '';
  const bigContext = $derived(!!onNewSession && !!costs?.newSessionAbove && !!s && !s.fresh && (ctx?.used ?? 0) > costs.newSessionAbove);
  let inNew = $state(false);
  const compactHint = $derived.by(() => {
    if (provider !== 'claude' || !costs?.compactHint || !ctx || !lastMs || !s || s.working || s.exited || ctx.used < costs.compactAbove) return null;
    const ttl = cacheTtl(apiKey, costs.longCache);
    return idle >= (ttl * 5) / 6 && idle < ttl ? Math.ceil((ttl - idle) / 60_000) : null;
  });
  let compactDismissed = $state(0);
  function pick(value: string) {
    const at = value.indexOf(':');
    const [p, id] = [value.slice(0, at) as AgentProvider, value.slice(at + 1)];
    if (inNew && p === provider && onNewSession) {
      inNew = false;
      return onNewSession(id);
    }
    if (p !== provider) return switchProvider(tabKey, p, id);
    setModel(tabKey, id);
    // An effort the new model does not take would fail its next request.
    if (s && s.effort !== keptEffort(s.effort, s.models.find((m) => m.id === id))) setEffort(tabKey, null);
  }
  /** The picker: a section per agent, one row per family (Opus, Sonnet, Sol...). A row picks
   *  the family's latest; its arrow lists the older versions. */
  const modelSections = $derived.by((): MenuSection[] => {
    const lists: Partial<Record<AgentProvider, Model[]>> = { ...others, [provider]: s?.models };
    const icons = { claude: claudeIcon, codex: codexIcon, opencode: opencodeIcon };
    // OpenCode lists its models once its server runs, which only picking it starts.
    const waits = !!s?.fresh && rest.includes('opencode') && !lists.opencode?.length;
    return PROVIDERS.filter((p) => lists[p]?.length || (p === 'opencode' && waits)).map((p) => ({
      title: providerName(p),
      icon: icons[p],
      itemIcon: p === 'opencode' ? modelIcon : undefined,
      items: !lists[p]?.length ? [{ value: 'opencode:', label: 'Start OpenCode', description: 'Lists its models once it runs' }] : families(p, lists[p]!).map((f) => ({
        value: `${p}:${f.latest.id}`,
        label: f.name,
        description: f.latest.description,
        badge: f.version,
        note: p === provider && f.latest.id !== model ? switchHint(f.latest) : undefined,
        sub: f.older.map((o) => ({ value: `${p}:${o.id}`, label: o.label, description: o.description, badge: versionOf(p, o), note: p === provider && o.id !== model ? switchHint(o) : undefined })),
      })),
    }));
  });
  const MODE_HELP: Record<string, string> = {
    build: "Edits files and runs commands, as OpenCode's permission settings allow",
    default: 'Asks before edits and commands',
    acceptEdits: 'Edits files without asking; asks before commands',
    plan: 'Reads and plans; changes nothing until you approve',
    auto: 'Approves safe actions itself and asks about the rest',
    bypassPermissions: 'Never asks',
    'read-only': 'Reads files; asks before editing or running anything',
    workspace: 'Edits and runs commands in the project; asks before going outside it',
    'full-access': 'Edits and runs anything, anywhere, without asking',
  };
  const EFFORTS: Record<string, string> = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra' };
  let giving = $state(false);
  const effortName = (e: string) => EFFORTS[e] ?? e;

  /** A prompt, then everything the agent did for it, then how the turn ended. */
  interface Turn { prompt: ChatItem | null; steps: ChatItem[]; end: ChatItem | null }
  /** Earlier turns keep their objects while unchanged, so only the last one re-renders. */
  let prevTurns: Turn[] = [];
  const sameTurn = (a: Turn, b: Turn) => a.prompt === b.prompt && a.end === b.end && a.steps.length === b.steps.length && a.steps.every((x, i) => x === b.steps[i]);
  const turns = $derived.by(() => {
    const out: Turn[] = [];
    for (const it of s?.items ?? []) {
      // A subagent's prompt is a step of the call that started it.
      if (it.kind === 'user' && !it.parent) {
        out.push({ prompt: it, steps: [], end: null });
        continue;
      }
      let t = out.at(-1);
      if (!t || t.end) out.push((t = { prompt: null, steps: [], end: null }));
      if (it.kind === 'turn') t.end = it;
      else t.steps.push(it);
    }
    for (let i = 0; i < out.length - 1; i++) if (prevTurns[i] && sameTurn(prevTurns[i], out[i])) out[i] = prevTurns[i];
    return (prevTurns = out);
  });
  /** A turn's tool calls' own steps, by the call's id. */
  function childrenOf(steps: ChatItem[]): Map<string, ChatItem[]> {
    const m = new Map<string, ChatItem[]>();
    for (const x of steps) {
      if (!x.parent) continue;
      const list = m.get(x.parent);
      if (list) list.push(x);
      else m.set(x.parent, [x]);
    }
    return m;
  }
  const history = $derived(turns.flatMap((t) => (t.prompt?.text ? [t.prompt.text] : [])));
  const interrupted = (t: Turn) => t.steps.some((x) => x.kind === 'notice' && x.text === 'Interrupted');
  /** The turn's conclusion: top-level text after its last tool call, once the turn finished
   *  rather than stopped. None when it did no tool work: then all of its text is the reply. */
  function answerIds(t: Turn): Set<string> {
    const top = t.steps.filter((x) => !x.parent);
    const last = top.findLastIndex((x) => x.kind === 'tool' && x.tool !== 'show_html');
    if (!t.end || last < 0 || interrupted(t)) return new Set();
    return new Set(top.slice(last + 1).filter((x) => x.kind === 'assistant' && x.text).map((x) => x.id));
  }

  /** Groups the user opened or closed; others follow `live`: the run being worked on stays
   *  open, and folds once something comes after it. */
  let opened = $state<Record<string, boolean>>({});
  /** Whether calls may still run: in the turn being worked on, or a `!command`, which has none. */
  const going = (items: ChatItem[], live: boolean) => live || items.some((i) => s?.background.some((x) => x.id === i.id));
  const groupStatus = (b: Block & { kind: 'group' }, live: boolean) => {
    const all = b.items.filter((it) => !it.declined).map((it) => toolStatus(it, live));
    return all.includes('running') ? 'running' : all.includes('failed') ? 'failed' : all.includes('stopped') ? 'stopped' : 'done';
  };

  // The turn timer, ticking only while the agent works or something runs in the background.
  let now = $state(Date.now());
  $effect(() => {
    if (!s?.working && !s?.background.length) return;
    now = Date.now();
    const t = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(t);
  });
  const clock = (ms: number) => {
    const sec = Math.max(0, Math.round(ms / 1000));
    return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s`;
  };
  const cost = (usd?: number) => (usd ? `$${usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}` : '');
  /** A turn's tokens and cost, on hover over its last line (#286). */
  const usage = (end: ChatItem | null) => {
    const t = end?.tokens;
    if (!t) return undefined;
    const lines = [`Input ${formatTokens(t.input)}`, `Cache read ${formatTokens(t.cacheRead)}`, `Cache write ${formatTokens(t.cacheWrite)}`, `Output ${formatTokens(t.output)}`];
    return [...lines, ...(end?.costUsd ? [`Cost ${cost(end.costUsd)}`] : [])].join('\n');
  };
  // For screen readers: state changes only, not the streaming text.
  const announce = $derived(
    !s ? '' : s.exited ? `${name} stopped` : request ? `${name} is waiting on you` : s.working ? `${name} is working` : turns.length ? `${name} finished` : '',
  );
  const status = $derived(
    !s || s.exited ? '' : request ? 'Waiting on you' : s.working || s.ready || s.dormant ? '' : 'Starting',
  );

  // Follow the end unless the user has scrolled up. On any resize, not on new items: text
  // streams into an item without adding one, and a request card shrinks the list.
  let list = $state<HTMLDivElement>();
  let stuck = $state(true);
  let lastTop = 0;
  function onScroll(el: HTMLDivElement) {
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) stuck = true;
    else if (el.scrollTop < lastTop) stuck = false;
    lastTop = el.scrollTop;
  }
  function follow() {
    stuck = true;
    list?.scrollTo({ top: list.scrollHeight });
  }
  /** A turn's prompt to the top of the list. Turns offscreen have a guessed height until they
   *  are laid out, so it settles over a few frames. */
  function jumpTurn(i: number, tries = 4) {
    const el = list?.querySelectorAll('.turn')[i];
    if (!list || !el) return;
    stuck = false;
    const y = el.getBoundingClientRect().top - list.getBoundingClientRect().top - 8;
    if (Math.abs(y) > 1) list.scrollBy({ top: y });
    if (tries) requestAnimationFrame(() => jumpTurn(i, tries - 1));
  }
  /** Alt+Up and Alt+Down: the previous or next prompt to the top of the list (#251). */
  function jumpPrompt(e: KeyboardEvent) {
    if (!e.altKey || e.ctrlKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || !list) return;
    e.preventDefault();
    const top = list.getBoundingClientRect().top + 8;
    const ys = [...list.querySelectorAll('.you')].map((el) => el.getBoundingClientRect().top - top);
    const y = e.key === 'ArrowDown' ? ys.find((v) => v > 1) : ys.findLast((v) => v < -1);
    if (y === undefined) return e.key === 'ArrowDown' && follow();
    stuck = false;
    list.scrollBy({ top: y });
  }
  $effect(() => {
    const el = list;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (stuck) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    ro.observe(el.firstElementChild!);
    return () => ro.disconnect();
  });
  onMount(() => {
    if (getActiveKey() === tabKey) (list?.parentElement?.querySelector('textarea') as HTMLTextAreaElement | null)?.focus();
  });

  const forked = splitQuotes(untrack(() => drafts[tabKey]) ?? '');
  let draft = $state(forked.text);
  let attached = $state<Attached[]>(untrack(() => attachments[tabKey]) ?? []);
  /** Cited text that goes in front of the draft. */
  const quotes = $derived(quotesOf[tabKey] ?? []);
  const setQuotes = (q: string[]) => void (quotesOf[tabKey] = q);
  untrack(() => {
    if (forked.quotes.length) setQuotes(forked.quotes);
    delete drafts[tabKey];
    delete attachments[tabKey];
  });
  onDestroy(() => delete quotesOf[tabKey]);
  // Names starting `__` are the CLI's own plumbing, not something to type.
  const BTW = $derived({ name: '/btw', description: `Ask a side question; ${name} keeps working and the answer stays out of the conversation`, hint: '<question>' });
  /** OpenCode's own screen has these too, but its server doesn't list them. */
  const HISTORY = [{ name: '/undo', description: 'Go back to before your last message, files included' }, { name: '/redo', description: 'Bring back what a rewind took' }, { name: '/fork', description: 'Carry on in a new chat with a copy of this one' }];
  const listed = $derived((s?.ready ? s.commands : knownCommands(provider, cwd ?? '')).filter((c) => !c.name.startsWith('/__')));
  const commands = $derived([...(provider !== 'codex' && !listed.some((c) => c.name === '/btw') ? [BTW] : []), ...(provider === 'opencode' ? HISTORY : []), ...listed, ...(s?.files ?? []).map((f) => ({ name: `@${f}`, description: '' }))]);
  const plan = $derived(s?.plan ?? []);
  const doneSteps = $derived(plan.filter((p) => p.status === 'done').length);
  let planOpen = $state(true);
  // While a card waits the list starts folded, so the card has the room; it still opens.
  let planWhileAsked = $state(false);
  $effect(() => {
    void request?.id;
    planWhileAsked = false;
  });
  const tasksOpen = $derived(request ? planWhileAsked : planOpen);
  let bgOpen = $state(false);
  const bgLine = (b: BackgroundTask) => [b.tool && `last ran ${b.tool}`, b.tools && `${b.tools} tool calls`, clock(now - b.since)].filter(Boolean).join(', ');

  // Answering removes the focused card; focus goes to the next card or the box, not to nothing.
  let dock = $state<HTMLDivElement>();
  let refocus = false;
  function reply(id: string, a: Answer) {
    refocus = !!(document.activeElement as HTMLElement | null)?.closest('.card');
    answer(tabKey, id, a);
  }
  $effect(() => {
    void request?.id;
    if (!refocus) return;
    refocus = false;
    queueMicrotask(() => ((dock?.querySelector('.card') ?? dock?.querySelector('textarea')) as HTMLElement | null)?.focus());
  });
  function cycleMode() {
    if (!s?.modes.length || !s.mode) return;
    setMode(tabKey, s.modes[(s.modes.indexOf(s.mode) + 1) % s.modes.length]);
  }
  const hideTools = $derived(!!appState.settings?.ui.hideToolCalls);
  const hideTurnUsage = $derived(!!appState.settings?.ui.hide?.includes('turn-usage'));
  const hidden = (x: ChatItem) => hideTools && (!!x.parent || (x.kind === 'tool' && !STANDALONE.test(x.tool ?? '')));
  const shown = (steps: ChatItem[]) => steps.filter((x) => !hidden(x));
  function toggleTools() {
    if (appState.settings) saveSettings({ ...appState.settings, ui: { ...appState.settings.ui, hideToolCalls: !hideTools } });
  }
  let rewinding = $state<ChatItem | null>(null);
  /** The rewound message back in the box, unless something is being written there. */
  function goBack(p: ChatItem) {
    rewind(tabKey, p);
    const was = splitQuotes(p.text ?? '');
    setQuotes(was.quotes);
    draft = was.text;
    undoneText = p.text ?? '';
  }
  let undoneText = '';
  function bringBack() {
    redo(tabKey);
    if (withQuotes(quotes, draft) !== undoneText) return;
    setQuotes([]);
    draft = '';
  }
  /** Commands the page runs itself. True when `text` was one. */
  function own(text: string): boolean {
    const btw = provider !== 'codex' && /^\/btw\s+([\s\S]+)/.exec(text);
    if (btw) return askBtw(tabKey, btw[1].trim()), true;
    if (provider !== 'opencode') return false;
    const command = /^!\s*([\s\S]*)/.exec(text)?.[1].trim();
    if (command) return follow(), runShell(tabKey, command), true;
    const p = turns.findLast((t) => t.prompt)?.prompt;
    if (text === '/redo') return s?.undone ? bringBack() : void (appState.error = 'There is no rewind to undo'), true;
    if (text === '/undo') return p && canRewind(p) ? goBack(p) : void (appState.error = s?.working ? 'Stop the turn first, then undo' : 'There is nothing to undo'), true;
    if (text === '/fork') return onFork({ id: '', kind: 'user' }), true;
    return false;
  }

  /** The name being typed for a new worktree; null when not asked for. */
  let worktree = $state<string | null>(null);
  let making = $state(false);
  async function makeWorktree() {
    making = true;
    try {
      const { directory } = await ask<{ directory: string }>(tabKey, 'worktree', { name: worktree });
      onWorktree(directory, withQuotes(quotes, draft), $state.snapshot(attached));
    } catch (e) {
      appState.error = `Can't make the worktree: ${(e as Error).message}`;
    }
    making = false;
  }
  // Codex commands such as /undo start no turn, so there is nothing to go back to.
  const canRewind = (p: ChatItem) => !!s && !s.working && !s.exited && (provider === 'claude' || !!p.turn);
  function blockRewind(id?: string): ChatItem | null {
    const p = id ? s?.items.find((x) => x.id === id && x.kind === 'user') : undefined;
    return p && canRewind(p) ? p : null;
  }

  /** Text selected in the agent's side or a proposed plan, and where Cite shows for it (#413). */
  let cite = $state<{ text: string; x: number; y: number } | null>(null);
  let root = $state<HTMLDivElement>();
  function offerCite() {
    const sel = getSelection();
    const quotable = (n: Node | null) => !!n && !!root?.contains(n) && !!(n instanceof Element ? n : n.parentElement)?.closest('.work, .plan');
    const text = sel && !sel.isCollapsed && quotable(sel.anchorNode) && quotable(sel.focusNode) ? sel.toString().trim() : '';
    if (!text || !root || !s || s.exited) return void (cite = null);
    const at = [...sel!.getRangeAt(0).getClientRects()].at(-1);
    const from = root.getBoundingClientRect();
    const zoom = pageZoom();
    if (at) cite = { text, x: Math.min(at.right - from.left, from.width - 80 * zoom) / zoom, y: Math.min(at.bottom - from.top, from.height - 40 * zoom) / zoom };
  }
  function addQuote() {
    if (!cite) return;
    setQuotes([...quotes, cite.text]);
    cite = null;
    getSelection()?.removeAllRanges();
    dock?.querySelector('textarea')?.focus();
  }

  let copied = $state<string | null>(null);
  async function copy(text: string, id: string) {
    if (!(await navigator.clipboard.writeText(text).then(() => true, () => false))) {
      appState.error = 'Could not copy to the clipboard';
      return;
    }
    copied = id;
    setTimeout(() => copied === id && (copied = null), 1500);
  }
</script>

{#if rewinding}
  {@const p = rewinding}
  <ConfirmDialog
    confirmLabel="Rewind"
    onConfirm={() => {
      goBack(p);
      rewinding = null;
    }}
    onCancel={() => (rewinding = null)}
  >
    {#if provider !== 'codex'}
      Rewind to before this message? Files {name} changed since then go back to how they were, and the conversation after it is dropped.
    {:else}
      Rewind to before this message? The conversation after it is dropped. Files stay as they are, since Codex can't undo its edits.
    {/if}
    The message goes back in the box.{#if provider === 'opencode'}{' '}You can redo this until you send the next one.{/if}
  </ConfirmDialog>
{/if}

{#snippet claudeIcon()}<ProviderIcon provider="claude" />{/snippet}
{#snippet codexIcon()}<ProviderIcon provider="codex" />{/snippet}
{#snippet opencodeIcon()}<ProviderIcon provider="opencode" />{/snippet}
{#snippet modelIcon(it: MenuItem)}<ModelIcon model={it.value} size={16} />{/snippet}
{#snippet contextPanel()}
  {#if ctx}
    {@const fill = ctx.used / ctx.window}
    <div class="context">
      <span class="meter" class:high={fill >= 0.8} role="img" aria-label="{Math.round(fill * 100)}% full"><span style:width="{Math.min(100, fill * 100)}%"></span></span>
      <dl>
        <dt>Used</dt><dd>{formatTokens(ctx.used)}</dd>
        <dt>Left</dt><dd>{formatTokens(Math.max(0, ctx.window - ctx.used))}</dd>
        <dt>Window</dt><dd>{formatTokens(ctx.window)}</dd>
        {#if ctx.first}<dt title="System prompt, CLAUDE.md or AGENTS.md, skills, MCP tools and your first message">First request</dt><dd>{formatTokens(ctx.first)}</dd>{/if}
      </dl>
      <p class="locked">Tokens as of the latest request.</p>
    </div>
  {/if}
{/snippet}
{#snippet modelFooter()}
  {#if s && current?.efforts?.length}
    <div class="effort" role="group" aria-label="Reasoning effort">
      <span class="lbl">Effort{provider === 'codex' ? ', from the next message' : ''}</span>
      <div class="seg">
        <button class:on={!s.effort} onclick={() => setEffort(tabKey, null)} title={provider === 'claude' ? 'No effort passed: Claude uses effortLevel from ~/.claude/settings.json, else the model default' : provider === 'codex' ? 'No effort passed: Codex uses its config.toml, else the model default' : 'No effort passed: OpenCode uses the model default'}>{current.defaultEffort ? `CLI default (${effortName(current.defaultEffort).toLowerCase()})` : 'CLI default'}</button>
        {#each current.efforts as e (e)}
          <button class:on={s.effort === e} onclick={() => setEffort(tabKey, e)}>{effortName(e)}</button>
        {/each}
      </div>
      {#if switchHint(current)}<p class="locked">{switchHint(current)}</p>{/if}
    </div>
  {/if}
  {#if s && provider === 'claude'}
    {@const busy = s.working || s.background.length > 0 || s.requests.length > 0}
    <div class="effort" role="group" aria-label="Context window">
      <span class="lbl">Context window for this chat</span>
      <div class="seg">
        <button class:on={!s.window} disabled={busy} onclick={() => setWindow(tabKey, null)} title="The model's own, or what Settings > Claude says">CLI default</button>
        {#each [200_000, 400_000, 700_000] as n (n)}
          <button class:on={s.window === n} disabled={busy} onclick={() => setWindow(tabKey, n)} title="Compact the conversation as it nears {n / 1000}K tokens">{n / 1000}K</button>
        {/each}
      </div>
      {#if s.window && ctx && ctx.used > s.window}<p class="locked">The conversation is already longer, so Claude compacts it at your next message.</p>{/if}
      {#if busy}<p class="locked">You can change this once the agent stops.</p>{/if}
    </div>
  {/if}
  {#if bigContext}
    <label class="locked"><input type="checkbox" bind:checked={inNew} /> Switch in a new session: picking a model starts a new session from a short handoff of this one</label>
  {/if}
  {#if s && !s.fresh}<p class="locked">This conversation stays on {name}. {#if rest.length}A new tab can use {rest.map(providerName).join(' or ')}.{/if}</p>{/if}
{/snippet}

<!-- The selection a click clears is still there during its pointerup. -->
<svelte:document onpointerup={() => setTimeout(offerCite)} onkeyup={(e) => (e.shiftKey || cite) && offerCite()} />
<!-- svelte-ignore a11y_no_static_element_interactions (keys bubbling up from the list and the box) -->
<div
  class="agent"
  bind:this={root}
  onkeydown={jumpPrompt}
  style:--mono={appState.settings?.ui.codeFontFamily?.trim() || appState.settings?.terminal.fontFamily}
  style:--mono-size="{Math.max(11, (appState.settings?.terminal.fontSize ?? 13) - 1)}px"
  style:--chat-scale={(appState.settings?.ui.chatFontSize || 13) / 13}
  style:font-family={appState.settings?.ui.chatFontFamily?.trim() || null}
>
  <div class="list" bind:this={list} onscroll={(e) => ((cite = null), onScroll(e.currentTarget))}>
    <div class="column">
      {#if (s?.ready || s?.dormant) && !turns.length}
        <div class="empty">
          <span class="mark"><ProviderIcon {provider} size={20} /></span>
          <p class="lead">Ask {name} anything</p>
          <p>Type <kbd>/</kbd> for {provider === 'codex' ? 'commands, ' : 'commands and skills, '}{#if provider === 'codex'}<kbd>$</kbd> for skills, {/if}<kbd>@</kbd> for files{#if provider === 'opencode'}, <kbd>!</kbd> to run a command yourself{/if}. <kbd>Enter</kbd> sends, <kbd>Shift</kbd>+<kbd>Enter</kbd> adds a line. <kbd>Alt</kbd>+<kbd>↑</kbd> and <kbd>↓</kbd> jump between your messages.{#if (s?.modes.length ?? 0) > 1} <kbd>Shift</kbd>+<kbd>Tab</kbd> changes the permission mode.{/if}</p>
          {#if provider === 'opencode' && s?.fresh}
            {#if worktree === null}<button class="link" onclick={() => (worktree = '')}>Work in a new git worktree</button>
            {:else}
              <form class="worktree" onsubmit={(e) => (e.preventDefault(), void makeWorktree())}>
                <input {@attach (el) => el.focus()} bind:value={worktree} disabled={making} spellcheck="false" placeholder="Branch name" aria-label="Branch name" onkeydown={(e) => e.key === 'Escape' && (worktree = null)} />
                <button class="resume" disabled={making || !worktree.trim()}>{making ? 'Making it' : 'Start there'}</button>
                <button type="button" class="link" onclick={() => (worktree = null)}>Cancel</button>
              </form>
              <p>A copy of the project's files on a branch of its own, so this chat's edits stay apart.</p>
            {/if}
          {/if}
        </div>
      {:else if !s?.ready && !s?.dormant && !s?.exited && !turns.length}
        <div class="empty">
          <p class="lead">Starting {name}</p>
          {#if runtimeDownload.received < runtimeDownload.total}
            <p>Downloading the agent runtime, {mb(runtimeDownload.received)} of {mb(runtimeDownload.total)} MB</p>
          {:else if runtimeDownload.total}
            <p>Unpacking the agent runtime</p>
          {/if}
        </div>
      {/if}

      {#each turns as turn, i (i)}
        {@const live = i === turns.length - 1 && !!s?.working}
        {@const fin = answerIds(turn)}
        {@const replyText = turn.steps.filter((x) => x.kind === 'assistant' && x.text && !x.parent && (!fin.size || fin.has(x.id))).map((x) => x.text).join('\n\n')}
        <section class="turn">
          {#if turn.prompt}
            {@const p = turn.prompt}
            <div class="you">
              <div class="bubble">
                <!-- Beside the card, out of its width, so hidden buttons never narrow it. -->
                <div class="actions">
                  {#if p.at}<time class="at" title="Sent {fullTime(p.at)}">{clockTime(p.at)}</time>{/if}
                  {#if p.text}<button class="act" onclick={() => copy(p.text ?? '', p.id)} title="Copy message" aria-label="Copy message"><Icon name={copied === p.id ? 'check' : 'copy'} size={13} /></button>{/if}
                  {#if canRewind(p)}<button class="act" onclick={() => (rewinding = p)} title="Rewind: go back to before this message" aria-label="Rewind"><Icon name="rewind" size={13} /></button>{/if}
                  {#if provider === 'opencode' && p.turn && !s?.exited}<button class="act" onclick={() => onFork(p)} title="Fork: carry on from before this message in a new chat" aria-label="Fork"><Icon name="branch" size={13} /></button>{/if}
                </div>
                {#if p.images?.length}
                  <div class="pics">{#each p.images as src, k (k)}<button onclick={() => (viewer.shown = { title: 'Image', kind: 'image', text: src })} title="Open the image" aria-label="Open the image"><img {src} alt="Sent with the message" /></button>{/each}</div>
                {/if}
                {#if p.files?.length}
                  <div class="papers">{#each p.files as f, k (k)}<span title={f}><Icon name="file" size={13} />{f}</span>{/each}</div>
                {/if}
                {#if p.text}<Said text={p.text} />{/if}
                {#if p.error}<p class="unsent">Not sent</p>{/if}
              </div>
            </div>
          {/if}
          {#if turn.steps.length || turn.end || live}
            {@const all = blocks(shown(turn.steps.filter((x) => !x.parent)))}
            {@const kids = childrenOf(turn.steps)}
            <div class="work">
              {#each all as b, bi (b.kind === 'group' ? `g:${b.id}` : b.item.id)}
                {#if b.kind === 'group'}
                  {@const on = going(b.items, live)}
                  {@const open = opened[b.id] ?? (!!appState.settings?.ui.toolsOpen || (on && bi === all.length - 1))}
                  {@const st = groupStatus(b, on)}
                  {@const failed = b.items.filter((x) => x.done && x.error && !x.declined).length}
                  {@const declined = b.items.filter((x) => x.declined).length}
                  <div class="step group {st}" class:sub={!!b.items[0].parent}>
                    <button class="row" aria-expanded={open} onclick={() => (opened[b.id] = !open)}>
                      <span class="icon"><Icon name={new Set(b.items.map((x) => toolIcon(x.tool))).size > 1 ? 'tool' : toolIcon(b.items[0].tool)} size={14} /></span>
                      <span class="what">{summarize(b.items, on)}</span>
                      <span class="chev" class:turned={open} aria-hidden="true"><Icon name="chevron" size={12} /></span>
                      {#if failed}<span class="badge">{failed} failed</span>{:else if declined}<span class="badge declined">{declined} declined</span>{:else if st === 'stopped'}<span class="badge declined">Stopped</span>{/if}
                    </button>
                    {#if open}
                      <div class="calls">
                        {#each b.items as it (it.id)}<ToolLine item={it} live={on} {cwd} children={kids.get(it.id) ?? []} />{/each}
                      </div>
                    {/if}
                  </div>
                {:else}
                  {@const it = b.item}
                  {#if it.kind === 'tool'}
                    <div class="step tool" class:sub={!!it.parent}><ToolLine item={it} live={going([it], live)} {cwd} children={kids.get(it.id) ?? []} /></div>
                  {:else if it.kind === 'assistant'}
                    {#if it.text}<div class="step text" class:sub={!!it.parent} class:final={fin.has(it.id)}><Markdown text={it.text} /></div>{/if}
                  {:else if it.kind === 'message'}
                    <div class="step"><AgentMessage from={it.from ?? ''} text={it.text ?? ''} /></div>
                  {:else if it.kind === 'thinking'}
                    {#if it.text && isComment(it.text)}
                      <div class="step comment" class:sub={!!it.parent}>
                        <span class="icon"><Icon name="sparkle" size={14} /></span>
                        <div><Markdown text={it.text} /></div>
                      </div>
                    {:else if it.text}
                      <details class="step thinking" class:sub={!!it.parent} open={!!appState.settings?.ui.thinkingOpen}>
                        <summary class="row">
                          <span class="icon"><Icon name="sparkle" size={14} /></span>
                          <span class="what folded">{thoughtLine(it.text) || 'Thought'}</span>
                          <span class="what unfolded">Thought</span>
                          <span class="chev" aria-hidden="true"><Icon name="chevron" size={12} /></span>
                        </summary>
                        <div class="thought"><Markdown text={it.text} /></div>
                      </details>
                    {/if}
                  {:else if it.error}
                    <div class="step alert">
                      <Icon name="alert" size={14} />
                      <div class="alert-body">
                        <span>{it.text}</span>
                        {#if it.rewindTo}
                          {@const p = blockRewind(it.rewindTo)}
                          {#if p}<button class="link" onclick={() => (rewinding = p)}>Rewind past the image</button>{/if}
                        {/if}
                      </div>
                    </div>
                  {:else}
                    <p class="step notice" class:long={(it.text ?? '').length > 90 || !!it.text?.includes('\n')}><span>{it.text}</span></p>
                  {/if}
                {/if}
              {/each}
              {#if live && !request}
                {@const last = turn.steps.at(-1)}
                {@const lastBlock = all.at(-1)}
                {@const rowShown = !(last && hidden(last)) && (lastBlock?.kind === 'step' || (!!lastBlock && (opened[lastBlock.id] ?? true)))}
                <div class="step live">
                  <span class="icon"><span class="spinner"></span></span>
                  <!-- A running call's own row already says what it runs, unless its group is folded. -->
                  {#if !(last?.kind === 'tool' && !last.done && rowShown)}<span class="shimmer">{last && hidden(last) ? 'Working' : activity(turn.steps, cwd)}</span>{/if}
                  <span class="secs">{clock(now - (s?.since ?? now))}</span>
                </div>
              {/if}
              {#if !live && (turn.end || replyText)}
                <div class="end" title={hideTurnUsage ? undefined : usage(turn.end)}>
                  {#if turn.end?.durationMs}<span class="dur">{interrupted(turn) ? 'Stopped after' : 'Worked for'} {clock(turn.end.durationMs)}</span>{/if}
                  {#if turn.end?.costUsd}<span>{cost(turn.end.costUsd)}</span>{/if}
                  {#if replyText}<button class="act" onclick={() => copy(replyText, `r${i}`)} title="Copy the reply as Markdown"><Icon name={copied === `r${i}` ? 'check' : 'copy'} size={13} /><span>{copied === `r${i}` ? 'Copied' : 'Copy'}</span></button>{/if}
                  {#if turn.end?.at}<time class="at" title="{interrupted(turn) ? 'Stopped' : 'Finished'} {fullTime(turn.end.at)}">{clockTime(turn.end.at)}</time>{/if}
                </div>
              {/if}
            </div>
          {/if}
        </section>
      {/each}
    </div>
  </div>

  {#if cite}
    <button class="cite" style:left="{cite.x}px" style:top="{cite.y}px" onpointerup={(e) => e.stopPropagation()} onmousedown={(e) => e.preventDefault()} onclick={addQuote} title="Quote this in the message box">Cite</button>
  {/if}

  {#if list && history.length > 1}
    <PromptRail {list} prompts={turns.map((t) => (t.prompt ? (t.prompt.text ?? '') : null))} onJump={jumpTurn} />
  {/if}

  <div class="dock" bind:this={dock}>
    <p class="sr" role="status">{announce}</p>
    {#if !stuck}
      <button class="jump" onclick={follow}><Icon name="down" size={13} /><span>Jump to latest</span></button>
    {/if}
    {#if request && s}
      {#key request.id}
        <!-- Not while a draft is being typed, so the card never takes the keystrokes. -->
        <RequestCard {request} {name} autofocus={getActiveKey() === tabKey && !draft && !quotes.length} onAnswer={(a) => reply(request.id, a)} />
      {/key}
      {#if s.requests.length > 1}<p class="aside">{s.requests.length - 1} more waiting</p>{/if}
    {/if}
    {#if doneSteps < plan.length}
      <div class="tasks plan-list">
        <button class="head" aria-expanded={tasksOpen} onclick={() => (request ? (planWhileAsked = !planWhileAsked) : (planOpen = !planOpen))}>
          <span class="icon"><Icon name="list" size={14} /></span>
          <span>{doneSteps} of {plan.length} {provider === 'claude' ? 'tasks' : 'steps'} done</span>
          <span class="progress" aria-hidden="true"><span style:width="{(doneSteps / plan.length) * 100}%"></span></span>
          <span class="chev" class:turned={tasksOpen} aria-hidden="true"><Icon name="chevron" size={12} /></span>
        </button>
        {#if tasksOpen}
          <ul>
            {#each plan as step, i (i)}
              <li class={step.status}><span class="sr">{step.status === 'done' ? 'Done: ' : step.status === 'active' ? 'In progress: ' : 'To do: '}</span><span class="box" aria-hidden="true">{#if step.status === 'done'}<Icon name="check" size={10} />{/if}</span><span>{step.text}</span></li>
            {/each}
          </ul>
        {/if}
      </div>
    {/if}
    {#if s?.btw}
      {@const b = s.btw}
      <div class="tasks btw">
        <div class="head">
          <span class="icon"><Icon name="sparkle" size={14} /></span>
          <span class="bg-what" title={b.question}>/btw {b.question}</span>
          <button class="link" onclick={() => s && (s.btw = null)}>Dismiss</button>
        </div>
        <div class="btw-body">
          {#if b.error}<p class="btw-err">{b.error}</p>{:else if b.answer !== undefined}<Markdown text={b.answer} />{:else}<span class="shimmer">Thinking about it, without stopping {name}</span>{/if}
        </div>
      </div>
    {/if}
    {#if s?.background.length}
      <div class="tasks">
        <button class="head" aria-expanded={bgOpen} onclick={() => (bgOpen = !bgOpen)}>
          <span class="icon"><span class="spinner"></span></span>
          <span>{s.background.length} running in the background</span>
          <span class="chev" class:turned={bgOpen} aria-hidden="true"><Icon name="chevron" size={12} /></span>
        </button>
        {#if bgOpen}
          <ul>
            {#each s.background as b (b.id)}
              <li class="bg" title={[b.description, b.summary].filter(Boolean).join('\n\n')}>
                <Icon name={b.kind === 'local_agent' ? 'agent' : 'terminal'} size={12} />
                <span class="bg-text">
                  <span class="bg-what">{b.description}</span>
                  <span class="bg-meta">{b.summary ?? bgLine(b)}</span>
                </span>
                <button class="link" onclick={() => stopTask(tabKey, b.id)}>Stop</button>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {/if}
    {#if s?.exited}
      <p class="aside exited">
        <span>{name} stopped. The conversation is saved.</span>
        <button class="resume" onclick={() => resume(tabKey)}>Resume</button>
      </p>
    {/if}
    {#if s?.resumeAt}
      <p class="aside">
        <span>Continues at {clockTime(s.resumeAt)}, when the plan limit has reset.</span>
        <button class="link" onclick={() => resumeAfterLimit(tabKey, null)}>Cancel</button>
      </p>
    {:else if s?.limit?.at}
      {@const at = s.limit.at + RESET_SLACK}
      <p class="aside">
        <span>The plan limit ran out.</span>
        <button class="link" onclick={() => resumeAfterLimit(tabKey, at)}>Resume at {clockTime(at)}</button>
        <button class="link" onclick={() => s && (s.limit = null)}>Dismiss</button>
      </p>
    {/if}
    {#if s?.undone && !s.exited}
      <p class="aside">
        <span>Rewound. Your next message makes it final.</span>
        <button class="link" onclick={bringBack}>Redo</button>
      </p>
    {/if}
    {#if compactHint !== null && compactDismissed !== lastMs}
      <p class="aside">
        <span>Idle for a while: the prompt cache expires in about {compactHint} min. Compact now if you plan to continue.</span>
        <button class="link" onclick={() => send(tabKey, '/compact')}>Compact</button>
        <button class="link" onclick={() => (compactDismissed = lastMs ?? 0)}>Dismiss</button>
      </p>
    {/if}
    {#if queued}
      {@const pics = queuedImages(tabKey)}
      <p class="aside queued">
        <span title={queued}>Sends when {name} finishes: {queued}{pics ? ` (+${pics} image${pics > 1 ? 's' : ''})` : ''}</span>
        <button class="link" onclick={() => sendNow(tabKey)} title="Ctrl+X Ctrl+S: sent at the next step, without stopping the turn">Send now</button>
        <button class="link" onclick={() => queuePrompt(tabKey, null)}>Cancel</button>
      </p>
    {/if}
    {#if giving}<GiveSecret {tabKey} onText={(t) => (draft = draft.trim() ? `${draft.trimEnd()}\n\n${t}` : t)} onClose={() => (giving = false)} />{/if}
    <Composer
      bind:text={draft}
      bind:quotes={() => quotes, setQuotes}
      bind:images={attached}
      {name}
      {history}
      hints={turns.length > 0}
      sigils={provider === 'codex' ? ['/', '$', '@'] : ['/', '@']}
      {commands}
      ready={!!s?.ready || knownCommands(provider, cwd ?? '').length > 0}
      onCycleMode={(s?.modes.length ?? 0) > 1 && s?.mode ? cycleMode : undefined}
      onFiles={() => s?.files.length || listFiles(tabKey)}
      onInput={() => wake(tabKey)}
      working={!!s?.working}
      waiting={!!request}
      disabled={!s || s.exited}
      opencode={provider === 'opencode'}
      suggestion={s?.suggestion}
      onDismiss={() => s && (s.suggestion = null)}
      onSend={(text, images) => {
        if (!images.length && own(text)) return;
        follow();
        send(tabKey, text, images);
      }}
      onSendNow={(text, images) => (!images.length && own(text)) || (follow(), sendNow(tabKey, text, images))}
      onStop={() => interrupt(tabKey)}
    >
      {#snippet toolbar()}
        {#if s?.models.length}
          <span class="model-chip">
          <ChipMenu title="Model, effort and context" sections={modelSections} value="{provider}:{model}" onPick={pick} footer={modelFooter} width={380}>
            {#snippet label()}
              {#if provider === 'opencode'}<ModelIcon model={model ?? ''} />{:else}<ProviderIcon {provider} />{/if}
              <span>{chipLabel}</span>
              {#if s?.effort}<span class="faint effort-chip">{effortName(s.effort).toLowerCase()}</span>{/if}
            {/snippet}
          </ChipMenu>
          </span>
        {/if}
        {#if s?.modes.length && s.mode}
          <ChipMenu title="{provider === 'codex' ? 'Sandbox and approvals, from the next message' : provider === 'opencode' ? 'Agent' : 'Permission mode'}{s.modes.length > 1 ? ' (Alt+M)' : ''}" sections={[{ items: s.modes.map((m) => ({ value: m, label: MODES[m] ?? m, description: MODE_HELP[m] })) }]} value={s.mode ?? 'default'} onPick={(m) => setMode(tabKey, m)} width={340}>
            {#snippet label()}<span class:plan={s?.mode === 'plan'}>{MODES[s?.mode ?? 'default'] ?? s?.mode}</span>{/snippet}
          </ChipMenu>
          {#if s.modes.length > 1 && appState.settings?.ui.showModeKeyHint !== false}<span class="faint keyhint">Alt+M</span>{/if}
        {/if}
        {#if provider === 'claude' && accountState.list.length}
          <ChipMenu
            title={s?.fresh ? 'Account' : 'Account. Switching restarts Claude on this conversation'}
            sections={[{ items: [{ value: '', label: 'Claude login', description: 'Whoever is signed in to Claude Code' }, ...accountState.list.map((a) => ({ value: a.id, label: a.label, description: a.kind === 'oauth' ? 'Subscription' : 'API key' }))] }]}
            value={s?.account ?? ''}
            onPick={(id) => switchAccount(tabKey, id)}
            width={280}
          >
            {#snippet label()}<span>{accountLabel(s?.account ?? '')}</span>{/snippet}
          </ChipMenu>
        {/if}
        {#if ctx}
          {@const fill = ctx.used / ctx.window}
          <span class="ctx" class:high={fill >= 0.8}>
            <!-- Focusable for the keyboard; a click leaves the cursor in the message box. -->
            <button onmousedown={(e) => e.preventDefault()} aria-label="Context {Math.round(fill * 100)}% full" aria-describedby="{tabKey}-context">
              <span class="ring" style:--fill="{Math.min(100, fill * 100)}%"></span>{Math.round(fill * 100)}%
            </button>
            <div class="ctx-panel" id="{tabKey}-context" role="tooltip">{@render contextPanel()}</div>
          </span>
        {/if}
        {#if status}<span class="status" class:waiting={!!request}>{status}</span>{/if}
        <button class="tbtn txt" onclick={() => send(tabKey, '/compact')} disabled={!s || s.exited || s.working} title="Summarize the conversation so far to free up context (/compact)">Compact</button>
        <button class="tbtn" class:on={hideTools} onclick={toggleTools} aria-pressed={hideTools} title={hideTools ? 'Show tool calls' : 'Hide tool calls'} aria-label="Hide tool calls"><Icon name="tool" size={14} /></button>
        <button class="tbtn" class:on={giving} onclick={() => (giving = !giving)} aria-pressed={giving} disabled={!s || s.exited} title="Give {name} a token or password without showing it in the chat" aria-label="Give a secret"><Icon name="key" size={14} /></button>
        <button class="tbtn" onclick={onTerminal} title="Open in terminal: resume this session in {name}'s own TUI" aria-label="Open in terminal"><Icon name="terminal" size={14} /></button>
      {/snippet}
    </Composer>
  </div>
</div>

<style>
  .agent {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
    color: var(--fg);
    font-size: calc(14px * var(--chat-scale, 1));
    line-height: var(--chat-line, 1.6);
  }
  .list {
    flex: 1;
    overflow-y: auto;
    /* The same gutter on both sides keeps the column centred over the dock. */
    scrollbar-gutter: stable both-edges;
    padding: calc(32px * var(--chat-gap, 1)) 24px calc(16px * var(--chat-gap, 1));
  }
  .cite {
    position: absolute;
    z-index: 3;
    margin-top: 6px;
    padding: 4px 12px;
    font: inherit;
    font-size: calc(12px * var(--chat-scale, 1));
    color: var(--fg-bright);
    background: var(--bg-chrome);
    border: 1px solid var(--border);
    border-radius: calc(8px * var(--radius-scale, 1));
    box-shadow: var(--shadow-pop);
    cursor: pointer;
  }
  .cite:hover {
    border-color: var(--accent);
  }
  .column,
  .dock {
    width: 100%;
    max-width: var(--chat-width, 680px);
    margin: 0 auto;
    box-sizing: border-box;
  }

  .empty {
    display: grid;
    justify-items: center;
    gap: 6px;
    margin-top: 18vh;
    text-align: center;
    color: var(--fg-dim);
  }
  .empty p {
    margin: 0;
  }
  .empty .mark {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: calc(12px * var(--radius-scale, 1));
    background: var(--bg-surface);
    margin-bottom: 6px;
  }
  .lead {
    font-size: calc(16px * var(--chat-scale, 1));
    font-weight: 600;
    color: var(--fg-bright);
  }
  kbd {
    font: inherit;
    font-size: calc(12px * var(--chat-scale, 1));
    padding: 0 5px;
    border: 1px solid var(--border);
    border-bottom-width: 2px;
    border-radius: calc(4px * var(--radius-scale, 1));
    color: var(--fg);
  }

  .turn + .turn {
    margin-top: calc(32px * var(--chat-gap, 1));
  }
  /* Whole turns skip layout offscreen. */
  .turn {
    content-visibility: auto;
    contain-intrinsic-size: auto 160px;
  }

  /* Your message: on the right, the only filled shape in the conversation. */
  .you {
    display: flex;
    justify-content: flex-end;
    align-items: flex-end;
    gap: 6px;
    margin-bottom: calc(16px * var(--chat-gap, 1));
  }
  .unsent {
    margin: 4px 0 0;
    color: var(--danger);
    font-size: 0.85em;
  }
  :global([data-user-left]) .you {
    flex-direction: row-reverse;
    justify-content: flex-end;
  }
  .bubble {
    position: relative;
    /* Leaves room beside it for the time, Copy and Rewind, even in a narrow pane. */
    max-width: min(var(--user-width, 85%), calc(100% - 124px));
    box-sizing: border-box;
    padding: 10px 14px;
    border: 1px solid var(--border);
    border-radius: calc(12px * var(--radius-scale, 1));
    background: color-mix(in srgb, var(--bg-surface) 60%, var(--bg));
    color: var(--fg-bright);
    line-height: calc(var(--chat-line, 1.6) - 0.05);
    overflow-wrap: anywhere;
  }
  .pics {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
    margin: 4px 0 8px;
  }
  .pics:last-child {
    margin-bottom: 4px;
  }
  .pics button {
    padding: 0;
    border: none;
    border-radius: calc(10px * var(--radius-scale, 1));
    background: none;
    cursor: zoom-in;
  }
  .pics button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .pics img {
    display: block;
    max-height: 180px;
    max-width: 280px;
    border-radius: calc(10px * var(--radius-scale, 1));
    object-fit: cover;
  }
  .papers {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
    margin: 4px 0;
    font-size: calc(12px * var(--chat-scale, 1));
  }
  .papers span {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: 6px;
    padding: 3px 9px;
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    overflow-wrap: anywhere;
  }
  .papers :global(svg) {
    flex: none;
  }
  .worktree {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
  }
  .worktree input {
    width: 200px;
    padding: 5px 9px;
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    background: var(--bg-surface);
    color: var(--fg);
    font: inherit;
  }
  .actions {
    position: absolute;
    right: calc(100% + 6px);
    bottom: 0;
    display: flex;
    align-items: center;
    gap: 2px;
    opacity: 0;
    transition: opacity var(--enter) var(--ease-out);
  }
  .you:hover .actions,
  .actions:focus-within {
    opacity: 1;
  }
  .act {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 7px;
    border-radius: calc(6px * var(--radius-scale, 1));
    font-size: calc(12px * var(--chat-scale, 1));
    color: var(--fg-faint);
    cursor: pointer;
  }
  .act:hover {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  .act:focus-visible,
  .row:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent);
    outline-offset: -2px;
  }

  /* The agent's side: prose, and one quiet row per thing it did. */
  .work {
    display: flex;
    flex-direction: column;
  }
  .step.text {
    color: var(--fg);
  }
  .step + .step.text,
  .step.text + .step {
    margin-top: 10px;
  }
  /* The answer after the work: brighter, with room above it. */
  .step.text.final {
    color: var(--fg-bright);
  }
  .step:not(.final) + .step.text.final {
    margin-top: 18px;
  }
  .step.sub {
    margin-left: 7px;
    padding-left: 15px;
    border-left: 1px solid var(--border);
  }
  .row {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 8px;
    width: calc(100% + 16px);
    min-height: 28px;
    padding: 0 8px;
    margin-left: -8px;
    border-radius: calc(7px * var(--radius-scale, 1));
    font-size: calc(13px * var(--chat-scale, 1));
    color: var(--fg-dim);
    cursor: pointer;
    white-space: nowrap;
  }
  .row:hover {
    background: var(--bg-hover);
    color: var(--fg);
  }
  .row::-webkit-details-marker {
    display: none;
  }
  .icon {
    display: grid;
    place-items: center;
    width: 16px;
    flex: none;
    color: var(--fg-faint);
  }
  .group.running .icon {
    color: var(--warn);
  }
  .group.failed > .row .icon {
    color: var(--danger);
  }
  .what {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .badge {
    padding: 0 7px;
    line-height: 18px;
    border-radius: calc(9px * var(--radius-scale, 1));
    font-size: calc(11px * var(--chat-scale, 1));
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--danger) 25%, transparent);
  }
  .badge.declined {
    color: var(--fg-dim);
    background: transparent;
    border-color: var(--border);
  }
  .chev {
    display: grid;
    color: var(--fg-faint);
    opacity: 0.5;
    transition: transform var(--enter) var(--ease-out);
  }
  .row:hover .chev,
  .row:focus-visible .chev,
  .turned,
  details[open] .chev {
    opacity: 1;
  }
  .turned,
  details[open] .chev {
    transform: rotate(90deg);
  }
  .calls {
    margin: 2px 0 4px 7px;
    padding-left: 15px;
    border-left: 1px solid var(--border);
  }
  .thinking .row {
    color: var(--fg-faint);
  }
  /* Open, the thought itself says what its line did. */
  .thinking[open] .folded,
  .thinking:not([open]) .unfolded {
    display: none;
  }
  .comment {
    display: flex;
    gap: 8px;
    padding: 4px 0;
    font-size: calc(13px * var(--chat-scale, 1));
    color: var(--fg-dim);
  }
  .comment > div {
    min-width: 0;
  }
  .comment .icon {
    height: calc(1em * var(--chat-line, 1.6));
  }
  .thought {
    margin: 2px 0 8px 7px;
    padding-left: 15px;
    border-left: 1px solid var(--border);
    font-size: calc(13px * var(--chat-scale, 1));
    color: var(--fg-dim);
  }

  /* What happened to the session itself: a divider, or a block when it has a lot to say. */
  .notice {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 14px 0;
    font-size: calc(12px * var(--chat-scale, 1));
    color: var(--fg-faint);
  }
  .notice::before,
  .notice::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--border);
  }
  .notice.long {
    display: block;
    margin: 8px 0;
    padding: 10px 14px;
    border-radius: calc(10px * var(--radius-scale, 1));
    background: var(--bg-chrome);
    border: 1px solid var(--border);
    font-family: var(--mono);
    font-size: var(--mono-size);
    white-space: pre-wrap;
    color: var(--fg-dim);
  }
  .notice.long::before,
  .notice.long::after {
    display: none;
  }
  .alert {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    margin: 8px 0;
    padding: 9px 12px;
    border-radius: calc(10px * var(--radius-scale, 1));
    font-size: calc(13px * var(--chat-scale, 1));
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 9%, transparent);
    border: 1px solid color-mix(in srgb, var(--danger) 22%, transparent);
  }
  .alert :global(svg) {
    margin-top: 3px;
  }
  .alert-body {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    min-width: 0;
  }
  .alert span {
    color: var(--fg);
    white-space: pre-wrap;
  }

  /* The one moving thing: what the agent is doing right now. */
  .live {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 28px;
    margin-top: 2px;
    font-size: calc(13px * var(--chat-scale, 1));
  }
  .spinner {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    border: 1.5px solid color-mix(in srgb, var(--warn) 30%, transparent);
    border-top-color: var(--warn);
    animation: spin 0.8s linear infinite;
  }
  .shimmer {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    background: linear-gradient(90deg, var(--fg-dim) 35%, var(--fg-bright) 50%, var(--fg-dim) 65%) 0 0 / 300% 100%;
    background-clip: text;
    -webkit-background-clip: text;
    color: transparent;
    animation: shimmer 2.4s linear infinite;
  }
  .secs {
    flex: none;
    color: var(--fg-faint);
    font-size: calc(12px * var(--chat-scale, 1));
    font-variant-numeric: tabular-nums;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @keyframes shimmer {
    from {
      background-position: 100% 0;
    }
    to {
      background-position: 0 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .spinner,
    .shimmer {
      animation: none;
    }
    .shimmer {
      color: var(--fg-dim);
      background: none;
    }
  }

  .end {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 24px;
    margin-top: 6px;
    font-size: calc(12px * var(--chat-scale, 1));
    color: var(--fg-faint);
    font-variant-numeric: tabular-nums;
  }
  .at {
    margin: 0 4px;
    font-size: calc(12px * var(--chat-scale, 1));
    color: var(--fg-faint);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .end .act {
    margin-left: -4px;
  }
  .end .act,
  .end .at {
    opacity: 0;
    transition: opacity var(--enter) var(--ease-out);
  }
  .turn:hover .end .act,
  .turn:hover .end .at,
  .end .act:focus-visible {
    opacity: 1;
  }

  .dock {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 8px 24px 18px;
    max-width: calc(var(--chat-width, 680px) + 48px);
    /* A short window keeps some conversation: the request card gives way and scrolls. */
    max-height: 80vh;
  }
  .dock:has(:global(.card.full)) {
    max-width: none;
    max-height: 100%;
  }
  /* Text scrolling under the dock fades out instead of being cut off. */
  .dock::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: 100%;
    height: 28px;
    background: linear-gradient(to bottom, transparent, var(--bg));
    pointer-events: none;
  }
  .aside {
    display: flex;
    gap: 1ch;
    margin: 0 6px;
    font-size: calc(12px * var(--chat-scale, 1));
    color: var(--fg-dim);
  }
  .tasks {
    flex-shrink: 0;
    padding: 3px;
    border: 1px solid var(--border);
    border-radius: calc(12px * var(--radius-scale, 1));
    background: var(--bg-chrome);
    font-size: calc(13px * var(--chat-scale, 1));
  }
  .head {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 30px;
    padding: 0 9px;
    border-radius: calc(9px * var(--radius-scale, 1));
    color: var(--fg);
    cursor: pointer;
  }
  .head:hover {
    background: var(--bg-hover);
  }
  .head:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent);
    outline-offset: -2px;
  }
  .head .chev {
    margin-left: 0;
  }
  .progress {
    flex: 0 0 72px;
    height: 4px;
    margin-left: auto;
    border-radius: calc(2px * var(--radius-scale, 1));
    background: var(--border);
    overflow: hidden;
  }
  .progress span {
    display: block;
    height: 100%;
    border-radius: calc(2px * var(--radius-scale, 1));
    background: var(--ok);
    transition: width var(--enter) var(--ease-out);
  }
  .tasks ul {
    list-style: none;
    display: grid;
    gap: 6px;
    max-height: 10.5em;
    overflow-y: auto;
    margin: 2px 0 6px;
    padding: 0 10px;
  }
  .tasks li {
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--fg-dim);
  }
  .btw .head {
    cursor: default;
  }
  .btw-body {
    max-height: 14em;
    overflow-y: auto;
    padding: 0 12px 8px;
  }
  .btw-err {
    margin: 0;
    color: var(--danger-strong);
  }
  .tasks li.bg .bg-text {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .bg-what,
  .bg-meta {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .bg-meta {
    color: var(--fg-faint);
    font-size: calc(12px * var(--chat-scale, 1));
  }
  .tasks li.active {
    color: var(--fg-bright);
  }
  .tasks li.done span:last-child {
    color: var(--fg-faint);
  }
  .box {
    display: grid;
    place-items: center;
    flex: none;
    width: 14px;
    height: 14px;
    box-sizing: border-box;
    border-radius: 50%;
    border: 1.5px solid var(--fg-faint);
  }
  .active .box {
    border-color: var(--warn);
    background: var(--warn);
    box-shadow: inset 0 0 0 2.5px var(--bg-chrome);
  }
  .done .box {
    border-color: var(--ok);
    background: var(--ok);
    color: var(--bg);
  }
  .exited {
    align-items: center;
    padding: 8px 12px;
    margin: 0;
    border: 1px solid var(--border);
    border-radius: calc(10px * var(--radius-scale, 1));
    background: var(--bg-chrome);
    font-size: calc(13px * var(--chat-scale, 1));
  }
  .exited span {
    flex: 1;
  }
  .resume {
    height: 28px;
    padding: 0 12px;
    font: inherit;
    font-size: calc(12.5px * var(--chat-scale, 1));
    font-weight: 600;
    border: none;
    border-radius: calc(7px * var(--radius-scale, 1));
    background: var(--accent);
    color: var(--on-accent);
    cursor: pointer;
  }
  .resume:hover {
    background: color-mix(in srgb, var(--accent) 85%, var(--fg-bright));
  }
  .resume:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent);
    outline-offset: 1px;
  }
  .queued {
    align-items: center;
    padding: 6px 10px;
    margin: 0;
    border: 1px dashed var(--border);
    border-radius: calc(10px * var(--radius-scale, 1));
  }
  .queued span {
    flex: 1;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
    white-space: pre-wrap;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .jump {
    position: absolute;
    bottom: calc(100% + 8px);
    left: 50%;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 12px;
    transform: translateX(-50%);
    font: inherit;
    font-size: calc(12px * var(--chat-scale, 1));
    color: var(--fg);
    background: var(--bg-surface);
    border: 1px solid var(--border);
    border-radius: calc(14px * var(--radius-scale, 1));
    box-shadow: var(--shadow-pop);
    cursor: pointer;
  }
  .jump:hover {
    color: var(--fg-bright);
    background: var(--bg-hover);
  }
  .jump:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent);
    outline-offset: 1px;
  }
  .link {
    all: unset;
    color: var(--accent);
    cursor: pointer;
  }
  .link:focus-visible {
    outline: 1px solid var(--accent);
  }

  /* Toolbar, inside the composer. */
  .faint {
    color: var(--fg-faint);
  }
  .keyhint {
    font-size: calc(11px * var(--ui-scale, 1));
  }
  .model-chip {
    display: contents;
  }
  :global([data-hide-model-chip]) .model-chip,
  :global([data-hide-effort-chip]) .effort-chip,
  :global([data-hide-turn-timing]) .end .dur,
  :global([data-hide-turn-timing]) .at,
  :global([data-hide-progress-shimmer]) .step.live .shimmer,
  :global([data-hide-task-list]) .plan-list,
  :global([data-hide-jump-latest]) .jump {
    display: none;
  }
  .plan {
    color: var(--info);
  }
  .effort + .effort {
    margin-top: 10px;
  }
  .effort {
    display: grid;
    gap: 5px;
  }
  .lbl {
    font-size: calc(11px * var(--chat-scale, 1));
    font-weight: 600;
    color: var(--fg-faint);
  }
  .seg {
    display: flex;
    flex-wrap: wrap;
    gap: 3px;
  }
  .seg button {
    font: inherit;
    font-size: calc(11px * var(--chat-scale, 1));
    color: var(--fg-dim);
    background: transparent;
    border: 1px solid var(--border);
    border-radius: calc(5px * var(--radius-scale, 1));
    padding: 1px 6px;
    cursor: pointer;
  }
  .seg button:hover {
    color: var(--fg-bright);
  }
  .seg button.on {
    color: var(--fg-bright);
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 14%, transparent);
  }
  .seg button:focus-visible {
    outline: 1px solid var(--accent);
  }
  .locked {
    margin: 6px 0 0;
    font-size: calc(11px * var(--chat-scale, 1));
    color: var(--fg-faint);
  }
  .status {
    margin-left: 4px;
  }
  .context {
    display: grid;
    gap: 8px;
    font-size: calc(12px * var(--chat-scale, 1));
  }
  .context dl {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 3px 8px;
    margin: 0;
    font-variant-numeric: tabular-nums;
  }
  .context dt {
    color: var(--fg-dim);
  }
  .context dd {
    margin: 0;
  }
  .meter {
    height: 4px;
    overflow: hidden;
    border-radius: 2px;
    background: var(--border);
  }
  .meter span {
    display: block;
    height: 100%;
    background: var(--accent);
  }
  .meter.high span {
    background: var(--warn);
  }
  .ctx {
    position: relative;
    font-variant-numeric: tabular-nums;
  }
  .ctx button {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 3px 4px;
    border: none;
    border-radius: calc(6px * var(--radius-scale, 1));
    background: none;
    color: var(--fg-dim);
    font: inherit;
    font-size: calc(12px * var(--chat-scale, 1));
    cursor: default;
  }
  .ctx button:focus-visible {
    outline: 1px solid var(--accent);
  }
  .ctx.high button {
    color: var(--warn);
  }
  .ring {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: conic-gradient(var(--accent) var(--fill), var(--border) 0);
    mask: radial-gradient(circle closest-side, transparent 4px, #000 4.5px);
  }
  .ctx.high .ring {
    background: conic-gradient(var(--warn) var(--fill), var(--border) 0);
  }
  .ctx-panel {
    position: absolute;
    bottom: calc(100% + 8px);
    left: 0;
    z-index: 3;
    width: 220px;
    padding: 11px 12px 7px;
    border: 1px solid var(--border);
    border-radius: calc(10px * var(--radius-scale, 1));
    background: var(--bg-chrome);
    box-shadow: var(--shadow-pop);
    visibility: hidden;
    opacity: 0;
    transition: opacity var(--fast) var(--ease-out);
  }
  .ctx:hover .ctx-panel,
  .ctx:focus-within .ctx-panel {
    visibility: visible;
    opacity: 1;
  }
  .status.working {
    color: var(--fg-dim);
  }
  .status.waiting {
    color: var(--accent);
  }
  .tbtn {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border: none;
    border-radius: calc(7px * var(--radius-scale, 1));
    background: transparent;
    color: var(--fg-dim);
    cursor: pointer;
  }
  .tbtn.txt {
    width: auto;
    padding: 0 8px;
    font: inherit;
    font-size: calc(12px * var(--chat-scale, 1));
  }
  .tbtn.on {
    color: var(--accent);
  }
  .tbtn:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .tbtn:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  .tbtn:focus-visible {
    outline: 1px solid var(--accent);
  }
</style>
