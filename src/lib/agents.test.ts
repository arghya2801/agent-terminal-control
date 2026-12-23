import { expect, it } from 'vitest';
import { enabledAgents, migrateSessionNames, sessionKey, setAgent } from './agents';
import type { Settings } from '../types';
import { parseSavedTabs } from './restore';

it('keeps identical native IDs separate and preserves explicit names during migration', () => {
  expect(sessionKey({ provider: 'codex', id: 'same' })).toBe('codex:same');
  expect(migrateSessionNames({ same: 'legacy', 'claude:same': 'new', 'codex:same': 'Codex' }))
    .toEqual({ 'claude:same': 'new', 'codex:same': 'Codex' });
});

it('restores legacy sessions as Claude and keeps Codex launches and selection', () => {
  const saved = parseSavedTabs(JSON.stringify({ tabs: [
    { kind: 'session', sessionId: 'same', cwd: 'D:\\p', customTitle: 'Legacy' },
    { kind: 'agent', provider: 'codex', cwd: 'D:\\p', customTitle: 'Fresh' },
  ], active: 1 }));
  expect(saved?.tabs[0]).toMatchObject({ provider: 'claude', customTitle: 'Legacy' });
  expect(saved?.tabs[1]).toMatchObject({ provider: 'codex', kind: 'agent', customTitle: 'Fresh' });
  expect(saved?.active).toBe(1);
});

it('hands the task box and renames to the agent left on', () => {
  const s = { claude: { enabled: true }, codex: { enabled: true }, ui: { taskAgent: 'claude', renameModel: 'haiku' } } as Settings;
  setAgent(s, 'claude', false);
  expect([enabledAgents(s), s.ui.taskAgent, s.ui.renameModel]).toEqual([['codex'], 'codex', 'luna']);
  setAgent(s, 'claude', true);
  expect(enabledAgents(s)).toEqual(['claude', 'codex']);
  s.claude.enabled = s.codex.enabled = false;
  expect(enabledAgents(s)).toEqual(['claude', 'codex']);
  expect(enabledAgents(null)).toEqual(['claude', 'codex']);
});
