import { expect, it } from 'vitest';
import { due } from './about.svelte';

const min = 60_000;
it('describes a thread again after 3 hours, if it did something since', () => {
  expect(due(200 * min, { at: 30 * min }, 209 * min, 0, 0)).toBe(false);
  expect(due(200 * min, { at: 30 * min }, 210 * min, 0, 0)).toBe(true);
  expect(due(200 * min, { at: 201 * min }, 900 * min, 0, 0)).toBe(false);
});
it('first describes a thread 10 minutes in, and none untouched since launch', () => {
  expect(due(5 * min, undefined, 10 * min, 0, min)).toBe(false);
  expect(due(5 * min, undefined, 11 * min, 0, min)).toBe(true);
  expect(due(5 * min, undefined, 60 * min, 6 * min, min)).toBe(false);
});
