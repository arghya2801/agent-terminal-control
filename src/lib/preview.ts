/** Reading a page or table somebody else wrote, for the viewer. */

/** Runs in the page. It says how tall the page is. It has no address, so its own links would lead nowhere: they go to ATC. */
const LINKS = `addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute('href');
  if (href[0] !== '#') return parent.postMessage({ atcLink: href }, '*');
  const to = href === '#' ? document.documentElement : document.getElementById(decodeURIComponent(href.slice(1)));
  if (to) to.scrollIntoView();
});
new ResizeObserver(() => parent.postMessage({ atcHeight: Math.ceil(document.documentElement.getBoundingClientRect().height) }, '*')).observe(document.documentElement);`;

/** ATC's colours and font ahead of a page an agent drew, for its own styles to use or replace. */
export function themed(html: string, css: Pick<CSSStyleDeclaration, 'getPropertyValue'>): string {
  const v = (name: string) => css.getPropertyValue(name).trim();
  const vars = { '--fg': v('--fg'), '--fg-dim': v('--fg-dim'), '--bg': v('--bg'), '--surface': v('--bg-surface'), '--border': v('--border'), '--accent': v('--accent'), '--ok': v('--ok'), '--warn': v('--warn'), '--danger': v('--danger') };
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? '<!doctype html>';
  return `${doctype}<style>:root{${Object.entries(vars).map(([k, x]) => `${k}:${x}`).join(';')};color-scheme:${v('color-scheme') || 'dark'};background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,sans-serif}</style>${html.replace(/^\s*<!doctype[^>]*>/i, '')}`;
}

/**
 * The page with a policy ahead of its own markup: it runs its scripts and reads nothing but
 * itself, or with `online` also the web. Never ATC's own address, which is plain http: a GET
 * there can call the app. What a frame may navigate to is up to index.html's `frame-src`.
 */
export function sandboxed(html: string, online = false): string {
  const from = `data: blob:${online ? ' https:' : ''}`;
  const policy = `default-src 'none'; style-src 'unsafe-inline' ${from}; script-src 'unsafe-inline' 'unsafe-eval' ${from}; img-src ${from}; font-src ${from}; media-src ${from}; worker-src blob:; connect-src ${from}`;
  const head = `<meta http-equiv="Content-Security-Policy" content="${policy}"><script>${LINKS}</script>`;
  // After the doctype, or the page would draw in quirks mode.
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? '';
  return doctype + head + html.slice(doctype.length);
}

/** Whether a page loads anything from the web, and so looks wrong without it. */
export const usesWeb = (html: string) =>
  /<(?:script|link|img|source|video|audio)\b[^>]*\s(?:src|href)\s*=\s*["']?(?:https?:)?\/\/|url\(\s*["']?https?:|@import\s+["']https?:|\b(?:fetch\(|from|import)\s*\(?["']https?:/i.test(html);

/** Rows of a CSV file, separated by whichever of , ; tab or | its first line has most of. */
export function parseCsv(text: string): string[][] {
  const first = /^(?:"(?:[^"]|"")*"|[^"\r\n])*/.exec(text)![0].replace(/"(?:[^"]|"")*"/g, '');
  const sep = [',', ';', '\t', '|'].reduce((a, b) => (first.split(b).length > first.split(a).length ? b : a));
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    // A blank line is not a row.
    if (row.length > 1 || cell) rows.push(row);
    row = [];
    cell = '';
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[i++];
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) row.push(cell), (cell = '');
    else if (c === '\n') endRow();
    else if (c !== '\r') cell += c;
  }
  endRow();
  return rows;
}
