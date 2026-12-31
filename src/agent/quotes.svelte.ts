import type { Attached } from './stash.svelte';

/** The quotes waiting in each tab's message box, by tab: cited text, and comments on
 *  changed lines from the right sidebar. */
export const quotesOf = $state<Record<string, string[]>>({});
/** What a chat about to open finds in its message box, by tab. */
export const drafts: Record<string, string> = {};
export const attachments: Record<string, Attached[]> = {};
