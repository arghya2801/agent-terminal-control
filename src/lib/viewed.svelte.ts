/** What the pane beside the chat shows: a file on disk, or text an agent wrote in the chat. */
export type Viewed = { path: string } | { title: string; kind: 'html' | 'csv' | 'image'; text: string };

export const viewer = $state<{ shown: Viewed | null }>({ shown: null });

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
