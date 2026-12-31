import { expect, it, vi } from 'vitest';
import { HTML_CAP } from './events.ts';
import type { AgentEvent } from './protocol.ts';
import { bareName, Calls, codexTools, serveTools } from './tools.ts';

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

it('serves OpenCode the tools over MCP, each call to its own session', async () => {
  const sent: AgentEvent[] = [];
  const calls = new Calls((ev) => sent.push(ev));
  const { url, headers, close } = await serveTools((session) => (session === 'ses_a' ? calls : undefined));
  const ask = async (method: string, params?: unknown, auth: Record<string, string> = headers) => {
    const res = await fetch(url, { method: 'POST', headers: { ...auth, connection: 'close' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return res.ok ? JSON.parse(/^data: (.*)$/m.exec(await res.text())![1]) : res.status;
  };
  expect(await ask('tools/list', undefined, {})).toBe(401);
  expect((await ask('tools/list')).result.tools.map((t: { name: string }) => t.name)).toContain('atc_start');
  expect((await ask('nope')).error.code).toBe(-32601);
  const call = (session: string) => ask('tools/call', { name: 'atc_info', arguments: {}, _meta: { 'ai.opencode/sessionID': session } });
  expect((await call('ses_b')).result.isError).toBe(true);
  const info = call('ses_a');
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  calls.answer('c1', { text: 'ATC 1.0' });
  expect((await info).result.content[0].text).toBe('ATC 1.0');
  close();
  expect(['mcp__atc__atc_info', 'atc_show_html', 'atc_info', 'atc_other'].map(bareName)).toEqual(['atc_info', 'show_html', 'atc_info', 'atc_other']);
});
