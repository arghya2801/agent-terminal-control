import { describe, expect, it } from 'vitest';
import { snoozeTimes, untilText } from './snooze';

const at = (now: Date, label: string) => new Date(snoozeTimes(now).find((t) => t.label.startsWith(label))!.at);

describe('snoozeTimes', () => {
  it('ends tomorrow and on the next Monday at 9:00', () => {
    const friday = new Date(2026, 11, 25, 22, 15);
    expect(at(friday, '30').getTime() - friday.getTime()).toBe(30 * 60_000);
    expect(at(friday, 'Tomorrow')).toEqual(new Date(2026, 11, 26, 9));
    expect(at(friday, 'Monday')).toEqual(new Date(2026, 11, 28, 9));
  });
  it('means next week on a Monday, and leaves Monday out on a Sunday', () => {
    expect(at(new Date(2026, 11, 28, 8), 'Monday')).toEqual(new Date(2027, 0, 4, 9));
    expect(snoozeTimes(new Date(2026, 11, 27, 8)).some((t) => t.label.startsWith('Monday'))).toBe(false);
  });
});

describe('untilText', () => {
  it('adds the day only when it is not today', () => {
    const now = new Date(2026, 11, 25, 10).getTime();
    const today = untilText(new Date(2026, 11, 25, 11).getTime(), now);
    expect(untilText(new Date(2026, 11, 26, 11).getTime(), now)).toMatch(new RegExp(`.+ ${today}$`));
  });
});
