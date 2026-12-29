import { expect, it } from 'vitest';
import { HTML_CAP } from './events.ts';
import type { AgentEvent } from './protocol.ts';
import { Calls, codexTools } from './tools.ts';

it('gives Codex plain JSON schemas', () => {
  const html = codexTools().find((t) => t.name === 'show_html')!;
  expect(html.inputSchema).toMatchObject({ type: 'object', required: ['title', 'html'], properties: { html: { type: 'string' } } });
});

it('hands a call to the page and its answer back, and refuses bad arguments itself', async () => {
  const sent: AgentEvent[] = [];
  const calls = new Calls((ev) => sent.push(ev));
  const info = calls.run('atc_info', undefined);
  expect(sent).toEqual([{ t: 'call', call: 'c1', tool: 'atc_info', args: {} }]);
  calls.answer('c1', { text: 'ATC 1.0' });
  expect(await info).toEqual({ text: 'ATC 1.0' });

  expect(await calls.run('show_html', { title: 'x', html: '<p>' })).toEqual({ text: 'Shown in the chat.' });
  expect((await calls.run('show_html', { title: 'x', html: 'x'.repeat(HTML_CAP + 1) })).error).toBe(true);
  expect((await calls.run('nope', {})).error).toBe(true);
  expect((await calls.run('atc_start', { prompt: 'x', provider: 'gemini' })).error).toBe(true);
  expect(sent).toHaveLength(1);
});
