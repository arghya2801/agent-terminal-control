<script lang="ts">
  import MarkdownEditor from '../lib/MarkdownEditor.svelte';
  import { appState, saveNotes } from '../lib/stores.svelte';
  import { focusActiveTerminal } from '../terminal/manager';

  /** notes.md under the Open view (#132), edited in place as formatted text (#150). */
  let last: string | undefined;
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="notes"
  onfocusout={() => last !== undefined && saveNotes(last, true)}
  onkeydown={(e) => {
    if (e.key === 'Escape') focusActiveTerminal();
  }}
>
  <MarkdownEditor value={appState.notes} label="Notes" placeholder="Write notes. Type - [ ] for a checkbox." onChange={(md) => saveNotes((last = md))} />
</div>

<style>
  .notes {
    display: flex;
    flex: 1;
    min-height: 0;
    font-size: calc(12px * var(--ui-scale, 1));
  }
</style>
