import { fromMarkdown } from 'mdast-util-from-markdown';
import type { Link, Paragraph } from 'mdast';
import { describe, expect, it } from 'vitest';
import { codePath, linkTarget, localPath } from './links';

describe('localPath', () => {
  it('finds local Windows paths', () => {
    expect(localPath('C:\\code\\a.md')).toBe('C:\\code\\a.md');
    expect(localPath('C:/code/a.md')).toBe('C:\\code\\a.md');
    expect(localPath('/C:/code/a.md')).toBe('C:\\code\\a.md');
    expect(localPath('file:///C:/my%20code/a.md')).toBe('C:\\my code\\a.md');
    expect(localPath('C:/my%20code/100%.md')).toBe('C:\\my%20code\\100%.md');
  });
  it('drops line references', () => {
    for (const ref of [':12', ':12:5', '#L12', '#L12-L20', ':12-20', '#install'])
      expect(localPath(`C:/code/a.ts${ref}`)).toBe('C:\\code\\a.ts');
  });
  it('resolves relative paths against the folder', () => {
    expect(localPath('src/a.ts:3', 'C:\\code\\')).toBe('C:\\code\\src\\a.ts');
    expect(localPath('./a%20b.md', 'C:\\code')).toBe('C:\\code\\a b.md');
    expect(localPath('a.ts:12', 'C:\\code')).toBe('C:\\code\\a.ts');
    expect(localPath('src/a.ts')).toBeNull();
  });
  it('leaves web links and other schemes alone', () => {
    for (const url of ['https://example.com', 'file://server/share/a.md', 'mailto:a@b.c', '//host/x', '\\\\host\\x', '#top', ''])
      expect(localPath(url, 'C:\\code')).toBeNull();
  });
});

describe('codePath', () => {
  it('finds paths and leaves other code alone', () => {
    expect(codePath('src/lib/links.ts:12', 'C:\\code')).toBe('C:\\code\\src\\lib\\links.ts');
    expect(codePath('.claude\\settings.json', 'C:\\code')).toBe('C:\\code\\.claude\\settings.json');
    expect(codePath('C:\\my code\\a', null)).toBe('C:\\my code\\a');
    for (const code of ['links.ts', 'and/or', '~/.claude/a.json', '%APPDATA%/a/b.json', 'git@github.com:a/b.git', 'origin/main', 'text/html', 'node/14.2', 'src/*.ts', 'npm run a/b.js', 'https://x.com/a.html', '/usr/a.sh', '\\\\host\\a.txt'])
      expect(codePath(code, 'C:\\code')).toBeNull();
  });
});

describe('linkTarget', () => {
  const target = (md: string) => linkTarget(md, ((fromMarkdown(md).children[0] as Paragraph).children[0] as Link).url);
  it('keeps the backslashes Markdown would eat', () => {
    expect(target('[a](C:\\x\\.claude\\a.md)')).toBe('C:\\x\\.claude\\a.md');
    expect(target('[a](<C:\\my code\\.a\\b.md> "t")')).toBe('C:\\my code\\.a\\b.md');
    expect(target('[a](https://example.com)')).toBe('https://example.com');
    expect(target('[![a](C:\\x\\a.png)](https://example.com)')).toBe('https://example.com');
  });
});
