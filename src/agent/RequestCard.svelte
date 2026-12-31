<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '../lib/Icon.svelte';
  import Markdown from './Markdown.svelte';
  import { toolAction } from './work';
  import { appState } from '../lib/stores.svelte';
  import type { AgentRequest, Answer } from '../../sidecar/protocol';

  /** `autofocus`: take focus on arrival, so number keys and Tab start in the card. */
  let { request, name, onAnswer, autofocus = false }: { request: AgentRequest; name: string; onAnswer: (a: Answer) => void; autofocus?: boolean } = $props();
  const uid = $props.id();
  let card = $state<HTMLElement>();
  onMount(() => {
    if (autofocus) card?.focus();
  });

  let full = $state(false);
  let reason = $state('');
  let secret = $state('');
  let keep = $state(false);
  let chosen = $state<Record<string, string[]>>({});
  let other = $state<Record<string, string>>({});

  const action = $derived(toolAction(request.tool));
  const title = $derived(
    request.title ? request.title
    : request.kind === 'question'
      ? `${name} has a question`
      : request.kind === 'plan'
        ? `${name} has a plan for you to approve`
        : action === 'command'
          ? `${name} wants to run a command`
          : action === 'edit'
            ? `${name} wants to edit a file`
            : action === 'web'
              ? `${name} wants to go online`
              : `${name} wants to use ${request.tool}`,
  );
  const icon = $derived(request.kind === 'question' ? 'question' : request.kind === 'plan' ? 'list' : request.kind === 'secret' ? 'key' : request.tool === 'run_as_admin' ? 'shield' : action === 'edit' ? 'pencil' : action === 'web' ? 'globe' : request.title ? 'agent' : 'terminal');
  const lines = $derived((request.body ?? '').split('\n'));
  const diff = $derived(request.tool === 'Edit' || request.tool === 'MultiEdit');
  const answers = $derived(
    Object.fromEntries((request.questions ?? []).map((q) => [q.id, [...(chosen[q.id] ?? []), ...(other[q.id]?.trim() ? [other[q.id].trim()] : [])]])),
  );
  const complete = $derived((request.questions ?? []).every((q) => answers[q.id]?.length));

  function toggle(q: { id: string; multi?: boolean }, label: string) {
    const now = chosen[q.id] ?? [];
    chosen[q.id] = q.multi ? (now.includes(label) ? now.filter((l) => l !== label) : [...now, label]) : [label];
    if (!q.multi) other[q.id] = '';
  }
  const give = () => (secret || request.saved) && onAnswer({ allow: true, secret, keep });
  const deny = () => onAnswer({ allow: false, message: reason.trim() || undefined });

  /** A single-choice group: arrows move to the next option and pick it, as radios do. */
  function onArrow(e: KeyboardEvent, q: { id: string; multi?: boolean; options: { label: string }[] }, at: number) {
    const by = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (q.multi || !by) return;
    e.preventDefault();
    const next = (at + by + q.options.length) % q.options.length;
    toggle(q, q.options[next].label);
    ((e.currentTarget as HTMLElement).parentElement?.children[next] as HTMLElement | undefined)?.focus();
  }

  /** With focus in the card and not in a text box: 1-9 pick an option of a lone question. */
  function onKey(e: KeyboardEvent) {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    const q = request.questions?.length === 1 ? request.questions[0] : null;
    const n = Number(e.key);
    if (q && n >= 1 && n <= q.options.length) {
      e.preventDefault();
      toggle(q, q.options[n - 1].label);
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions (keys for the options and buttons inside) -->
<section class="card {request.kind}" class:full role="group" aria-label={title} tabindex="-1" bind:this={card} onkeydown={onKey}>
  <header>
    <span class="badge"><Icon name={icon} size={14} /></span>
    <h3>{title}</h3>
    {#if request.kind === 'plan'}<button class="btn expand" onclick={() => (full = !full)}>{full ? 'Collapse' : 'Expand'}</button>{/if}
  </header>

  {#if request.kind === 'question'}
    <div class="body">
    {#each request.questions ?? [] as q, qi (q.id)}
      <div class="question">
        <p id="{uid}-{qi}">{q.question}{#if q.multi}<span class="muted"> Pick any.</span>{/if}</p>
        <div class="options" role={q.multi ? 'group' : 'radiogroup'} aria-labelledby="{uid}-{qi}">
          {#each q.options as o, oi (o.label)}
            {@const on = !!chosen[q.id]?.includes(o.label)}
            <!-- A radio group is one tab stop: the chosen option, or the first. -->
            <button class="option" class:on role={q.multi ? 'checkbox' : 'radio'} aria-checked={on} tabindex={q.multi || on || (oi === 0 && !chosen[q.id]?.length) ? 0 : -1} onclick={() => toggle(q, o.label)} onkeydown={(e) => onArrow(e, q, oi)}>
              <span class="mark" class:square={q.multi}>{#if on}<Icon name="check" size={10} />{/if}</span>
              <span class="label"><b>{o.label}</b>{#if o.description}<span>{o.description}</span>{/if}</span>
              {#if (request.questions?.length ?? 0) === 1 && oi < 9}<kbd class="num" title="Press {oi + 1}">{oi + 1}</kbd>{/if}
            </button>
          {/each}
        </div>
        <input class="field" style:-webkit-text-security={q.secret ? 'disc' : null} autocomplete="off" placeholder="Or type your own answer" aria-label="Your own answer: {q.question}" bind:value={other[q.id]} oninput={() => !q.multi && (chosen[q.id] = [])} />
      </div>
    {/each}
    </div>
    <div class="actions">
      <span class="grow hint">{complete ? '' : (request.questions?.length ?? 0) > 1 ? 'Answer each question to send' : 'Pick an option or type an answer'}</span>
      <button class="btn" onclick={deny}>Skip</button>
      <button class="btn primary" disabled={!complete} onclick={() => onAnswer({ allow: true, answers })}>Answer</button>
    </div>
  {:else if request.kind === 'secret'}
    <p class="why">{request.body}</p>
    <!-- A text area keeps the line breaks of a private key. -->
    <textarea
      class="field value"
      rows="1"
      autocomplete="off"
      spellcheck="false"
      placeholder={request.saved ? 'Kept for this project. Leave empty to use it, or enter a new value' : 'Paste or type the value'}
      aria-label="Value of {request.input}"
      bind:value={secret}
      onkeydown={(e) => e.key === 'Enter' && !e.shiftKey && !e.isComposing && (e.preventDefault(), give())}
    ></textarea>
    {#if secret || !request.saved}
      <label class="keep"><input type="checkbox" bind:checked={keep} />Keep for this project, encrypted for your Windows user</label>
    {/if}
    <p class="note">{request.note}</p>
    <div class="actions">
      <span class="grow"></span>
      <button class="btn deny" onclick={deny}>Decline</button>
      <button class="btn primary" disabled={!secret && !request.saved} onclick={give}>{request.saved && !secret ? 'Allow' : 'Save'}</button>
    </div>
  {:else}
    {#if request.why}<p class="why">{request.why}</p>{/if}
    {#if request.kind === 'plan'}
      <div class="well plan"><Markdown text={request.body ?? ''} /></div>
    {:else}
      <pre class="well" class:cmd={action === 'command'}>{#if request.body && request.body !== request.input}{#each lines as l}<span class:add={diff && l.startsWith('+')} class:del={diff && l.startsWith('-')}>{l}</span>{'\n'}{/each}{:else}{request.input}{/if}</pre>
    {/if}
    {#if request.note}<p class="note">{request.note}</p>{/if}
    <div class="actions">
      <!-- Codex's decline takes no reason. -->
      {#if name === 'Codex' && !request.title}<span class="grow"></span>{:else}<input class="field grow" placeholder={request.kind === 'plan' ? 'What to change (optional)' : `Why not? (optional, sent with Deny)`} aria-label={request.kind === 'plan' ? 'What to change' : 'Reason for denying'} bind:value={reason} />{/if}
      {#if request.kind === 'plan'}
        <button class="btn" onclick={deny}>Keep planning</button>
        <button class="btn primary" onclick={() => onAnswer({ allow: true })}>Approve plan</button>
      {:else}
        <button class="btn deny" onclick={deny}>Deny</button>
        {#if request.always}<button class="btn" onclick={() => onAnswer({ allow: true, always: true })} title="Allow this and the same kind of call for the rest of the session">Allow for session</button>{/if}
        {#if request.project && appState.settings?.agent?.alwaysAllowProject !== false}<button class="btn" onclick={() => onAnswer({ allow: true, project: true })} title="Allow this and the same kind of call from now on, saved {name === 'Claude' ? "in this project's .claude/settings.local.json" : `by ${name} for this project`}">Always allow in project</button>{/if}
        <button class="btn primary" onclick={() => onAnswer({ allow: true })}>Allow</button>
      {/if}
    </div>
  {/if}
</section>

<style>
  .why {
    margin: 0 0 8px;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
    max-height: 10em;
    overflow-y: auto;
  }
  .field.value {
    flex: none;
    padding: 6px 10px;
    line-height: 18px;
    resize: none;
    -webkit-text-security: disc;
  }
  .keep {
    display: flex;
    align-items: center;
    gap: 7px;
    margin-top: 8px;
    font-size: calc(12.5px * var(--chat-scale, 1));
  }
  .note {
    margin: 8px 0 10px;
    color: var(--fg-dim);
    font-size: calc(12px * var(--chat-scale, 1));
  }
  .card {
    --tone: var(--accent);
    padding: 12px 14px 12px;
    border: 1px solid color-mix(in srgb, var(--tone) 35%, var(--border));
    border-radius: calc(14px * var(--radius-scale, 1));
    background: var(--bg-chrome);
    box-shadow: 0 8px 28px rgb(0 0 0 / 0.22);
    animation: card-in var(--enter) var(--ease-out);
    /* A long question scrolls inside the card; the buttons stay in view. */
    display: flex;
    flex-direction: column;
    max-height: 60vh;
    /* Shrinks with the dock in a short window; the body scrolls. */
    min-height: 0;
    flex-shrink: 1;
  }
  .card.full {
    flex: 1;
    max-height: none;
  }
  .expand {
    margin-left: auto;
    height: 26px;
    padding: 0 10px;
  }
  .hint {
    font-size: calc(12px * var(--chat-scale, 1));
    color: var(--fg-faint);
  }
  /* Only code focuses the card itself, on arrival; its buttons keep the full ring. */
  .card:focus-visible {
    outline: 1px solid color-mix(in srgb, var(--accent) 70%, transparent);
    outline-offset: 1px;
  }
  .body {
    min-height: 0;
    overflow-y: auto;
    margin-bottom: 8px;
  }
  header,
  .actions {
    flex: none;
  }
  @keyframes card-in {
    from {
      opacity: 0;
      transform: translateY(6px);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .card {
      animation: none;
    }
  }
  header {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 10px;
  }
  .badge {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: calc(8px * var(--radius-scale, 1));
    color: var(--tone);
    background: color-mix(in srgb, var(--tone) 14%, transparent);
  }
  h3 {
    margin: 0;
    font-size: calc(13.5px * var(--chat-scale, 1));
    font-weight: 600;
    color: var(--fg-bright);
  }
  .well {
    margin: 0 0 10px;
    padding: 9px 12px;
    max-height: 14em;
    overflow: auto;
    border-radius: calc(9px * var(--radius-scale, 1));
    border: 1px solid var(--border);
    background: var(--bg);
    font-family: var(--mono);
    font-size: var(--mono-size);
    line-height: 1.55;
    color: var(--fg-bright);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .well.cmd::before {
    content: '$ ';
    color: var(--fg-faint);
  }
  .well.plan {
    max-height: none;
    flex: 1;
    min-height: 0;
    font-family: inherit;
    font-size: inherit;
    white-space: normal;
    color: var(--fg);
  }
  .add {
    color: var(--ok);
    background: color-mix(in srgb, var(--ok) 12%, transparent);
  }
  .del {
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 12%, transparent);
  }
  .question p {
    margin: 0 0 6px;
    color: var(--fg-bright);
  }
  .muted {
    color: var(--fg-faint);
  }
  .options {
    display: grid;
    gap: 4px;
    margin-bottom: 6px;
  }
  .option {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 5px 10px;
    border: 1px solid var(--border);
    border-radius: calc(10px * var(--radius-scale, 1));
    cursor: pointer;
    transition: border-color var(--fast) var(--ease-out), background var(--fast) var(--ease-out);
  }
  .option:hover {
    background: var(--bg-hover);
  }
  .option.on {
    border-color: color-mix(in srgb, var(--accent) 70%, var(--border));
    background: color-mix(in srgb, var(--accent) 9%, transparent);
  }
  .option:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent);
    outline-offset: 1px;
  }
  .mark {
    display: grid;
    place-items: center;
    flex: none;
    width: 16px;
    height: 16px;
    margin-top: 2px;
    box-sizing: border-box;
    border-radius: 50%;
    border: 1.5px solid var(--fg-faint);
    color: var(--on-accent);
  }
  .mark.square {
    border-radius: calc(4px * var(--radius-scale, 1));
  }
  .on .mark {
    border-color: var(--accent);
    background: var(--accent);
  }
  .label {
    display: grid;
    gap: 1px;
  }
  .label b {
    font-weight: 600;
    color: var(--fg-bright);
  }
  .label span {
    font-size: calc(12.5px * var(--chat-scale, 1));
    color: var(--fg-dim);
  }
  .field {
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    height: 32px;
    font: inherit;
    font-size: calc(13px * var(--chat-scale, 1));
    color: var(--fg);
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: calc(8px * var(--radius-scale, 1));
    padding: 0 10px;
  }
  .question .field {
    height: 28px;
    margin-bottom: 6px;
  }
  .field::placeholder {
    color: var(--fg-faint);
  }
  .field:focus-visible {
    outline: none;
    border-color: color-mix(in srgb, var(--accent) 70%, var(--border));
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .grow {
    flex: 1;
  }
  .btn {
    flex: none;
    height: 32px;
    padding: 0 14px;
    font: inherit;
    font-size: calc(13px * var(--chat-scale, 1));
    font-weight: 500;
    color: var(--fg);
    background: var(--bg-surface);
    border: 1px solid var(--border);
    border-radius: calc(8px * var(--radius-scale, 1));
    cursor: pointer;
  }
  .btn:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  .btn:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent);
    outline-offset: 1px;
  }
  .btn.deny {
    background: transparent;
    color: var(--danger);
  }
  .btn.deny:hover {
    background: color-mix(in srgb, var(--danger) 10%, transparent);
    color: var(--danger);
  }
  .btn.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent);
    font-weight: 600;
  }
  .btn.primary:hover:not(:disabled) {
    background: color-mix(in srgb, var(--accent) 85%, var(--fg-bright));
    color: var(--on-accent);
  }
  .btn:disabled,
  .btn.primary:disabled {
    background: var(--bg-surface);
    border-color: var(--border);
    color: var(--fg-faint);
    cursor: not-allowed;
  }
  .num {
    margin-left: auto;
    align-self: center;
    font-size: calc(11px * var(--chat-scale, 1));
    color: var(--fg-faint);
    border: 1px solid var(--border);
    border-bottom-width: 2px;
    border-radius: calc(4px * var(--radius-scale, 1));
    padding: 0 5px;
  }
</style>
