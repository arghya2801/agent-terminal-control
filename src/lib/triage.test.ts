import { describe, expect, it } from 'vitest';
import { groupByProject, idleTooLong, nextWaiting, stateWord, triageGroup, triageOrder } from './triage';

const tab = (key: string, mark: Parameters<typeof triageOrder>[0][0]['mark'], since: number) => ({ key, mark, since });

describe('triageOrder', () => {
  it('puts blocked agents first, the one that stopped most recently first', () => {
    const order = triageOrder([tab('w', 'working', 1), tab('i', 'idle', 5), tab('a2', 'attention', 9), tab('a1', 'attention', 3), tab('x', 'exited', 0)]);
    expect(order.map((t) => t.key)).toEqual(['a2', 'i', 'a1', 'w', 'x']);
  });

  it('puts an agent asking a question or for permission above the ones that finished', () => {
    const order = triageOrder([tab('a', 'attention', 9), tab('b', 'blocked', 1)]);
    expect(order.map((t) => t.key)).toEqual(['b', 'a']);
  });

  it('moves done agents below shells and skips them when jumping', () => {
    const tabs = [{ ...tab('d', 'idle', 0), done: true }, tab('s', 'open', 1), tab('x', 'exited', 0), tab('i', 'idle', 5)];
    expect(triageOrder(tabs).map((t) => t.key)).toEqual(['i', 's', 'd', 'x']);
    expect(nextWaiting(tabs, 'i')).toBeNull();
    expect(triageGroup('idle', true)).toBe('Done');
  });
});

describe('shelved threads', () => {
  it('come last, snoozed before archived, and wait on nobody', () => {
    const tabs = [{ ...tab('a', 'blocked', 0), shelf: 'archived' as const }, { ...tab('z', 'idle', 0), shelf: 'snoozed' as const }, tab('x', 'exited', 0)];
    expect(triageOrder(tabs).map((t) => t.key)).toEqual(['x', 'z', 'a']);
    const [late, soon] = [9, 5].map((snoozedUntil) => ({ ...tab(`u${snoozedUntil}`, 'idle', -snoozedUntil), shelf: 'snoozed' as const, snoozedUntil }));
    expect(triageOrder([late, soon]).map((t) => t.key)).toEqual(['u5', 'u9']);
    expect(nextWaiting(tabs, null)).toBeNull();
    expect(idleTooLong(tabs[1], 60 * 60_000, 60)).toBe(false);
    expect(triageGroup('blocked', false, 'snoozed')).toBe('Snoozed');
  });
});

describe('groupByProject', () => {
  it('keeps the triage order inside each project, and the shelves last', () => {
    const rows = triageOrder([tab('b2', 'working', 0), tab('a', 'idle', 9), tab('b1', 'blocked', 0), tab('s', 'open', 0), { ...tab('z', 'idle', 0), shelf: 'snoozed' as const }]).map((t) => ({ ...t, group: 'x' }));
    const out = groupByProject(rows, (t) => (t.key === 's' ? '' : t.key[0]));
    expect(out.map((t) => `${t.group}:${t.key}`)).toEqual(['b:b1', 'b:b2', 'a:a', 'No project:s', 'x:z']);
  });
});

describe('nextWaiting', () => {
  it('skips the tab on screen and agents that are still working', () => {
    const tabs = [tab('a', 'attention', 1), tab('w', 'working', 0), tab('i', 'idle', 2)];
    expect(nextWaiting(tabs, 'a')?.key).toBe('i');
    expect(nextWaiting([tab('new', 'idle', 9), tab('old', 'attention', 3)], null)?.key).toBe('old');
    expect(nextWaiting([tab('w', 'working', 0)], null)).toBeNull();
  });
});

describe('an agent waiting on its own agents', () => {
  it('sits between waiting on you and working, and waits on nobody', () => {
    const tabs = [tab('w', 'working', 0), tab('g', 'agents', 0), tab('i', 'idle', 5)];
    expect(triageOrder(tabs).map((t) => t.key)).toEqual(['i', 'g', 'w']);
    expect(nextWaiting(tabs, 'i')).toBeNull();
    expect(idleTooLong(tabs[1], 60 * 60_000, 60)).toBe(false);
    expect(triageGroup('agents')).toBe('Waiting on agents');
    expect([stateWord('agents', 1), stateWord('agents', 2)]).toEqual(['1 agent', '2 agents']);
  });
});

describe('idleTooLong', () => {
  it('counts only agents waiting on you, from the threshold on', () => {
    const at = 60 * 60_000;
    expect(idleTooLong(tab('i', 'idle', 0), at - 1, 60)).toBe(false);
    expect(idleTooLong(tab('i', 'idle', 0), at, 60)).toBe(true);
    expect(idleTooLong(tab('w', 'working', 0), at, 60)).toBe(false);
    expect(idleTooLong({ ...tab('d', 'idle', 0), done: true }, at, 60)).toBe(false);
  });
});

describe('triageGroup', () => {
  it('sets a question apart from the finished and stopped agents', () => {
    expect(['blocked', 'attention', 'interrupted', 'idle', 'working', 'open', 'exited'].map((m) => triageGroup(m as never)))
      .toEqual(['Asking', 'Waiting on you', 'Waiting on you', 'Waiting on you', 'Working', 'Shells', 'Exited']);
  });
});
