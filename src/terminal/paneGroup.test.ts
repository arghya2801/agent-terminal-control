import { describe, expect, it, vi } from 'vitest';
import {
  afterClose,
  debounce,
  dimsChanged,
  isUsableDims,
  nearestFirst,
  paneStyle,
  panesNeedingResize,
} from './paneGroup';

describe('panesNeedingResize', () => {
  const target = { cols: 150, rows: 40 };

  it('resizes a brand new pane even when every other pane already matches', () => {
    // The regression. A tab opened after the first starts at xterm's 80x24 default
    // while its PTY was spawned at the pane's real size. Deduping on shared geometry
    // skipped it, so a resumed session rendered at 80 columns and wrapped into garbage
    // until the window was nudged.
    const panes = [
      { key: 'existing', dims: { ...target } },
      { key: 'fresh', dims: null },
    ];
    expect(panesNeedingResize(panes, target).map((p) => p.key)).toEqual(['fresh']);
  });

  it('does nothing when every pane already matches', () => {
    const panes = [
      { key: 'a', dims: { ...target } },
      { key: 'b', dims: { ...target } },
    ];
    // Every ConPTY resize repaints the child, so a no-op pass must stay a no-op.
    expect(panesNeedingResize(panes, target)).toEqual([]);
  });

  it('resizes every stale pane on a real geometry change', () => {
    const panes = [
      { key: 'a', dims: { cols: 80, rows: 24 } },
      { key: 'b', dims: { cols: 80, rows: 24 } },
    ];
    expect(panesNeedingResize(panes, target)).toHaveLength(2);
  });

  it('resizes a pane that differs in only one axis', () => {
    const panes = [{ key: 'a', dims: { cols: 150, rows: 39 } }];
    expect(panesNeedingResize(panes, target)).toHaveLength(1);
  });

  it('handles an empty pane list', () => {
    expect(panesNeedingResize([], target)).toEqual([]);
  });
});

describe('dimsChanged', () => {
  it('treats the first measurement as a change', () => {
    expect(dimsChanged(null, { cols: 80, rows: 24 })).toBe(true);
  });

  it('suppresses identical measurements', () => {
    // Every ConPTY resize repaints the child, so a no-op resize is not free.
    expect(dimsChanged({ cols: 80, rows: 24 }, { cols: 80, rows: 24 })).toBe(false);
  });

  it('detects a change in either axis', () => {
    expect(dimsChanged({ cols: 80, rows: 24 }, { cols: 81, rows: 24 })).toBe(true);
    expect(dimsChanged({ cols: 80, rows: 24 }, { cols: 80, rows: 25 })).toBe(true);
  });
});

describe('isUsableDims', () => {
  it('accepts a real measurement', () => {
    expect(isUsableDims({ cols: 80, rows: 24 })).toBe(true);
  });

  it('rejects the zeroes a hidden container produces', () => {
    // This is the display:none trap: forwarding these would resize ConPTY to nothing.
    expect(isUsableDims({ cols: 0, rows: 24 })).toBe(false);
    expect(isUsableDims({ cols: 80, rows: 0 })).toBe(false);
  });

  it('rejects NaN from an unlaid-out container', () => {
    expect(isUsableDims({ cols: NaN, rows: 24 })).toBe(false);
  });

  it('rejects null and undefined', () => {
    expect(isUsableDims(null)).toBe(false);
    expect(isUsableDims(undefined)).toBe(false);
  });
});

describe('debounce', () => {
  it('collapses a burst into one trailing call', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = debounce(fn, 50);

    // Modelling a window drag: ~60 events in quick succession.
    for (let i = 0; i < 60; i++) {
      d(i);
      vi.advanceTimersByTime(5);
    }
    expect(fn).not.toHaveBeenCalled();

    vi.advanceTimersByTime(50);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenLastCalledWith(59); // the final measurement wins
    vi.useRealTimers();
  });

  it('can be cancelled before firing', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = debounce(fn, 50);
    d();
    d.cancel();
    vi.advanceTimersByTime(200);
    expect(fn).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe('paneStyle', () => {
  it('hides inactive panes without removing their layout box', () => {
    // The load-bearing assertion: `display: none` would make FitAddon measure zero.
    const inactive = paneStyle(null);
    expect(inactive.visibility).toBe('hidden');
    expect(inactive.display).toBeUndefined();
  });

  it('shows and raises the active pane', () => {
    const active = paneStyle(0);
    expect(active.visibility).toBe('visible');
    expect(Number(active.zIndex)).toBeGreaterThan(Number(paneStyle(null).zIndex));
  });
});

describe('paneStyle split', () => {
  it('divides at the ratio and dims the unfocused half', () => {
    expect(paneStyle(0, true, true, 0.3).inset).toBe('0 70% 0 0');
    expect(paneStyle(1, true, false, 0.3).inset).toBe('0 0 0 30%');
    expect(paneStyle(1, true, false).opacity).toBe('0.6');
    expect(paneStyle(0, true, true).opacity).toBe('');
  });
});

describe('nearestFirst', () => {
  it('puts the right neighbour first, then the left', () => {
    expect(nearestFirst(['a', 'b', 'c', 'd'], 'b')).toEqual(['c', 'd', 'a']);
  });
  it('falls back to the left neighbour when closing the last tab', () => {
    expect(nearestFirst(['a', 'b', 'c'], 'c')).toEqual(['b', 'a']);
  });
});

describe('afterClose', () => {
  it('closing the active unsplit tab activates its right neighbour', () => {
    const r = afterClose(['b', null] as [string | null, string | null], 0, 'b', ['a', 'b', 'c'], 'b');
    expect(r.panes).toEqual(['c', null]);
    expect(r.wasActive).toBe(true);
    expect(r.wasShown).toBe(true);
    expect(r.next).toBe('c');
  });

  it('closing the last tab leaves nothing to activate', () => {
    const r = afterClose(['a', null] as [string | null, string | null], 0, 'a', ['a'], 'a');
    expect(r.panes).toEqual([null, null]);
    expect(r.next).toBe(null);
  });

  it('closing one half of a split refills it from an off-screen tab', () => {
    const r = afterClose(['a', 'b'] as [string | null, string | null], 1, 'b', ['a', 'b', 'c'], 'b');
    expect(r.panes).toEqual(['a', 'c']);
    expect(r.focused).toBe(1);
    expect(r.next).toBe('c');
  });

  it('collapses a split to the surviving pane when no spare tab exists', () => {
    const r = afterClose(['a', 'b'] as [string | null, string | null], 0, 'a', ['a', 'b'], 'a');
    expect(r.panes).toEqual(['b', null]);
    expect(r.focused).toBe(0);
    expect(r.next).toBe('b');
  });

  it('reports a shown-but-inactive tab so the caller only relayouts', () => {
    const r = afterClose(['a', 'b'] as [string | null, string | null], 0, 'b', ['a', 'b', 'c'], 'a');
    expect(r.wasActive).toBe(false);
    expect(r.wasShown).toBe(true);
  });

  it('closing a hidden background tab touches neither pane', () => {
    const r = afterClose(['a', null] as [string | null, string | null], 0, 'c', ['a', 'b', 'c'], 'a');
    expect(r.panes).toEqual(['a', null]);
    expect(r.wasShown).toBe(false);
    expect(r.wasActive).toBe(false);
  });
});
