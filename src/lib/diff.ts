/** Reads git's patch text for the Changes tab (#414). */

export interface DiffLine {
  kind: ' ' | '+' | '-';
  text: string;
  /** Line numbers before and after the change; a removed line has no new one. */
  old?: number;
  new?: number;
}
export interface DiffFile {
  path: string;
  /** Its path before a rename. */
  from?: string;
  status: 'changed' | 'added' | 'deleted' | 'renamed';
  binary: boolean;
  add: number;
  del: number;
  hunks: { header: string; lines: DiffLine[] }[];
}

/** `a/src/x.ts`, or quoted when the name has a quote, backslash or control character. A name
 *  with a space ends in a tab. */
function named(s: string): string {
  let name = s.replace(/\t$/, '');
  if (name.startsWith('"')) {
    try {
      name = JSON.parse(name.replace(/\\([0-7]{3})/g, (_, o) => `\\u${parseInt(o, 8).toString(16).padStart(4, '0')}`));
    } catch {
      name = name.slice(1, -1);
    }
  }
  return name.replace(/^[ab]\//, '');
}

export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  const lines = text.split('\n');
  let file: DiffFile | undefined;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('diff --git ')) {
      // Both names are the same here unless `rename` lines follow, so either half will do.
      const names = l.slice('diff --git '.length);
      files.push((file = { path: named(names.slice((names.length + 1) / 2)), status: 'changed', binary: false, add: 0, del: 0, hunks: [] }));
    } else if (!file) continue;
    else if (l.startsWith('new file')) file.status = 'added';
    else if (l.startsWith('deleted file')) file.status = 'deleted';
    else if (l.startsWith('rename from ')) Object.assign(file, { status: 'renamed', from: named(l.slice(12)) });
    else if (l.startsWith('rename to ')) file.path = named(l.slice(10));
    else if (l.startsWith('Binary files ')) file.binary = true;
    else if (l.startsWith('+++ ') && l !== '+++ /dev/null') file.path = named(l.slice(4));
    else {
      const at = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)/.exec(l);
      if (!at) continue;
      let old = +at[1];
      let next = +at[3];
      // Counted, not guessed: a removed line can itself start with `--`.
      let oldLeft = +(at[2] ?? 1);
      let nextLeft = +(at[4] ?? 1);
      const hunk: DiffFile['hunks'][number] = { header: at[5], lines: [] };
      while ((oldLeft > 0 || nextLeft > 0) && i + 1 < lines.length) {
        const row = lines[++i];
        const kind = row[0];
        const body = row.slice(1).replace(/\r$/, '');
        if (kind === '+') hunk.lines.push({ kind, text: body, new: next++ }), nextLeft--, file.add++;
        else if (kind === '-') hunk.lines.push({ kind, text: body, old: old++ }), oldLeft--, file.del++;
        else if (kind !== '\\') hunk.lines.push({ kind: ' ', text: body, old: old++, new: next++ }), oldLeft--, nextLeft--;
      }
      file.hunks.push(hunk);
    }
  }
  return files;
}

/** The longest run of lines a comment quotes. */
const QUOTED = 40;

/** A comment on some lines of a file, as the agent reads it. */
export function commentOn(path: string, lines: DiffLine[], comment: string): string {
  // Removed lines have only their old numbers; a mix is named by the lines that remain.
  const now = lines.filter((l) => l.new !== undefined);
  const at = now.length ? now.map((l) => l.new!) : lines.map((l) => l.old!);
  const range = at[0] === at.at(-1) ? `${at[0]}` : `${at[0]}-${at.at(-1)}`;
  const shown = lines.slice(0, QUOTED).map((l) => l.kind + l.text);
  if (lines.length > QUOTED) shown.push(`(${lines.length - QUOTED} more lines)`);
  return `${path}:${range}${now.length ? '' : ' (removed)'}: ${comment.trim()}\n\n${shown.join('\n')}`;
}
