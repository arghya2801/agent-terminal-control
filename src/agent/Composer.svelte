<script lang="ts">
  import { untrack, type Snippet } from 'svelte';
  import Icon from '../lib/Icon.svelte';
  import { markUsed, matchCommands, typedCommand, type Sigil } from './commands';
  import { IMAGE_TYPES, toUrl } from './files';
  import { appState } from '../lib/stores.svelte';
  import { putAside, stash, takeOut, type Attached } from './stash.svelte';
  import { splitQuotes, withQuotes } from './work';
  import type { Command } from '../../sidecar/protocol';

  let { text = $bindable(''), quotes = $bindable([]), images = $bindable([]), name, history, hints = true, sigils, commands, ready = true, working, waiting = false, disabled, opencode = false, suggestion = null, onDismiss, onSend, onSendNow, onStop, onFiles, onInput, onCycleMode, toolbar }: {
    /** What is in the box; a rewind puts its prompt back here. */
    text?: string;
    /** Cited text, shown above the box and sent in front of the message. */
    quotes?: string[];
    /** Files to send with it, one copy each, as a data URL: it shows here and in the chat, and
     *  is sent as is. */
    images?: Attached[];
    name: string;
    /** Earlier prompts, oldest first: Up and Down walk them from an empty box. */
    history: string[];
    /** The `/ $ @` hint in the placeholder; off while the empty state already shows it. */
    hints?: boolean;
    /** What opens the menu: `/` for commands, and `$` for Codex's skills. */
    sigils: Sigil[];
    commands: Command[];
    /** False until the session has listed its commands. */
    ready?: boolean;
    working: boolean;
    /** A card above waits for an answer. */
    waiting?: boolean;
    disabled: boolean;
    /** It takes other files than images, and runs `!command`. */
    opencode?: boolean;
    /** What Claude expects you to say next, shown in the empty box: Tab takes it, Esc drops it. */
    suggestion?: string | null;
    onDismiss?: () => void;
    /** Images as data URLs. */
    onSend: (text: string, images: string[]) => void;
    /** Ctrl+X Ctrl+S: the queued message, and what is in the box, go now. */
    onSendNow?: (text: string, images: string[]) => void;
    onStop: () => void;
    /** Typing `@` asks for the project's files, which arrive as `@path` commands. */
    onFiles?: () => void;
    /** Any typing, so a dormant session can start its CLI before the message is sent. */
    onInput?: () => void;
    /** Alt+M: the next permission mode. */
    onCycleMode?: () => void;
    /** Model, mode and status, along the bottom of the box. */
    toolbar?: Snippet;
  } = $props();

  const uid = $props.id();
  let caret = $state(0);
  let box = $state<HTMLTextAreaElement>();
  let pick = $state(0);
  let dismissed = $state(false);
  let chordAt = 0;

  const filled = $derived(!!text.trim() || quotes.length > 0 || images.length > 0);

  const typed = $derived(typedCommand(text, caret, sigils));
  const atFiles = $derived(typed?.sigil === '@');
  $effect(() => {
    if (atFiles) untrack(() => onFiles?.());
  });
  const RECENT = $derived(`atc.recentCommands.${name}`);
  let recent = $state<string[]>([]);
  $effect(() => {
    try {
      recent = JSON.parse(localStorage.getItem(RECENT) ?? '[]');
    } catch {
      recent = [];
    }
  });
  const menu = $derived(typed && !dismissed ? matchCommands(commands, typed.query, typed.sigil, 8, appState.settings?.ui.slashRecentFirst === false ? [] : recent) : []);
  const label = (c: Command) => c.name;
  $effect(() => {
    void menu.length;
    pick = 0;
  });

  function choose(c: Command) {
    if (!typed || !box) return;
    const insert = label(c) + ' ';
    text = text.slice(0, typed.start) + insert + text.slice(caret);
    const at = typed.start + insert.length;
    queueMicrotask(() => box?.setSelectionRange(at, at));
    caret = at;
    box.focus();
  }

  /** Ctrl+S: the draft goes aside; from an empty box the only one comes back, or a list opens. */
  let picking = $state(false);
  let picked = $state(0);
  const listing = $derived(picking && stash.list.length > 0);
  const rows: HTMLElement[] = $state([]);
  $effect(() => {
    if (listing) rows[picked]?.scrollIntoView({ block: 'nearest' });
  });
  function stashKey() {
    if (filled) {
      putAside(withQuotes(quotes, text), images);
      clear();
    } else if (stash.list.length === 1) restore(stash.list[0].id);
    else toggleStash();
  }
  function toggleStash() {
    picking = !listing;
    picked = 0;
    box?.focus();
  }
  function restore(id: number) {
    const back = takeOut(id);
    if (!back) return;
    // Picked from the list over a draft: they swap, so neither is lost.
    if (filled) putAside(withQuotes(quotes, text), images);
    clear();
    ({ quotes, text } = splitQuotes(back.text));
    images = back.images;
    onInput?.();
    box?.focus();
    queueMicrotask(() => box?.setSelectionRange(text.length, text.length));
  }
  function clear() {
    text = '';
    quotes = [];
    images = [];
    problem = '';
    recall = -1;
    picking = false;
  }

  function send(now = false) {
    if ((!now && !filled) || disabled) return;
    const first = text.trim().split(/\s/)[0];
    if (!first.startsWith('@') && commands.some((c) => c.name === first)) {
      recent = markUsed(recent, first);
      try {
        localStorage.setItem(RECENT, JSON.stringify(recent));
      } catch {}
    }
    const said = [withQuotes(quotes, text.trim()), images.map((i) => i.url)] as const;
    // First, since /undo puts a message in the box.
    clear();
    (now && onSendNow ? onSendNow : onSend)(...said);
  }

  /** Pictures to send with the message: pasted, or dropped on the box. */
  let problem = $state('');
  // Left from before the chat moved to an agent that takes images only.
  $effect(() => {
    const kept = opencode ? images : images.filter((i) => i.url.startsWith('data:image/'));
    if (kept.length === images.length) return;
    problem = `${name} takes only images, so ${images.length - kept.length > 1 ? 'the other files were' : 'the other file was'} removed`;
    images = kept;
  });
  let dragging = $state(false);
  let picker = $state<HTMLInputElement>();
  async function attach(files: File[]) {
    problem = '';
    for (const f of files) {
      const r = await toUrl(f, opencode).catch(() => ({ problem: `${f.name} can't be read` }));
      if ('problem' in r) problem = r.problem;
      else images = [...images, { url: r.url, name: f.name || 'pasted image' }];
    }
  }
  function onPaste(e: ClipboardEvent) {
    const files = [...(e.clipboardData?.files ?? [])].filter((f) => opencode || f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    void attach(files);
  }
  const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  function onDrop(e: DragEvent) {
    dragging = false;
    if (!hasFiles(e)) return;
    e.preventDefault();
    void attach([...(e.dataTransfer?.files ?? [])]);
  }

  /** Which earlier prompt the box shows, counting back from the newest; -1 is none. */
  let recall = $state(-1);
  function step(by: 1 | -1): boolean {
    if (!text && !quotes.length) recall = -1;
    const next = recall + by;
    // An edited recall is a draft now: arrows move in it rather than replace it.
    const at = (n: number) => splitQuotes(n === -1 ? '' : history[history.length - 1 - n]);
    if (next < -1 || next >= history.length || withQuotes(quotes, text) !== withQuotes(at(recall).quotes, at(recall).text)) return false;
    recall = next;
    ({ quotes, text } = at(next));
    queueMicrotask(() => box?.setSelectionRange(text.length, text.length));
    return true;
  }

  function onKey(e: KeyboardEvent) {
    // An input method is composing: Enter and the arrows are its, not ours.
    if (e.isComposing) return;
    // Ctrl+X then Ctrl+S, as in Claude Code: force send. Ctrl+X still cuts a selection.
    const ctrl = e.ctrlKey && !e.shiftKey && !e.altKey;
    if (ctrl && e.key.toLowerCase() === 'x' && working && box?.selectionStart === box?.selectionEnd) {
      e.preventDefault();
      chordAt = Date.now();
      return;
    }
    if (ctrl && e.key.toLowerCase() === 's' && Date.now() - chordAt < 2000) {
      e.preventDefault();
      chordAt = 0;
      send(true);
      return;
    }
    if (ctrl && e.key.toLowerCase() === 's') {
      e.preventDefault();
      stashKey();
      return;
    }
    if (listing) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        picked = (picked + (e.key === 'ArrowDown' ? 1 : stash.list.length - 1)) % stash.list.length;
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        restore(stash.list[picked].id);
        return;
      }
      if (e.key === 'Delete') {
        e.preventDefault();
        takeOut(stash.list[picked].id);
        picked = Math.max(0, Math.min(picked, stash.list.length - 1));
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        picking = false;
        return;
      }
    }
    if (offered && !e.shiftKey && !e.ctrlKey && !e.altKey && (e.key === 'Tab' || e.key === 'Escape')) {
      e.preventDefault();
      if (e.key === 'Tab') {
        text = offered;
        onInput?.();
        queueMicrotask(() => box?.setSelectionRange(text.length, text.length));
      }
      onDismiss?.();
      return;
    }
    if (menu.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        pick = (pick + (e.key === 'ArrowDown' ? 1 : menu.length - 1)) % menu.length;
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        choose(menu[pick]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        dismissed = true;
        return;
      }
    }
    if (e.key.toLowerCase() === 'm' && e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && onCycleMode) {
      e.preventDefault();
      onCycleMode();
      return;
    }
    // Up from the first line, Down from the last, so moving inside a long prompt still works.
    const firstLine = !text.slice(0, box?.selectionStart ?? 0).includes('\n');
    const lastLine = !text.slice(box?.selectionEnd ?? 0).includes('\n');
    if (!e.altKey && ((e.key === 'ArrowUp' && firstLine && step(1)) || (e.key === 'ArrowDown' && lastLine && step(-1)))) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape' && working) {
      e.preventDefault();
      onStop();
    } else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  }
  const offered = $derived(!filled && !working && !waiting && !disabled ? suggestion : null);
  const track = () => {
    caret = box?.selectionStart ?? 0;
    if (!typed) dismissed = false;
  };
</script>

<!-- svelte-ignore a11y_no_static_element_interactions (a drop target; the box itself takes input) -->
<div
  class="console"
  class:disabled
  class:waiting
  class:dragging
  ondragover={(e) => hasFiles(e) && !disabled && (e.preventDefault(), (dragging = true))}
  ondragleave={() => (dragging = false)}
  ondrop={onDrop}
>
  {#if quotes.length}
    <ul class="quotes" aria-label="Quotes to send">
      {#each quotes as q, i}
        <li><span title={q}>{q}</span><button onclick={() => ((quotes = quotes.filter((_, j) => j !== i)), box?.focus())} aria-label="Remove this quote" title="Remove"><Icon name="close" size={12} /></button></li>
      {/each}
    </ul>
  {/if}
  {#if images.length || problem}
    <div class="attachments">
      <!-- Unkeyed: the same image pasted twice has the same URL. -->
      {#each images as img, i}
        <figure>
          {#if img.url.startsWith('data:image/')}<img src={img.url} alt={img.name} />{:else}<span class="paper" title={img.name}><Icon name="file" size={14} /><span>{img.name}</span></span>{/if}
          <button class="remove" onclick={() => (images = images.filter((_, j) => j !== i))} aria-label="Remove {img.name}" title="Remove">×</button>
        </figure>
      {/each}
      {#if problem}<span class="problem">{problem}</span>{/if}
    </div>
  {/if}
  {#if listing}
    <div class="menu">
      <ul class="stash" aria-label="Stashed prompts">
        {#each stash.list as st, i (st.id)}
          <li bind:this={rows[i]}>
            <button class:on={i === picked} onmousedown={(e) => e.preventDefault()} onclick={() => restore(st.id)} onmouseenter={() => (picked = i)} title={st.text}>
              <span class="desc">{st.text.trim().split('\n')[0] || 'No text'}</span>
              {#if st.images.length}<span class="source">{st.images.length} image{st.images.length > 1 ? 's' : ''}</span>{/if}
            </button>
            <button class="drop" onmousedown={(e) => e.preventDefault()} onclick={() => takeOut(st.id)} title="Delete" aria-label="Delete this stashed prompt">×</button>
          </li>
        {/each}
      </ul>
      <div class="keys" aria-hidden="true"><kbd>↑</kbd><kbd>↓</kbd> to move <kbd>Enter</kbd> to bring back <kbd>Del</kbd> to delete <kbd>Esc</kbd> to close</div>
    </div>
  {:else if opencode && text.startsWith('!')}
    <div class="menu" role="status">
      <div class="keys note"><kbd>Enter</kbd> runs this in the project's folder. The agent sees the output with your next message.</div>
    </div>
  {:else if menu.length}
    <div class="menu">
      <ul role="listbox" id="{uid}-menu" aria-label="Commands and skills">
        {#each menu as c, i (c.name)}
          {@const at = typed ? c.name.toLowerCase().indexOf(typed.query, 1) : -1}
          {@const source = /^\(([^)]+)\)\s*/.exec(c.description)}
          <li role="option" id="{uid}-{i}" aria-selected={i === pick}>
            <button class:on={i === pick} onmousedown={(e) => e.preventDefault()} onclick={() => choose(c)} onmouseenter={() => (pick = i)} title={c.description}>
              <span class="cmd">{#if at > 0 && typed?.query}{c.name.slice(0, at)}<mark>{c.name.slice(at, at + typed.query.length)}</mark>{c.name.slice(at + typed.query.length)}{:else}{label(c)}{/if}</span>
              {#if c.hint}<span class="hint">{c.hint}</span>{/if}
              <span class="desc">{source ? c.description.slice(source[0].length) : c.description}</span>
              {#if source}<span class="source">{source[1]}</span>{/if}
            </button>
          </li>
        {/each}
      </ul>
      <div class="keys" aria-hidden="true"><kbd>↑</kbd><kbd>↓</kbd> to move <kbd>Tab</kbd> or <kbd>Enter</kbd> to pick <kbd>Esc</kbd> to close</div>
    </div>
  {:else if typed && typed.sigil !== '@' && !dismissed}
    <div class="menu" role="status">
      <div class="keys note">{ready ? `Nothing matches ${typed.sigil}${typed.query}` : `Loading ${typed.sigil === '$' ? 'skills' : 'commands and skills'}...`}</div>
    </div>
  {/if}
  <textarea
    bind:this={box}
    bind:value={text}
    oninput={() => ((picking = false), track(), onInput?.())}
    onkeyup={track}
    onclick={track}
    onkeydown={onKey}
    onpaste={onPaste}
    rows="1"
    {disabled}
    placeholder={offered ? `${offered} (Tab)` : disabled ? 'Resume the session to keep going' : waiting ? `Answer ${name} above, or type a message to send after this turn` : working ? 'Enter queues a message for when this turn ends; Ctrl+X Ctrl+S sends it now' : !hints ? `Ask ${name}` : sigils.includes('$') ? `Ask ${name}: / for commands, $ for skills, @ for files` : `Ask ${name}: / for commands and skills, @ for files`}
    aria-label="Message {name}"
    role="combobox"
    aria-autocomplete="list"
    aria-expanded={menu.length > 0}
    aria-controls="{uid}-menu"
    aria-activedescendant={menu.length ? `${uid}-${pick}` : undefined}
  ></textarea>
  <div class="bar">
    <button class="attach" onclick={() => picker?.click()} {disabled} title="Attach {opencode ? 'files' : 'images'} (or paste or drop them)" aria-label="Attach {opencode ? 'files' : 'images'}"><Icon name={opencode ? 'file' : 'image'} size={15} /></button>
    <input type="file" accept={opencode ? null : IMAGE_TYPES.join(',')} multiple hidden bind:this={picker} onchange={(e) => (void attach([...(e.currentTarget.files ?? [])]), (e.currentTarget.value = ''))} />
    {#if stash.list.length}<button class="stashed" onmousedown={(e) => e.preventDefault()} onclick={toggleStash} {disabled} aria-expanded={listing} title="Stashed prompts (Ctrl+S in an empty box)">{stash.list.length} stashed</button>{/if}
    {@render toolbar?.()}
    <div class="grow"></div>
    <div class="ends">
    {#if working}<button class="round stop" onclick={onStop} title="Stop the turn (Esc)" aria-label="Stop"><Icon name="stop" size={13} /></button>{/if}
    <button class="round send" onclick={() => send()} disabled={disabled || !filled} title={working ? 'Queue: sends when this turn ends (Enter)' : 'Send (Enter)'} aria-label={working ? 'Queue' : 'Send'}><Icon name="up" size={16} /></button>
    </div>
  </div>
</div>

<style>
  .console {
    position: relative;
    background: var(--bg-chrome);
    border: 1px solid var(--border);
    border-radius: calc(16px * var(--radius-scale, 1));
    box-shadow: 0 8px 28px rgb(0 0 0 / 0.22), 0 1px 2px rgb(0 0 0 / 0.12);
    transition: border-color var(--fast) var(--ease-out);
  }
  .console.dragging {
    border-color: var(--accent);
    border-style: dashed;
  }
  .quotes {
    display: grid;
    gap: 6px;
    max-height: 30vh;
    margin: 0;
    padding: 12px 12px 0;
    overflow-y: auto;
    list-style: none;
  }
  .quotes li {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 6px 6px 6px 12px;
    border-left: 3px solid var(--accent);
    border-radius: calc(4px * var(--radius-scale, 1));
    background: var(--bg-surface);
    color: var(--fg-dim);
    font-size: calc(13px * var(--chat-scale, 1));
    line-height: 1.45;
  }
  .quotes span {
    display: -webkit-box;
    flex: 1;
    min-width: 0;
    overflow: hidden;
    overflow-wrap: anywhere;
    white-space: pre-line;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
  }
  .quotes button {
    display: grid;
    flex: none;
    width: 20px;
    height: 20px;
    padding: 0;
    place-items: center;
    border: none;
    border-radius: calc(5px * var(--radius-scale, 1));
    background: none;
    color: var(--fg-faint);
    cursor: pointer;
  }
  .quotes button:hover {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  .attachments {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 10px 12px 0;
  }
  figure {
    position: relative;
    margin: 0;
  }
  figure img {
    display: block;
    height: 56px;
    max-width: 120px;
    object-fit: cover;
    border-radius: calc(6px * var(--radius-scale, 1));
    border: 1px solid var(--border);
  }
  .paper {
    display: flex;
    box-sizing: border-box;
    height: 56px;
    max-width: 200px;
    align-items: center;
    gap: 7px;
    padding: 0 12px;
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    font-size: calc(12px * var(--chat-scale, 1));
  }
  .paper > :global(svg) {
    flex: none;
    color: var(--fg-dim);
  }
  .paper span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .remove {
    position: absolute;
    top: -6px;
    right: -6px;
    width: 18px;
    height: 18px;
    display: grid;
    place-items: center;
    padding: 0;
    font-size: calc(12px * var(--chat-scale, 1));
    line-height: 1;
    color: var(--fg-bright);
    background: var(--bg-surface);
    border: 1px solid var(--border);
    border-radius: 50%;
    cursor: pointer;
  }
  .remove:hover {
    border-color: var(--danger);
    color: var(--danger);
  }
  .problem {
    font-size: calc(12px * var(--chat-scale, 1));
    color: var(--danger);
  }
  .console.waiting:focus-within {
    border-color: color-mix(in srgb, var(--accent) 60%, var(--border));
  }
  .console:focus-within {
    border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  }
  textarea {
    display: block;
    box-sizing: border-box;
    width: 100%;
    field-sizing: content;
    min-height: 2.6em;
    max-height: 30vh;
    resize: none;
    font: inherit;
    font-size: calc(14px * var(--chat-scale, 1));
    line-height: 1.5;
    color: var(--fg-bright);
    background: transparent;
    border: none;
    padding: 14px 16px 4px;
  }
  textarea:focus-visible {
    outline: none;
  }
  textarea::placeholder {
    color: color-mix(in srgb, var(--fg-faint) 65%, transparent);
  }
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 4px 8px 8px 8px;
    font-size: calc(12px * var(--chat-scale, 1));
    color: var(--fg-faint);
  }
  .grow {
    flex: 1;
  }
  /* Stop and send wrap as one, at the end. */
  .ends {
    display: flex;
    gap: 6px;
    margin-left: auto;
  }
  :global([data-hide-composer-hints]) .keys,
  :global([data-hide-attach-button]) .attach {
    display: none;
  }
  .attach {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    padding: 0;
    border: none;
    border-radius: calc(8px * var(--radius-scale, 1));
    background: transparent;
    color: var(--fg-dim);
    cursor: pointer;
  }
  .attach:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  .stashed {
    all: unset;
    height: 26px;
    padding: 0 8px;
    border-radius: calc(8px * var(--radius-scale, 1));
    color: var(--fg-dim);
    white-space: nowrap;
    cursor: pointer;
  }
  .stashed:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  .stash li {
    display: flex;
    align-items: center;
  }
  .stash li > button:first-child {
    flex: 1;
    min-width: 0;
  }
  .menu .drop {
    flex: none;
    width: 30px;
    justify-content: center;
    color: var(--fg-faint);
  }
  .menu .drop:hover {
    color: var(--danger);
  }
  .round {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    padding: 0;
    border-radius: 50%;
    border: 1px solid transparent;
    cursor: pointer;
    transition: background var(--fast) var(--ease-out), color var(--fast) var(--ease-out);
  }
  .send {
    background: var(--accent);
    color: var(--on-accent);
  }
  .send:hover:not(:disabled) {
    background: color-mix(in srgb, var(--accent) 85%, var(--fg-bright));
  }
  .send:disabled {
    background: var(--bg-surface);
    color: var(--fg-faint);
    cursor: default;
  }
  .stop {
    background: transparent;
    color: var(--fg);
    border-color: var(--border);
  }
  .stop:hover {
    border-color: var(--danger);
    color: var(--danger);
  }
  .attach:focus-visible,
  .stashed:focus-visible,
  .drop:focus-visible,
  .round:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent);
    outline-offset: 1px;
  }
  .menu {
    position: absolute;
    left: 0;
    right: 0;
    bottom: calc(100% + 6px);
    background: var(--bg-chrome);
    border: 1px solid var(--border);
    border-radius: calc(12px * var(--radius-scale, 1));
    box-shadow: var(--shadow-pop);
    overflow: hidden;
    z-index: 2;
  }
  .menu ul {
    margin: 0;
    padding: 4px;
    list-style: none;
    /* Whole rows: eight of them, 34px each, plus the padding. */
    max-height: calc(8 * 34px + 8px);
    overflow-x: hidden;
    overflow-y: auto;
  }
  mark {
    background: none;
    color: var(--accent);
  }
  .source {
    flex: none;
    margin-left: auto;
    padding-left: 8px;
    font-size: calc(11px * var(--chat-scale, 1));
    color: var(--fg-faint);
  }
  .menu button {
    all: unset;
    box-sizing: border-box;
    display: flex;
    gap: 1.2ch;
    align-items: baseline;
    width: 100%;
    height: 34px;
    padding: 0 10px;
    align-items: center;
    border-radius: calc(8px * var(--radius-scale, 1));
    cursor: pointer;
    white-space: nowrap;
  }
  .keys {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 7px 12px;
    border-top: 1px solid var(--border);
    font-size: calc(11.5px * var(--chat-scale, 1));
    color: var(--fg-faint);
  }
  .note {
    border-top: none;
  }
  kbd {
    font: inherit;
    padding: 0 4px;
    min-width: 10px;
    text-align: center;
    border: 1px solid var(--border);
    border-bottom-width: 2px;
    border-radius: calc(4px * var(--radius-scale, 1));
    color: var(--fg-dim);
  }
  kbd + kbd {
    margin-left: -1px;
  }
  .keys kbd:not(:first-child) {
    margin-left: 6px;
  }
  .keys kbd + kbd {
    margin-left: 2px;
  }
  .menu button.on {
    background: var(--selection);
    color: var(--on-selection);
  }
  .cmd {
    font-family: var(--mono);
    font-size: var(--mono-size);
    color: var(--fg-bright);
  }
  .hint {
    font-family: var(--mono);
    font-size: var(--mono-size);
    color: var(--fg-faint);
    max-width: 24ch;
    overflow: hidden;
    text-overflow: ellipsis;
    flex: none;
  }
  .desc {
    color: var(--fg-dim);
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
</style>
