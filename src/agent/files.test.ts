import { expect, it } from 'vitest';
import { fileName, sendableType } from './files';
import { markdownOf } from './export';
import { apply, emptyState } from './apply';
import { atText, triggerOf, triggerText } from '../side/automation';

const bytes = (s: string) => new TextEncoder().encode(s);

it('goes by what a file holds, not by the type a browser gives it', () => {
  expect(sendableType('video/mp2t', bytes('export const a = 1;'))).toBe('text/plain');
  expect(sendableType('', bytes('%PDF-1.7'))).toBe('application/pdf');
  expect(sendableType('video/mp4', new Uint8Array([0, 0, 0, 24]))).toBe('video/mp4');
  expect(sendableType('application/zip', new Uint8Array([80, 75, 3, 4, 0]))).toBeNull();
  expect(fileName(`data:text/plain;name=${encodeURIComponent('my notes; é.txt')};base64,QQ==`)).toBe('my notes; é.txt');
  expect(fileName('data:image/png;base64,QQ==')).toBe('');
});

it('writes a chat as Markdown', () => {
  expect(
    markdownOf('Fix it', 'OpenCode', [
      { id: '1', kind: 'user', text: 'why?', files: ['a.log'] },
      { id: '2', kind: 'thinking', text: 'hidden' },
      { id: '3', kind: 'tool', tool: 'Shell', input: 'echo `x`', error: true },
      { id: '4', kind: 'tool', tool: 'Read', input: 'sub.ts', parent: '3' },
      { id: '5', kind: 'assistant', text: 'Because.' },
      { id: '6', kind: 'turn' },
    ]),
  ).toMatch(/^# Fix it\n\n## You\n\nwhy\?\n\n\*Attached: a\.log\*\n\n## OpenCode\n\n> .+ `` echo `x` `` \(failed\)\n\nBecause\.\n$/);
});

it('offers Redo after a rewind until the next message', () => {
  const s = emptyState();
  for (const id of ['a', 'b']) apply(s, { t: 'item', item: { id, kind: 'user', text: id } });
  apply(s, { t: 'rewound', to: 'b', redo: true });
  expect([s.items.length, s.undone]).toEqual([1, true]);
  apply(s, { t: 'kept' });
  expect(s.undone).toBe(false);
});

it('says when an automation runs, and reads the form', () => {
  const when = { count: 1, unit: 'hours', at: '2027-01-05T09:00', cron: ' 0 9 * * 1 ' };
  expect(triggerOf({ ...when, type: 'every' })).toEqual({ type: 'every', every: '1 hours' });
  expect(triggerOf({ ...when, type: 'cron' })).toEqual({ type: 'cron', cron: '0 9 * * 1' });
  expect(triggerText({ type: 'every', every: '1 hours' })).toBe('Every hour');
  expect(triggerText({ type: 'every', every: '90 minutes' })).toBe('Every 90 minutes');
  expect(atText(Date.parse('2027-01-05T09:00'))).toBe('2027-01-05T09:00');
});
