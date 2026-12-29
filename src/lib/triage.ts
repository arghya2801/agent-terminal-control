import type { TabMark } from './format';

/** Most urgent first: the agents that are blocked on you, then the ones that will be. */
const URGENCY: Record<TabMark, number> = { blocked: 0, attention: 0, interrupted: 1, idle: 2, agents: 2.5, working: 3, open: 4, exited: 5 };

export interface Triaged {
  key: string;
  mark: TabMark;
  /** When the tab entered `mark`. */
  since: number;
  /** Marked done by the user: waiting, but not on you. Cleared when the agent works again. */
  done?: boolean;
  /** Put aside by the user: listed last, and waiting on nobody (#407). */
  shelf?: 'snoozed' | 'archived';
  /** Snoozed threads are listed by this, soonest first. */
  snoozedUntil?: number;
}

/** Done agents sort after shells, before exited tabs. An agent asking a question or for
 *  permission comes first; the rest waiting on you rank the same. */
const rank = (t: Triaged) => (t.shelf ? (t.shelf === 'snoozed' ? 6 : 7) : !isWaiting(t.mark) ? URGENCY[t.mark] : t.done ? 4.5 : t.mark === 'blocked' ? -1 : 0);

/** Urgency, then the agent that started waiting on you most recently, then whoever has
 *  been in any other state longest. Stable for equal entries. */
export function triageOrder<T extends Triaged>(tabs: T[]): T[] {
  return [...tabs].sort((a, b) => rank(a) - rank(b) || (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0) || (rank(a) <= 0 ? b.since - a.since : a.since - b.since));
}

/** Triage-ordered rows, sectioned by project instead: the project with the most urgent row
 *  first. Snoozed and archived rows keep their own sections at the end. */
export function groupByProject<T extends Triaged & { group: string }>(rows: T[], name: (row: T) => string): T[] {
  const sections = new Map<string, T[]>();
  const open = rows.filter((r) => !r.shelf).map((r) => ({ ...r, group: name(r) || 'No project' }));
  for (const r of open) sections.set(r.group, [...(sections.get(r.group) ?? []), r]);
  return [...[...sections.values()].flat(), ...rows.filter((r) => r.shelf)];
}

/** The agent that has waited longest for you, other than the one on screen. */
export function nextWaiting<T extends Triaged>(tabs: T[], activeKey: string | null): T | null {
  const waiting = tabs.filter((t) => t.key !== activeKey && isWaiting(t.mark) && !t.done && !t.shelf);
  return waiting.reduce<T | null>((a, t) => (!a || t.since < a.since ? t : a), null);
}

/** Blocked until you answer: finished, stopped or idle. */
export function isWaiting(mark: TabMark): boolean {
  return URGENCY[mark] <= URGENCY.idle;
}

/** Whether an agent has waited on you for `minutes` or more, and is not marked done (#347). */
export function idleTooLong(t: Triaged, now: number, minutes: number): boolean {
  return minutes > 0 && isWaiting(t.mark) && !t.done && !t.shelf && now - t.since >= minutes * 60_000;
}

/** The Open view's section for a mark. Rows in triage order keep each section together. */
export function triageGroup(mark: TabMark, done = false, shelf?: Triaged['shelf']): string {
  if (shelf) return shelf === 'snoozed' ? 'Snoozed' : 'Archived';
  return isWaiting(mark) ? (done ? 'Done' : mark === 'blocked' ? 'Asking' : 'Waiting on you') : { agents: 'Waiting on agents', working: 'Working', open: 'Shells', exited: 'Exited' }[mark as 'agents' | 'working' | 'open' | 'exited'];
}

/** What the row says about how long it has been in its state. */
export function stateWord(mark: TabMark, agents = 0): string {
  return { blocked: 'asking', attention: 'waiting', interrupted: 'stopped', idle: 'idle', agents: `${agents} agent${agents === 1 ? '' : 's'}`, working: 'working', open: '', exited: 'exited' }[mark];
}

