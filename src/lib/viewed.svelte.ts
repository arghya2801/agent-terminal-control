/** What a preview shows: a file on disk, or text from the chat. */
export type Viewed = { path: string } | { title: string; kind: 'html' | 'csv' | 'image'; text: string };

const KEY = 'atc.overview';

/** The overview right of the chat, and the page about the tab that covers the chat. */
class Side {
  #open = $state(true);
  page = $state<'changes' | 'agents' | 'tools' | null>(null);
  /** The subagent the Subagents page shows: its id, or the call that started it. */
  agent = $state<string | null>(null);
  constructor() {
    try {
      this.#open = localStorage.getItem(KEY) !== 'closed';
    } catch {
      // Storage unavailable: open.
    }
  }
  get open() { return this.#open; }
  set open(on: boolean) {
    this.#open = on;
    try {
      localStorage.setItem(KEY, on ? 'open' : 'closed');
    } catch {
      // As above.
    }
  }
  showAgent(id: string | null) {
    this.agent = id;
    this.page = 'agents';
  }
}
export const side = new Side();

/** The enlarged preview, over the chat. Small ones are drawn in the chat itself. */
class ViewerState {
  shown = $state<Viewed | null>(null);
}
export const viewer = new ViewerState();

export const viewable = (path: string) => /\.(html?|csv|tsv|png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i.test(path);

/** A chat code block the viewer can draw, or null. */
export function viewedCode(lang: string | null | undefined, text: string): Viewed | null {
  switch (lang?.toLowerCase()) {
    case 'html': return { title: 'HTML', kind: 'html', text };
    case 'csv':
    case 'tsv': return { title: lang.toUpperCase(), kind: 'csv', text };
    case 'svg': return { title: 'SVG', kind: 'image', text: `data:image/svg+xml,${encodeURIComponent(text)}` };
    default: return null;
  }
}
