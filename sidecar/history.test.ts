import { describe, expect, it } from 'vitest';
import { timedHistory } from './claude.ts';
import type { AgentEvent, ChatItem } from './protocol.ts';

type Rec = { type: string; message?: { stop_reason?: string }; timestamp?: string; item?: Partial<ChatItem> };
const rec = (s: number, type: string, item?: Partial<ChatItem>, stop_reason?: string): Rec => ({ type, message: { stop_reason }, timestamp: new Date(s * 1000).toISOString(), item });
const read = (m: Rec, out: (ev: AgentEvent) => void) => m.item && out({ t: 'item', item: { id: 'x', ...m.item } as ChatItem });
const user = (s: number) => rec(s, 'user', { kind: 'user' });
const reply = (s: number, stop?: string) => rec(s, 'assistant', { kind: 'assistant' }, stop);
const times = (evs: AgentEvent[]) => evs.flatMap((e) => (e.t === 'item' && e.item.kind !== 'assistant' ? [[e.item.kind, e.item.at! / 1000, e.item.durationMs]] : []));

describe('timedHistory', () => {
  it('times each message and ends each turn with how long it took', () => {
    expect(times(timedHistory([user(100), reply(103), reply(110, 'end_turn'), user(500), reply(504, 'end_turn')], read))).toEqual([
      ['user', 100, undefined],
      ['turn', 110, 10_000],
      ['user', 500, undefined],
      ['turn', 504, 4000],
    ]);
  });

  it('leaves out the wait between a reply and a background task reporting back', () => {
    expect(times(timedHistory([user(100), reply(110, 'end_turn'), rec(900, 'user'), reply(905, 'end_turn')], read))).toEqual([
      ['user', 100, undefined],
      ['turn', 905, 15_000],
    ]);
  });

  it('ends no turn for a message without a reply or a transcript without times', () => {
    expect(times(timedHistory([user(100), user(200)], read)).map((t) => t[0])).toEqual(['user', 'user']);
    expect(timedHistory([{ ...user(1), timestamp: undefined }, { ...reply(2), timestamp: undefined }], read)).toHaveLength(2);
  });
});
