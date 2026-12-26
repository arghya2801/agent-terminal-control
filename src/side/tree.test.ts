import { expect, it } from 'vitest';
import { tree } from './tree';
import type { SubAgent } from '../../sidecar/protocol';

it('puts nested agents under the one that started them', () => {
  const a = (id: string, parent: string | null) => ({ id, parent }) as SubAgent;
  expect(tree([a('1', null), a('2', null), a('1a', '1'), a('1b', '1a'), a('x', 'gone')]).map((r) => `${r.depth}${r.agent.id}`)).toEqual(['01', '11a', '21b', '02', '0x']);
});
