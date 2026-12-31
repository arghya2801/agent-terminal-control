import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfm } from 'micromark-extension-gfm';
import { gfmFromMarkdown } from 'mdast-util-gfm';

type Unit = { text: string; from: number; to: number; type: string };

const parse = (text: string) => fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });

/** The top-level blocks, with a list as its items. */
function units(text: string): Unit[] {
  return parse(text).children
    .flatMap((n) => (n.type === 'list' ? n.children : [n]))
    .map((n) => {
      const [from, to] = [n.position!.start.offset!, n.position!.end.offset!];
      return { text: text.slice(from, to), from, to, type: n.type };
    });
}

const shape = (text: string) => JSON.stringify(parse(text), (k, v) => (k === 'position' ? undefined : v));

/** Drops the escapes the text means the same without: `@docs/my\_file.md` is no import. */
function unescape(text: string): string {
  const same = shape(text);
  for (let i = text.lastIndexOf('\\'); i >= 0; i = i ? text.lastIndexOf('\\', i - 1) : -1) {
    const without = text.slice(0, i) + text.slice(i + 1);
    if (shape(without) === same) text = without;
  }
  return text;
}

/** Whether the editor's own version of a file, `plain`, has the file's blocks one for one. */
export function mergeable(original: string, plain: string): boolean {
  const [a, b] = [units(original), units(plain)];
  return a.length === b.length && a.every((u, i) => u.type === b[i].type);
}

/** The original with only the edited blocks changed. The editor writes the whole file its own
 *  way, so `edited` is compared with `plain`, what it made of the original before any edit. */
export function mergeMarkdown(original: string, plain: string, edited: string): string {
  const [o, p, e] = [units(original), units(plain), units(edited)];
  // Longest common run of blocks.
  const len = Array.from({ length: p.length + 1 }, () => new Uint32Array(e.length + 1));
  for (let i = p.length - 1; i >= 0; i--)
    for (let j = e.length - 1; j >= 0; j--)
      len[i][j] = p[i].text === e[j].text ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const kept: number[] = e.map(() => -1);
  for (let i = 0, j = 0; i < p.length && j < e.length; )
    if (p[i].text === e[j].text) kept[j++] = i++;
    else if (len[i + 1][j] >= len[i][j + 1]) i++;
    else j++;
  // Which original block each one stands for: an edited one takes the place, and the blank
  // lines around it, of the one it replaced.
  const place = [...kept];
  for (let j = 0; j < e.length; j++) {
    if (kept[j] >= 0) continue;
    let end = j;
    while (end < e.length && kept[end] < 0) end++;
    const first = j ? kept[j - 1] + 1 : 0;
    if ((end < e.length ? kept[end] : o.length) - first === end - j)
      for (let k = j; k < end; k++) if (e[k].type === o[first + k - j].type) place[k] = first + k - j;
    j = end;
  }

  if (!e.length) return '';
  const bullet = /^[*+-]/.exec(o.find((u) => u.type === 'listItem' && /^[*+-]/.test(u.text))?.text ?? '')?.[0];
  let out = original.slice(0, o[0]?.from ?? 0);
  e.forEach((u, j) => {
    const at = place[j];
    if (j) out += at > 0 && place[j - 1] === at - 1 ? original.slice(o[at - 1].to, o[at].from) : edited.slice(e[j - 1].to, u.from);
    if (kept[j] >= 0) out += o[at].text;
    else out += unescape(bullet && u.type === 'listItem' ? u.text.replace(/^[*+-]/, bullet) : u.text);
  });
  return out + (o.length ? original.slice(o.at(-1)!.to) : '\n');
}
