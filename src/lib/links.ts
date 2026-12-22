/** The Windows path a link points at, or null for anything else. Relative paths need `cwd`. */
export function localPath(url: string, cwd?: string | null): string | null {
  const file = /^file:\/\/\/(?=[a-zA-Z]:)/i;
  let p = url.replace(file, '').replace(/^\/(?=[a-zA-Z]:)/, '');
  // Line references: `a.ts:12`, `a.ts:12:5`, `a.ts#L12-L20`.
  p = p.replace(/(#L\d+(C\d+)?(-L?\d+(C\d+)?)?|(:\d+){1,2}(-\d+)?)$/, '');
  // A heading anchor: `README.md#install`.
  p = p.replace(/(\.\w+)#[^\\/]*$/, '$1');
  try {
    p = decodeURIComponent(p);
  } catch {
    // A literal `%` in a file name.
  }
  if (/^[a-zA-Z]:[\\/]/.test(p)) return p.replaceAll('/', '\\');
  // Another scheme, a root or share path, or an anchor.
  if (!cwd || !p || /^([a-z][a-z0-9+.-]+:|[\\/#?])/i.test(p)) return null;
  return `${cwd.replace(/[\\/]+$/, '')}\\${p.replace(/^\.[\\/]/, '')}`.replaceAll('/', '\\');
}

/** The path that inline code names, or null: a drive path, or a relative one with a folder and an extension. */
export function codePath(code: string, cwd?: string | null): string | null {
  const drive = /^[a-zA-Z]:[\\/][^\n*?"<>|]*$/;
  const relative = /^(?![~%]|[^\\/]*@.*:)[^\s*?"<>|(){}$=;,`']*[\\/][^\s*?"<>|(){}$=;,`'\\/]*\.[a-zA-Z]\w{0,9}((:\d+){1,2}(-\d+)?|#L\d+(-L?\d+)?)?$/;
  return drive.test(code) || relative.test(code) ? localPath(code, cwd) : null;
}

/** A link's destination as written: Markdown reads `\.` as `.`, which eats `C:\x\.claude`. */
export function linkTarget(source: string, url: string): string {
  if (!/^[a-zA-Z]:/.test(url)) return url;
  return /\]\(\s*<?([a-zA-Z]:\\[^\n>]*?)>?(?:\s+["'][^\n]*)?\)$/.exec(source)?.[1] ?? url;
}
