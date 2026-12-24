/** Snoozing a thread in the Open view (#407). */

/** The menu's choices, as the time each one ends. */
export function snoozeTimes(now: Date): { label: string; at: number }[] {
  const nine = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 9).getTime();
  const monday = (8 - now.getDay()) % 7 || 7;
  return [
    { label: '30 minutes', at: now.getTime() + 30 * 60_000 },
    { label: '1 hour', at: now.getTime() + 3_600_000 },
    { label: '3 hours', at: now.getTime() + 3 * 3_600_000 },
    { label: 'Tomorrow, 9:00', at: nine(1) },
    ...(monday > 1 ? [{ label: 'Monday, 9:00', at: nine(monday) }] : []),
  ];
}

/** When a snooze ends: the time today, with the day this week, the date after that. */
export function untilText(at: number, now: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === new Date(now).toDateString()) return time;
  const day = at - now < 6 * 86_400_000 ? { weekday: 'short' as const } : { day: 'numeric' as const, month: 'short' as const };
  return `${d.toLocaleDateString([], day)} ${time}`;
}
