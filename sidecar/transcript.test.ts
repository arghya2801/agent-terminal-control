import { expect, it } from 'vitest';
import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { withEarlier } from './transcript.ts';

const line = (uuid: string, parentUuid: string | null, type: string, more: object = {}) => ({ uuid, parentUuid, type, ...more });
const call = (id: string, tool: string) => ({ message: { id, content: [{ type: 'tool_use', id: tool }] } });
const result = (tool: string) => ({ message: { content: [{ type: 'tool_result', tool_use_id: tool }] } });
const read = (lines: object[], recent: string[]) =>
  withEarlier([...lines.map((l) => JSON.stringify(l)), '{"cut'].join('\n'), recent.map((uuid) => ({ uuid, type: 'user' }) as SessionMessage)).map((m) => m.uuid);

const before = [
  line('p1', null, 'user'),
  line('old', 'p1', 'assistant', { message: { id: 'm0' } }),
  // A rewind to p1 left `old` behind.
  line('a1', 'p1', 'assistant', call('m1', 't1')),
  line('a2', 'a1', 'assistant', call('m1', 't2')),
  line('r1', 'a1', 'user', result('t1')),
  line('r2', 'a2', 'user', result('t2')),
  line('kid', null, 'user', { isSidechain: true }),
  line('a3', 'r2', 'assistant', { message: { id: 'm2' } }),
];
const boundary = (uuid: string, from: string) => line(uuid, null, 'system', { subtype: 'compact_boundary', logicalParentUuid: from });

it('puts what came before each compaction ahead of what the SDK returns', () => {
  const lines = [...before, boundary('c1', 'a3'), line('s1', 'c1', 'user'), line('a4', 's1', 'assistant', { message: { id: 'm3' } }), boundary('c2', 'a4'), line('s2', 'c2', 'user'), line('a5', 's2', 'assistant', { message: { id: 'm4' } })];
  expect(read(lines, ['s2', 'a5'])).toEqual(['p1', 'a1', 'a2', 'r1', 'r2', 'a3', 's1', 'a4', 's2', 'a5']);
});

it('shows a message the compaction kept once, where it was said', () => {
  const lines = [...before, boundary('c1', 'a3'), line('s1', 'c1', 'user'), line('a4', 's1', 'assistant', { message: { id: 'm3' } })];
  expect(read(lines, ['s1', 'a3', 'a4'])).toEqual(['p1', 'a1', 'a2', 'r1', 'r2', 'a3', 's1', 'a4']);
});
