import { describe, expect, it } from 'vitest';
import { parseSavedTabs, type SavedTabs } from './restore';

const saved: SavedTabs = {
  tabs: [
    { kind: 'shell', cwd: null, projectKey: null, project: false, customTitle: null },
    { kind: 'session', provider: 'claude', sessionId: 'abc', cwd: 'D:\p', projectKey: 'd:\p', customTitle: 'mine', account: 'a1' },
    { kind: 'shell', cwd: 'D:\p', projectKey: 'd:\p', project: true, customTitle: null },
  ],
  active: 1,
};

describe('parseSavedTabs', () => {
  it('round-trips what was saved', () => {
    expect(parseSavedTabs(JSON.stringify(saved))).toEqual(saved);
  });

  it('keeps a chat a chat, and only a literal true makes one', () => {
    const tabs = [
      { kind: 'agent', provider: 'codex', cwd: 'D:\s', chat: true },
      { kind: 'agent', provider: 'codex', cwd: 'D:\s', chat: 'yes' },
    ];
    expect(parseSavedTabs(JSON.stringify({ tabs, active: 0 }))?.tabs.map((t) => 'chat' in t && t.chat)).toEqual([true, false]);
  });

  it('keeps an agent tab in the terminal it was left in', () => {
    const tabs = [
      { kind: 'session', provider: 'claude', sessionId: 's1', cwd: 'D:\\p', terminal: true },
      { kind: 'session', provider: 'claude', sessionId: 's2', cwd: 'D:\\p' },
    ];
    expect(parseSavedTabs(JSON.stringify({ tabs, active: 0 }))?.tabs.map((t) => 'terminal' in t && t.terminal)).toEqual([true, false]);
  });

  it('keeps when an agent stopped, and drops a bad time', () => {
    const tab = { kind: 'session', provider: 'claude', sessionId: 's', cwd: 'D:/p' };
    const tabs = [{ ...tab, since: 1000 }, { ...tab, since: 'x' }, { ...tab, since: -1 }];
    expect(parseSavedTabs(JSON.stringify({ tabs, active: 0 }))?.tabs.map((t) => 'since' in t && t.since)).toEqual([1000, false, false]);
  });

  it('keeps a pending resume, and drops a bad time', () => {
    const tab = { kind: 'session', provider: 'claude', sessionId: 's', cwd: 'D:/p' };
    const tabs = [{ ...tab, resumeAt: 5000 }, { ...tab, resumeAt: 'x' }, tab];
    expect(parseSavedTabs(JSON.stringify({ tabs, active: 0 }))?.tabs.map((t) => 'resumeAt' in t && t.resumeAt)).toEqual([5000, false, false]);
  });

  it('treats missing, empty or corrupt storage as nothing to restore', () => {
    expect(parseSavedTabs(null)).toBeNull();
    expect(parseSavedTabs('')).toBeNull();
    expect(parseSavedTabs('{not json')).toBeNull();
    expect(parseSavedTabs('{"tabs":"nope"}')).toBeNull();
    expect(parseSavedTabs('{"tabs":[]}')).toBeNull();
  });

  it('drops malformed tabs and keeps the focused one pointing at the right tab', () => {
    const text = JSON.stringify({
      tabs: [
        { kind: 'session', sessionId: '', cwd: 'D:\p' }, // no id: cannot resume
        { kind: 'mystery' },
        { kind: 'shell', cwd: 'D:\q' },
      ],
      active: 2,
    });
    const r = parseSavedTabs(text);
    expect(r?.tabs).toEqual([
      { kind: 'shell', cwd: 'D:\q', projectKey: null, project: false, customTitle: null },
    ]);
    expect(r?.active).toBe(0);
  });

  it('falls back to the first tab when the focused one was dropped', () => {
    const text = JSON.stringify({ tabs: [{ kind: 'shell' }, null], active: 1 });
    expect(parseSavedTabs(text)?.active).toBe(0);
  });
});
