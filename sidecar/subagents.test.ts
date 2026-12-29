import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { claudeSubagents } from './subagents.ts';

const had = process.env.CLAUDE_CONFIG_DIR;
let home = '';
afterEach(() => {
  if (home) rmSync(home, { recursive: true, force: true });
  if (had === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = had;
});

it('lists a session\'s subagents, nested ones under the agent that started them', async () => {
  home = process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'atc-agents-'));
  const dir = join(home, 'projects', 'p', 's1', 'subagents');
  mkdirSync(dir, { recursive: true });
  const reply = (at: number, id: string, output: number, call?: string) =>
    JSON.stringify({ type: 'assistant', timestamp: new Date(at).toISOString(), message: { id, model: 'haiku', usage: { input_tokens: 5, cache_read_input_tokens: 100, output_tokens: output }, content: call ? [{ type: 'tool_use', id: call }] : [] } });
  const add = (id: string, meta: object, ...lines: string[]) => {
    writeFileSync(join(dir, `agent-${id}.jsonl`), lines.join('\n') + '\n{"cut');
    writeFileSync(join(dir, `agent-${id}.meta.json`), JSON.stringify(meta));
  };
  add('b', { description: 'Nested', toolUseId: 't2' }, reply(2000, 'm3', 1));
  add('a', { description: 'Outer', agentType: 'Explore', toolUseId: 't1' }, reply(1000, 'm1', 7), reply(1500, 'm1', 7, 't2'), reply(1600, 'm2', 3));
  add('c', { description: 'Old', toolUseId: 't0', finished: true }, reply(500, 'm4', 2));

  const list = await claudeSubagents('s1', new Set(['t1']));
  expect(list.map((x) => [x.title, x.parent, x.state])).toEqual([['Old', null, 'done'], ['Outer', null, 'running'], ['Nested', 'a', 'running']]);
  expect(list[1]).toMatchObject({ role: 'Explore', model: 'haiku', tools: 1, tokens: 115, since: 1000 });
  expect((await claudeSubagents('s1', new Set())).map((x) => x.state)).toEqual(['done', 'stopped', 'stopped']);
  expect(await claudeSubagents('none', new Set())).toEqual([]);
});
