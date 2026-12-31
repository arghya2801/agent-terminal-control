/**
 * The Go methods (`bun run bindings` generates them from App). They reject with the Go
 * error's message, as Wails v2 did, so callers that show `String(e)` read the same.
 */
import * as Bound from '../bindings/atc/app';

const message = (e: unknown) => (e instanceof Error ? e.message : e);

/** One line in atc.log. A line that can't be written is lost, never an error of its own. */
export function log(line: string): void {
  void (async () => Bound.AppendLog(line))().catch(() => {});
}

/** Each method's last error, so one that repeats is logged once. */
const failing = new Map<string | symbol, string>();
const SLOW = 5000;

async function call(name: string | symbol, f: (...a: unknown[]) => Promise<unknown>, args: unknown[]): Promise<unknown> {
  const start = performance.now();
  try {
    const reply = await f(...args);
    failing.delete(name);
    return reply;
  } catch (e) {
    const text = String(message(e));
    if (name !== 'AppendLog' && failing.get(name) !== text) log(`${String(name)} failed: ${text}`);
    failing.set(name, text);
    throw message(e);
  } finally {
    const ms = Math.round(performance.now() - start);
    if (ms > SLOW) log(`${String(name)} took ${ms} ms`);
  }
}

export const App = new Proxy(Bound, {
  get(target, name) {
    const f = (target as Record<string | symbol, unknown>)[name];
    return typeof f === 'function'
      ? (...args: unknown[]) => call(name, f as (...a: unknown[]) => Promise<unknown>, args)
      : f;
  },
}) as typeof Bound;

/** Wails sends Go's nil as `{}`: for the methods whose empty reply means nothing, never a map. */
export function orNull<T>(reply: Promise<T>): Promise<T | null> {
  return reply.then((v) => (v && typeof v === 'object' && !Object.keys(v).length ? null : v));
}
