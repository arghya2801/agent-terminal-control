import { describeSession } from './ipc';
import { sessionKey } from './agents';
import type { SessionMeta } from '../types';

/** What each thread has been about, in a sentence or two from the rename model (#353), by
 *  session key. `text` is empty when the model failed. */
type About = Record<string, { text: string; at: number }>;

const KEY = 'atc.about';
const EVERY = 3 * 60 * 60_000;
/** A new thread's first description waits this long, so there is something to describe. */
const FIRST = 10 * 60_000;
const KEPT = 300;

const load = (): About => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '') ?? {};
  } catch {
    return {};
  }
};
export const about = $state<{ by: About }>({ by: load() });

/** Whether a session wrote something since it was last described, and that was long enough
 *  ago. One never described must have done something since `launch`, so old threads are not all
 *  described at once. `seen`: when it was first found open. */
export function due(mtimeMs: number, had: { at: number } | undefined, now: number, launch: number, seen: number): boolean {
  if (had) return mtimeMs > had.at && now - had.at >= EVERY;
  return mtimeMs > launch && now - seen >= FIRST;
}

const seen = new Map<string, number>();
let busy = false;
/** Describe the threads that are due, one at a time. */
export async function describeThreads(sessions: SessionMeta[], launch = performance.timeOrigin) {
  for (const s of sessions) if (!seen.has(sessionKey(s))) seen.set(sessionKey(s), Date.now());
  if (busy) return;
  busy = true;
  try {
    for (const s of sessions) {
      const key = sessionKey(s);
      const at = Date.now();
      if (!due(s.mtimeMs, about.by[key], at, launch, seen.get(key)!)) continue;
      // A failure keeps the old text, and also waits: it would only fail again.
      const text = await describeSession(s.file).catch((e) => (console.warn('describe:', e), about.by[key]?.text ?? ''));
      about.by = Object.fromEntries(Object.entries({ ...about.by, [key]: { text, at } }).sort((a, b) => b[1].at - a[1].at).slice(0, KEPT));
      try {
        localStorage.setItem(KEY, JSON.stringify(about.by));
      } catch {}
    }
  } finally {
    busy = false;
  }
}
