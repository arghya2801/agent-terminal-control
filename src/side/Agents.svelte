<script lang="ts">
  import { setContext } from 'svelte';
  import { agents, readAgents, stopTask } from '../agent/agent.svelte';
  import AgentMessage from '../agent/AgentMessage.svelte';
  import Markdown from '../agent/Markdown.svelte';
  import ToolLine from '../agent/ToolLine.svelte';
  import { thoughtLine } from '../agent/work';
  import Icon from '../lib/Icon.svelte';
  import { formatTokens, modelLabel } from '../lib/costs';
  import { duration } from '../lib/format';
  import { side } from '../lib/viewed.svelte';
  import { tree } from './tree';
  import type { SubAgent } from '../../sidecar/protocol';
  import type { TabSummary } from '../types';

  /** The chat's subagents, nested ones under the agent that started them, and the
   *  conversation of the one picked (#389). */
  let { tab }: { tab: TabSummary } = $props();

  setContext('cwd', () => tab.cwd);
  const key = $derived(tab.key);
  const s = $derived(agents[key]);
  const rows = $derived(tree(s?.subagents ?? []));
  const picked = $derived(side.agent ? s?.subagents.find((a) => a.id === side.agent || a.call === side.agent) : undefined);
  const chat = $derived(picked && s?.agentChat?.agent === picked.id ? s.agentChat.items : null);

  // Reads the chat again when its transcript changed. A running Codex agent's stamp is
  // only good to the second, so that one is read on every new list.
  const stamp = $derived(picked && `${picked.id} ${picked.updated} ${picked.state}`);
  $effect(() => {
    void stamp;
    if (picked?.state === 'running') void s?.subagents;
    if (picked) readAgents(key, picked.id);
  });

  let box = $state<HTMLElement>();
  let stuck = true;
  // The id alone: `picked` is a new object after every read of the list.
  const pickedId = $derived(picked?.id);
  $effect(() => {
    void pickedId;
    stuck = true;
  });
  $effect(() => {
    void chat;
    if (stuck && box) box.scrollTop = box.scrollHeight;
  });

  const STATE = { running: 'Running', done: 'Done', stopped: 'Stopped' };
  const facts = (a: SubAgent) =>
    [a.role, a.model && modelLabel(a.model), a.tokens && `${formatTokens(a.tokens)} tokens`, a.tools && `${a.tools} ${a.tools === 1 ? 'tool call' : 'tool calls'}`, a.updated > a.since && duration(a.updated - a.since)].filter(Boolean).join(', ');
  /** The background task to stop: Claude's has the agent's id, Codex's its thread. */
  const stoppable = (a: SubAgent) => s?.background.some((b) => b.id === a.id);
</script>

{#if !s}
  <p class="empty">Open this tab as a chat to see its subagents.</p>
{:else if picked}
  <div class="head">
    <button class="back" onclick={() => (side.agent = null)} title="All subagents" aria-label="All subagents"><Icon name="back" size={14} /></button>
    <div class="name"><strong title={picked.title}>{picked.title}</strong><span>{[STATE[picked.state], facts(picked)].filter(Boolean).join(', ')}</span></div>
    {#if stoppable(picked)}<button class="btn" onclick={() => stopTask(tab.key, picked.id)}>Stop</button>{/if}
  </div>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (scrolls with the keyboard) -->
  <div class="chat" bind:this={box} tabindex="0" role="log" aria-label="Conversation of {picked.title}" onscroll={(e) => (stuck = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight < 40)}>
    {#each chat ?? [] as it (it.id)}
      {#if it.kind === 'user' || it.kind === 'message'}{#if it.text}<AgentMessage from={it.from ?? 'Task from the agent'} text={it.text} />{/if}
      {:else if it.kind === 'tool'}<ToolLine item={it} live={picked.state === 'running'} cwd={tab.cwd} />
      {:else if it.kind === 'assistant'}{#if it.text}<div class="said"><Markdown text={it.text} /></div>{/if}
      {:else if it.kind === 'thinking'}{#if it.text}<details class="thought"><summary>{thoughtLine(it.text) || 'Thought'}</summary><Markdown text={it.text} /></details>{/if}
      {:else if it.kind === 'notice'}<p class="notice" class:error={it.error}>{it.text}</p>{/if}
    {:else}
      <p class="empty">{chat ? 'Nothing yet.' : 'Reading its conversation'}</p>
    {/each}
  </div>
{:else if rows.length}
  <ul>
    {#each rows as { agent: a, depth } (a.id)}
      <li style:padding-left="{Math.min(depth, 6) * 18}px">
        <button class="agent" onclick={() => (side.agent = a.id)}>
          <span class="dot {a.state}" title={STATE[a.state]}></span>
          <span class="name"><strong>{a.title}</strong><span>{[a.state === 'done' ? '' : STATE[a.state], facts(a)].filter(Boolean).join(', ')}</span></span>
        </button>
        {#if stoppable(a)}<button class="btn" onclick={() => stopTask(tab.key, a.id)}>Stop</button>{/if}
      </li>
    {/each}
  </ul>
{:else}
  <p class="empty">No subagents in this chat yet. When the agent starts one, you can follow its conversation here.</p>
{/if}

<style>
  .empty {
    margin: 0;
    padding: 16px;
    color: var(--fg-dim);
  }
  ul {
    flex: 1;
    min-height: 0;
    margin: 0;
    padding: 8px;
    overflow-y: auto;
    list-style: none;
  }
  li {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .agent {
    display: flex;
    flex: 1;
    min-width: 0;
    align-items: baseline;
    gap: 10px;
    padding: 8px;
    border: none;
    border-radius: calc(7px * var(--radius-scale, 1));
    background: none;
    color: var(--fg);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .agent:hover,
  .back:hover {
    background: var(--bg-hover);
  }
  .agent:focus-visible,
  .back:focus-visible,
  .btn:focus-visible,
  .chat:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent);
    outline-offset: -2px;
  }
  .name {
    display: grid;
    flex: 1;
    min-width: 0;
    gap: 2px;
  }
  .name strong {
    overflow: hidden;
    color: var(--fg-bright);
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name span {
    color: var(--fg-dim);
    font-variant-numeric: tabular-nums;
  }
  .dot {
    width: 8px;
    height: 8px;
    flex: none;
    border-radius: 50%;
    background: var(--fg-faint);
  }
  .dot.running {
    background: var(--warn);
  }
  .dot.done {
    background: var(--ok);
  }
  .head {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
    padding: 8px 12px 8px 8px;
    border-bottom: 1px solid var(--border);
  }
  .back {
    display: grid;
    width: 28px;
    height: 28px;
    flex: none;
    place-items: center;
    border: none;
    border-radius: calc(6px * var(--radius-scale, 1));
    background: none;
    color: var(--fg-dim);
    cursor: pointer;
  }
  .btn {
    flex: none;
    padding: 4px 12px;
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    background: var(--bg-surface);
    color: var(--fg);
    font: inherit;
    cursor: pointer;
  }
  .btn:hover {
    background: var(--bg-hover);
    color: var(--fg-bright);
  }
  .chat {
    flex: 1;
    min-height: 0;
    padding: 14px 16px;
    overflow-y: auto;
    font-size: calc(13px * var(--chat-scale, 1));
    line-height: 1.55;
    user-select: text;
  }
  .said,
  .thought {
    margin: 10px 0;
  }
  .thought summary {
    color: var(--fg-dim);
    cursor: pointer;
  }
  .notice {
    margin: 10px 0;
    color: var(--fg-dim);
    white-space: pre-wrap;
  }
  .notice.error {
    color: var(--danger);
  }
</style>
