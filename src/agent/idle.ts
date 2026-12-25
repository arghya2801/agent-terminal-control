import type { AgentState } from './apply';

/** How long after the plan limit resets to go on, in ms. */
export const RESET_SLACK = 30_000;
/** Minutes to wait after each refused try that names no new reset time. */
export const RETRIES = [2, 5, 15];
const DAY = 24 * 60 * 60_000;

type Idle = Pick<AgentState, 'working' | 'requests' | 'background' | 'exited'>;
const quiet = (s: Idle) => !s.working && !s.exited && !s.requests.length && !s.background.length;

/** Whether a tab due to go on after a plan limit still should: nothing waits on you, and the
 *  time did not pass long ago, with ATC closed. */
export const resumeNow = (s: Idle & Pick<AgentState, 'resumeAt'>, now: number) => !s.working && !s.exited && !s.requests.length && !!s.resumeAt && now - s.resumeAt < DAY;

/** Whether a chat has had nothing to do since `at` for `minutes`, so its CLI can stop. */
export const idleCli = (s: Idle & Pick<AgentState, 'ready' | 'dormant' | 'items'>, at: number, now: number, minutes: number) =>
  minutes > 0 && s.ready && !s.dormant && quiet(s) && s.items.some((i) => i.kind === 'turn') && now - at >= minutes * 60_000;
