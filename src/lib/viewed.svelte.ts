/** What the sidebar's preview shows: a file on disk, or text an agent wrote in the chat. */
export type Viewed = { path: string } | { title: string; kind: 'html' | 'csv' | 'image'; text: string };

export type SideTab = 'overview' | 'changes' | 'agents' | 'tools' | 'files' | 'preview';
const KEY = 'atc.side';

/** The sidebar right of the chat: whether it is open, and what it shows. */
class Side {
  #open = $state(false);
  #tab = $state<SideTab>('overview');
  /** The subagent the Agents tab shows: its id, or the call that started it. */
  agent = $state<string | null>(null);
  constructor() {
    try {
      const was = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      this.#open = !!was.open;
      if (was.tab) this.#tab = was.tab;
    } catch {
      // Storage unavailable: closed.
    }
  }
  #save() {
    // A preview is gone after a restart.
    if (this.#tab === 'preview') return;
    try {
      localStorage.setItem(KEY, JSON.stringify({ open: this.#open, tab: this.#tab }));
    } catch {
      // As above.
    }
  }
  get open() { return this.#open; }
  get tab() { return this.#tab; }
  set tab(t: SideTab) {
    this.#tab = t;
    this.#save();
  }
  show(tab?: SideTab) {
    this.#open = true;
    this.tab = tab ?? this.#tab;
  }
  close() {
    this.#open = false;
    this.#save();
    viewer.shown = null;
  }
  showAgent(id: string) {
    this.agent = id;
    this.show('agents');
  }
}
export const side = new Side();

class ViewerState {
  #shown = $state<Viewed | null>(null);
  /** Where the sidebar was, to go back to once the preview closes. */
  #before: { open: boolean; tab: SideTab } | null = null;
  get shown() { return this.#shown; }
  set shown(v: Viewed | null) {
    this.#shown = v;
    if (v) {
      this.#before ??= { open: side.open, tab: side.tab };
      side.show('preview');
    } else if (this.#before) {
      const { open, tab } = this.#before;
      this.#before = null;
      if (side.tab === 'preview') side.tab = tab;
      if (!open && side.open) side.close();
    }
  }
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
