<script lang="ts">
  import type { AgentProvider } from '../types';
  import Icon from './Icon.svelte';
  import { providerName } from './agents';
  let { provider, size = 12 }: { provider: AgentProvider; size?: number } = $props();
</script>

<span class="provider" role="img" aria-label={providerName(provider)} title={providerName(provider)}><Icon name={provider} {size} /></span>

<style>
  .provider { display: inline-grid; flex-shrink: 0; min-width: 14px; place-items: center; color: var(--fg-dim); }
</style>
