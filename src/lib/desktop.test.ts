// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

let receive: (ev: { name: string; data: unknown }) => void = () => {};
const off = vi.fn();
vi.mock('@wailsio/runtime', () => ({ Events: { On: (_: string, cb: typeof receive) => ((receive = cb), off) } }));
const IndexScan = vi.fn();
const PtyBusy = vi.fn();
const AppendLog = vi.fn(async (_: string) => {});
vi.mock('../bindings/atc/app', () => ({ AppendLog: (line: string) => AppendLog(line), IndexScan: (...a: unknown[]) => IndexScan(...a), PtyBusy: () => PtyBusy(), UsageContext: async () => ({}) }));

const { Channel, listen } = await import('./desktop');
const { indexRefresh, ptyBusy, usageContext } = await import('./ipc');

afterEach(() => { off.mockClear(); IndexScan.mockReset(); });
describe('Wails desktop transport', () => {
  it('passes command arguments to the bound method and returns its result', async () => {
    IndexScan.mockResolvedValue({ projects: [] });
    expect(await indexRefresh(true)).toEqual({ projects: [] });
    expect(IndexScan).toHaveBeenCalledWith(true);
  });
  it('rejects with the Go error message, as Wails v2 did', async () => {
    IndexScan.mockRejectedValue(new Error('no such folder'));
    await expect(indexRefresh()).rejects.toBe('no such folder');
  });
  it('logs a failing method once, by name and without its arguments, until it works again', async () => {
    AppendLog.mockClear();
    IndexScan.mockRejectedValue(new Error('disk gone'));
    for (let i = 0; i < 3; i++) await expect(indexRefresh(true)).rejects.toBe('disk gone');
    expect(AppendLog.mock.calls).toEqual([['IndexScan failed: disk gone']]);
    IndexScan.mockResolvedValueOnce({});
    await indexRefresh();
    await expect(indexRefresh()).rejects.toBe('disk gone');
    expect(AppendLog).toHaveBeenCalledTimes(2);
  });
  it('reads the {} Wails sends for nil as null, except where it is an empty map', async () => {
    PtyBusy.mockResolvedValueOnce({}).mockResolvedValueOnce('vim');
    expect(await ptyBusy('a')).toBeNull();
    expect(await ptyBusy('a')).toBe('vim');
    expect(await usageContext()).toEqual({});
  });
  it('delivers event payloads and unsubscribes', async () => {
    const callback = vi.fn(); const dispose = await listen('index://updated', callback);
    receive({ name: 'index://updated', data: { sessionCount: 13 } }); expect(callback).toHaveBeenCalledWith({ sessionCount: 13 });
    dispose(); expect(off).toHaveBeenCalledOnce();
  });
  it('preserves terminal event order and removes listeners at exit', () => {
    const channel = new Channel(); const callback = vi.fn(); channel.onmessage = callback; channel.attach();
    receive({ name: channel.name, data: { t: 'o', d: '世界' } }); receive({ name: channel.name, data: { t: 'x', code: 0 } }); channel.dispose();
    expect(callback.mock.calls.map(([x]) => x.t)).toEqual(['o', 'x']); expect(off).toHaveBeenCalledOnce();
  });
});
