import { describe, expect, it } from 'vitest';
import { apply, emptyState } from './apply';
import { idleCli, resumeNow } from './idle';

const MIN = 60_000;
const request = { id: 'r', kind: 'permission' as const, tool: 'Bash', input: '' };
const task = { id: 'b', kind: 'local_bash', description: '', since: 0 };
const idle = () => ({ ...emptyState(), ready: true, items: [{ id: 't', kind: 'turn' as const }] });

describe('idleCli', () => {
  it('stops a chat only once it has had nothing to do for long enough', () => {
    expect(idleCli(idle(), 0, 10 * MIN - 1, 10)).toBe(false);
    expect(idleCli(idle(), 0, 10 * MIN, 10)).toBe(true);
    expect(idleCli(idle(), 0, 99 * MIN, 0)).toBe(false);
  });
  it('leaves a chat that works, asks, has background work, is stopped already or never ran a turn', () => {
    for (const s of [{ working: true }, { requests: [request] }, { background: [task] }, { dormant: true }, { exited: true }, { items: [] }]) {
      expect(idleCli({ ...idle(), ...s }, 0, 99 * MIN, 10)).toBe(false);
    }
  });
});

it('counts a chat as running again once its CLI starts', () => {
  const s = { ...idle(), dormant: true };
  apply(s, { t: 'process', pid: 1 });
  expect(idleCli(s, 0, 99 * MIN, 10)).toBe(true);
});

describe('resuming after a plan limit', () => {
  it('takes a reset time ahead, and none already past', () => {
    const s = emptyState();
    apply(s, { t: 'limited', resetsAt: 5000 }, 1000);
    expect(s.limit).toEqual({ at: 5000 });
    apply(s, { t: 'limited', resetsAt: 500 }, 1000);
    expect(s.limit).toEqual({ at: null });
  });
  it('is dropped once a turn starts', () => {
    const s = { ...emptyState(), limit: { at: 5000 }, resumeAt: 5000 };
    apply(s, { t: 'working', on: true });
    expect([s.limit, s.resumeAt]).toEqual([null, null]);
  });
  it('does not answer a question, interrupt a turn, or go on a day late', () => {
    const s = { ...idle(), resumeAt: 1000 };
    expect(resumeNow(s, 2000)).toBe(true);
    expect(resumeNow({ ...s, requests: [request] }, 2000)).toBe(false);
    expect(resumeNow({ ...s, working: true }, 2000)).toBe(false);
    expect(resumeNow(s, 25 * 60 * MIN)).toBe(false);
  });
});
