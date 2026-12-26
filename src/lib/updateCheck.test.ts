import { expect, it } from 'vitest';
import { due } from './updateCheck';

it('asks again after the interval, after an update, and when the clock went back', () => {
  const h = 3_600_000;
  const last = { at: 100 * h, by: '0.8.4', found: null };
  expect(due(null, '0.8.4', 24, 0)).toBe(true);
  expect(due(last, '0.8.4', 24, 123 * h)).toBe(false);
  expect(due(last, '0.8.4', 24, 124 * h)).toBe(true);
  expect(due(last, '0.8.5', 24, 101 * h)).toBe(true);
  expect(due(last, '0.8.4', 24, 99 * h)).toBe(true);
});
