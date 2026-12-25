import { describe, expect, it } from 'vitest';
import { activity, blocks, cleanCommand, isComment, relativePaths, jsonError, quoteParts, splitQuotes, withQuotes, restoreEol, summarize, thoughtLine, toolVerb } from './work';
import type { ChatItem } from '../../sidecar/protocol';

const tool = (id: string, name: string, input = '', extra: Partial<ChatItem> = {}): ChatItem => ({ id, kind: 'tool', tool: name, input, done: true, ...extra });

describe('summarize', () => {
  it('says what a run of calls did, counting distinct edited files', () => {
    expect(summarize([tool('1', 'Read', 'a.ts'), tool('2', 'Read', 'b.ts'), tool('3', 'Bash', 'npm test')])).toBe('Read 2 files and ran 1 command');
    expect(summarize([tool('1', 'Edit', 'a.ts'), tool('2', 'Edit', 'a.ts'), tool('3', 'Grep', 'x'), tool('4', 'mcp.thing')])).toBe(
      'Changed 1 file, searched the code once and used 1 tool',
    );
  });
  it('leaves out failed and declined calls, unless every call failed', () => {
    const run = [tool('1', 'Edit', 'a.ts', { error: true }), tool('2', 'Edit', 'b.ts', { declined: true, error: true }), tool('3', 'Read', 'c.ts'), tool('4', 'Bash', 'npm test', { done: false })];
    expect(summarize(run)).toBe('Read 1 file and ran 1 command');
    expect(summarize([tool('1', 'Edit', 'a.ts', { error: true })])).toBe('Changed 1 file');
    // After a stop, the unfinished edit didn't happen.
    expect(summarize([tool('1', 'Read', 'a.ts'), tool('2', 'Edit', 'b.ts', { done: false })], false)).toBe('Read 1 file');
    expect(summarize([tool('1', 'Read', 'a.ts', { error: true }), tool('2', 'Edit', 'b.ts', { done: false })], false)).toBe('Read 1 file');
  });
});

describe('blocks', () => {
  it('folds two or more calls in a row, per agent, and leaves questions alone', () => {
    const steps: ChatItem[] = [
      tool('1', 'Read'),
      tool('2', 'Bash'),
      { id: 't', kind: 'assistant', text: 'ok' },
      tool('3', 'Read'),
      tool('4', 'AskUserQuestion'),
      tool('5', 'Read', '', { parent: 'task' }),
      tool('6', 'Read', '', { parent: 'task' }),
    ];
    expect(blocks(steps).map((b) => (b.kind === 'group' ? b.items.map((i) => i.id).join('+') : b.item.id))).toEqual(['1+2', 't', '3', '4', '5+6']);
  });
});

describe('relativePaths', () => {
  it('drops the workspace from paths with either slash, in any case', () => {
    expect(relativePaths('D:\\Coding\\app\\src\\a.ts', 'D:\\Coding\\app')).toBe('src\\a.ts');
    expect(relativePaths('cat d:/coding/app/b.ts d:/other/c.ts', 'D:\\Coding\\app\\')).toBe('cat b.ts d:/other/c.ts');
    expect(relativePaths('x', null)).toBe('x');
  });
});

describe('activity', () => {
  it('names the running call or the reply, and leaves a thought to its row', () => {
    expect(activity([tool('1', 'Bash', 'npm test', { done: false })], null)).toBe('Running npm test');
    expect(activity([{ id: 'x', kind: 'thinking', text: '**Checking the resize path**\nmore' }], null)).toBe('Thinking');
    expect(activity([{ id: 'x', kind: 'assistant', text: 'Hi' }], null)).toBe('Writing');
    expect(activity([], null)).toBe('Thinking');
  });
  it('shows a short thought whole and folds a long one', () => {
    expect(isComment('The branch still exists, so I am backing up first.')).toBe(true);
    expect(isComment('x'.repeat(501))).toBe(false);
  });
  it('takes the first sentence of a thought without a heading', () => {
    expect(thoughtLine('The `fit` runs early. Then it resizes.')).toBe('The fit runs early.');
  });
});

describe('cleanCommand', () => {
  it("drops Codex's shell wrapper and a cd into the workspace", () => {
    expect(cleanCommand(`"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command 'echo it''s'`, null)).toBe("echo it's");
    expect(cleanCommand('cd "/d/Coding/app" && git status', 'D:\\Coding\\app')).toBe('git status');
    expect(cleanCommand('cd /tmp && ls', 'D:\\Coding\\app')).toBe('cd /tmp && ls');
  });

  it('names what a call did, or is doing', () => {
    expect([toolVerb('Bash'), toolVerb('Read', true), toolVerb('mcp__github__list_issues')]).toEqual(['Ran', 'Reading', 'github / list_issues']);
  });
});

describe('restoreEol', () => {
  it('keeps CRLF files CRLF and LF files LF', () => {
    expect(restoreEol('a\r\nb', 'a\nc\nd')).toBe('a\r\nc\r\nd');
    expect(restoreEol('a\nb', 'a\nc')).toBe('a\nc');
  });
  it('follows the majority ending of a mixed file and keeps a trailing newline', () => {
    expect(restoreEol('a\r\nb\r\nc\n', 'a\nb\nc\nd\n')).toBe('a\r\nb\r\nc\r\nd\r\n');
    expect(restoreEol('a\nb\nc\r\n', 'a\nb\n')).toBe('a\nb\n');
  });
});

describe('jsonError', () => {
  it('passes blank and valid JSON, reports the rest', () => {
    expect(jsonError('')).toBe('');
    expect(jsonError('{"a":1}')).toBe('');
    expect(jsonError('{"a":')).not.toBe('');
  });
});

describe('quotes', () => {
  const quotes = ['one\n\ntwo', 'three'];
  const sent = '> one\n>\n> two\n\n> three\n\nwhy?\n\n> not in front\nend';

  it('go in front of the message and come back out of it', () => {
    expect(withQuotes(quotes, 'why?\n\n> not in front\nend')).toBe(sent);
    expect(splitQuotes(sent)).toEqual({ quotes, text: 'why?\n\n> not in front\nend' });
    expect(splitQuotes(withQuotes(['a'], ''))).toEqual({ quotes: ['a'], text: '' });
    expect(splitQuotes('a > b\n> c')).toEqual({ quotes: [], text: 'a > b\n> c' });
  });

  it('are told apart from the text around them', () => {
    expect(quoteParts('look:\n> a\n\nyes >b')).toEqual([{ quote: false, text: 'look:' }, { quote: true, text: 'a' }, { quote: false, text: 'yes >b' }]);
    expect(quoteParts('  plain\n\ntext')).toEqual([{ quote: false, text: '  plain\n\ntext' }]);
  });
});
