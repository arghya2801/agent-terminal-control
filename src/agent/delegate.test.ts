import { expect, it } from 'vitest';
import type { ChatItem } from '../../sidecar/protocol';
import { childMode, lastMessages, lastReply, waitsOn } from './delegate';

it('never starts an agent in a looser mode', () => {
  const level: Record<string, number> = { plan: 0, build: 3, 'read-only': 1, default: 1, acceptEdits: 2, workspace: 2, auto: 3, 'full-access': 4, bypassPermissions: 4 };
  for (const mode of Object.keys(level)) for (const p of ['claude', 'codex', 'opencode'] as const) {
    // Codex has nothing stricter than reading without changes, which plan mode also allows.
    expect(level[childMode(mode, p)], `${mode} to ${p}`).toBeLessThanOrEqual(Math.max(1, level[mode]));
  }
  expect(childMode('dontAsk', 'claude')).toBe('default');
  expect(childMode(null, 'codex')).toBe('read-only');
  expect(childMode('default', 'opencode')).toBe('plan');
});

it('finds a wait that would go in a circle', () => {
  const waiting = new Map([['a', ['b']], ['b', ['c', 'd']], ['d', ['b']]]);
  expect(waitsOn(waiting, 'b', 'd')).toBe(true);
  expect(waitsOn(waiting, 'a', 'c')).toBe(true);
  expect(waitsOn(waiting, 'c', 'a')).toBe(false);
  expect(waitsOn(waiting, 'd', 'a')).toBe(false);
});

it('reads messages, not tool calls or what subagents said', () => {
  const items = [
    { id: '1', kind: 'user', text: 'hi' },
    { id: '2', kind: 'assistant', text: 'Looking.' },
    { id: '3', kind: 'tool', tool: 'Bash', output: 'secret' },
    { id: '4', kind: 'assistant', text: 'from a subagent', parent: '3' },
    { id: '5', kind: 'assistant', text: 'Done.' },
  ] as ChatItem[];
  expect(lastMessages(items, 2, 'Claude')).toBe('Claude: Looking.\n\nClaude: Done.');
  expect(lastReply(items)).toBe('Done.');
  expect(lastReply([...items, { id: '6', kind: 'user', text: 'more' } as ChatItem])).toBe('');
});
