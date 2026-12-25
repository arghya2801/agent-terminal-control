<script lang="ts">
  import Page from '../lib/Page.svelte';
  import ConfigSection from '../settings/ConfigSection.svelte';

  /** A project's CLAUDE.md, AGENTS.md, rules, Claude's memory of it and its settings (#388). */
  let { path, name, onClose }: { path: string; name: string; onClose: () => void } = $props();
</script>

<Page title="Instructions and memory: {name}" modal {onClose}>
  <ConfigSection project={path} only />
</Page>
