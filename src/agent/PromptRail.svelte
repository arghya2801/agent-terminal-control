<script lang="ts">
  /** A tick per message you sent, down the chat's left edge: hover to read it, click to go
   *  there (#360). The ticks of the turns on screen are lit. */
  let { list, prompts, onJump }: {
    list: HTMLElement;
    /** Each turn's message, or null for a turn without one. */
    prompts: (string | null)[];
    onJump: (turn: number) => void;
  } = $props();

  let seen = $state<Record<number, boolean>>({});
  $effect(() => {
    void prompts.length;
    const turns = [...list.querySelectorAll('.turn')];
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) seen[turns.indexOf(e.target)] = e.isIntersecting;
    }, { root: list });
    turns.forEach((t) => io.observe(t));
    return () => io.disconnect();
  });
  const brief = (t: string) => (t.length > 240 ? `${t.slice(0, 240)}…` : t);
</script>

<nav class="rail" aria-label="Your messages" data-tip-side="right">
  {#each prompts as p, i (i)}
    {#if p !== null}
      <button class:on={seen[i]} tabindex="-1" onclick={() => onJump(i)} title={brief(p) || 'Image'} aria-label="Go to: {brief(p) || 'image'}"></button>
    {/if}
  {/each}
</nav>

<style>
  .rail {
    position: absolute;
    top: 50%;
    left: 2px;
    z-index: 1;
    display: flex;
    max-height: 60%;
    flex-direction: column;
    transform: translateY(-50%);
  }
  button {
    display: grid;
    flex: 0 1 10px;
    min-height: 0;
    width: 20px;
    padding: 0;
    border: none;
    background: none;
    place-items: center start;
    padding-left: 5px;
    cursor: pointer;
  }
  button::before {
    width: 10px;
    height: 2px;
    max-height: 100%;
    border-radius: 1px;
    background: var(--fg-faint);
    content: '';
    opacity: 0.5;
  }
  button.on::before {
    background: var(--fg-bright);
    opacity: 1;
  }
  button:hover::before {
    width: 15px;
    background: var(--accent);
    opacity: 1;
  }
</style>
