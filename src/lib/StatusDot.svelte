<script lang="ts">
  import type { TabMark } from './format';

  let { mark, title }: { mark: TabMark; title: string } = $props();
</script>

<span class="dot {mark}" {title} aria-label={title}></span>

<style>
  .dot {
    display: inline-block;
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    transition: background-color var(--enter), box-shadow var(--enter);
  }
  /* Idle and seen asks nothing of you, so it looks like a plain shell: colour means act or wait. */
  .open,
  .idle {
    box-shadow: inset 0 0 0 1px var(--fg-faint);
  }
  .interrupted {
    background: var(--danger);
  }
  /* Rings out twice when it lands, then holds: the one thing here that moves unasked. */
  .attention {
    background: var(--accent);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 27%, transparent);
    animation: ping 0.9s var(--ease-out) 2;
  }
  /* A diamond, not a dot: it asks a question, so it reads apart from "finished" without colour. */
  .blocked {
    --ping: var(--info);
    background: var(--info);
    border-radius: calc(1px * var(--radius-scale, 1));
    transform: rotate(45deg);
    animation: ping 0.9s var(--ease-out) 2;
  }
  .working {
    background: var(--warn);
    animation: pulse 1.2s ease-in-out infinite;
  }
  /* Working, but not itself: the same colour, hollow and still. */
  .agents {
    box-shadow: inset 0 0 0 1.5px var(--warn);
  }
  @keyframes pulse {
    50% {
      opacity: 0.35;
    }
  }
  @keyframes ping {
    from {
      box-shadow: 0 0 0 0 color-mix(in srgb, var(--ping, var(--accent)) 70%, transparent);
    }
    to {
      box-shadow: 0 0 0 7px transparent;
    }
  }
  /* Settings > Appearance > State shapes: each state its own outline, for reading without colour. */
  :global([data-shapes]) .working {
    border-radius: calc(1px * var(--radius-scale, 1));
  }
  :global([data-shapes]) .interrupted {
    border-radius: 0;
    clip-path: polygon(50% 0, 100% 100%, 0 100%);
    width: 8px;
    height: 7px;
  }
  :global([data-shapes]) .attention {
    width: 7px;
    height: 7px;
  }
  :global([data-still]) .working,
  :global([data-still]) .attention,
  :global([data-still]) .blocked {
    animation: none;
  }
</style>
