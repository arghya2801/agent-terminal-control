import { expect, it } from 'vitest';
import { mint } from './ids.ts';
import { formAnswer, historyOf, questionsOf, toolItem } from './opencode.ts';

it('names OpenCode tools and their arguments as the chat does', () => {
  expect(toolItem('a', 'shell', { status: 'completed', input: { command: 'ls' }, content: [{ type: 'text', text: 'x' }], metadata: { exit: 1 } }))
    .toMatchObject({ tool: 'Shell', input: 'ls', body: 'ls', output: 'x', done: true, error: true });
  expect(toolItem('b', 'edit', { status: 'running', input: { path: 'a.txt', oldString: 'one', newString: 'two' } }))
    .toMatchObject({ tool: 'Edit', input: 'a.txt', body: '-one\n+two', done: false, error: false });
  expect(toolItem('c', 'shell', { status: 'error', input: { command: 'rm' }, error: { type: 'permission.rejected', message: 'no' } }))
    .toMatchObject({ declined: true, error: true, output: 'no' });
});

it('reads a transcript, with each turn ending on its own tokens', () => {
  const tokens = { input: 100, output: 5, reasoning: 1, cache: { read: 2, write: 0 } };
  const items = historyOf([
    { type: 'user', id: 'm1', text: 'hi', time: { created: 1000 }, files: [{ mime: 'image/png', data: 'AA' }] },
    { type: 'assistant', id: 'm2', time: { created: 1100 }, content: [{ type: 'reasoning', text: 'hm' }, { type: 'text', text: 'hello' }, { type: 'text', text: 'again' }], tokens, cost: 0.5 },
    { type: 'synthetic', id: 'm3', text: 'not shown', time: { created: 1200 } },
    { type: 'idle', id: 'm4', outcome: 'interrupted', time: { created: 3000 } },
    { type: 'idle', id: 'm5', outcome: 'succeeded', time: { created: 4000 } },
  ]).map((e) => (e.t === 'item' ? e.item : null));
  expect(items).toMatchObject([
    { id: 'm1', kind: 'user', turn: 'm1', images: ['data:image/png;base64,AA'] },
    { id: 'm2:r0', kind: 'thinking' },
    { id: 'm2:t0', text: 'hello' },
    { id: 'm2:t1', text: 'again' },
    { kind: 'notice', text: 'Interrupted' },
    { id: 'm4', kind: 'turn', durationMs: 2000, costUsd: 0.5, tokens: { input: 100, cacheRead: 2, output: 6 } },
    { id: 'm5', kind: 'turn' },
  ]);
  expect(items.at(-1)?.tokens).toBeUndefined();
});

it('turns a form into questions, and picked labels back into its values', () => {
  const form = { title: 'Questions', fields: [
    { key: 'a', type: 'string', title: 'Pick', description: 'Which?', options: [{ value: 'v1', label: 'One' }] },
    { key: 'b', type: 'multiselect', options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }] },
    { key: 'c', type: 'boolean' },
    { key: 'd', type: 'integer' },
  ] };
  expect(questionsOf(form)[0]).toEqual({ id: 'a', question: 'Which?', header: 'Pick', multi: undefined, options: [{ label: 'One', description: undefined }] });
  expect(formAnswer(form, { a: ['One'], b: ['X', 'typed'], c: ['No'], d: ['3'] })).toEqual({ a: 'v1', b: ['x', 'typed'], c: false, d: 3 });
  expect(formAnswer(form, {})).toEqual({});
});

it('makes message ids in order', async () => {
  const m = mint();
  await new Promise((r) => setTimeout(r, 5));
  expect(m).toMatch(/^msg_[0-9a-f]{12}[0-9a-z]{14}$/);
  expect(mint() > m).toBe(true);
});
