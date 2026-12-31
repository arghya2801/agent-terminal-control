import { describe, expect, it } from 'vitest';
import { inOrder, joined } from './ordered';

const later = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms));

describe('joined', () => {
  it('keeps the order and loses nothing, also after a failed write', async () => {
    const got: string[] = [];
    let calls = 0;
    const write = joined(async (id, text) => {
      await later(calls++ ? 0 : 10);
      got.push(id + text);
      if (text === '1') throw new Error('gone');
    });
    const first = write('a', '1').catch(() => 'failed');
    const rest = [write('a', '2'), write('b', 'x'), write('a', '3')];
    expect(await first).toBe('failed');
    await Promise.all(rest);
    await write('a', '4');
    expect(got.filter((t) => t.startsWith('a'))).toEqual(['a1', 'a23', 'a4']);
    expect(got).toContain('bx');
  });
});

describe('inOrder', () => {
  it('waits for the save before, and goes on after one fails', async () => {
    const got: number[] = [];
    const save = inOrder(async (n: number) => {
      await later(n === 1 ? 10 : 0);
      got.push(n);
      if (n === 1) throw new Error('disk');
    });
    const first = save(1).catch(() => 'failed');
    await save(2);
    expect(await first).toBe('failed');
    expect(got).toEqual([1, 2]);
  });
});
