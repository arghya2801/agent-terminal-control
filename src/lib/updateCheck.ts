import { appVersion, newerRelease, type Release } from './ipc';

/** The last time ATC asked GitHub for a newer release, by which version, and what it heard. */
interface Checked {
  at: number;
  by: string;
  found: Release | null;
}
const KEY = 'atc.updateCheck';

/** Whether to ask again. A copy that was updated since asks at once: the old answer named it. */
export const due = (last: Checked | null, version: string, hours: number, now: number) =>
  !last || last.by !== version || now < last.at || now - last.at >= hours * 3_600_000;

function read(): Checked | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    return null;
  }
}

/** The newer release, or null. Asks GitHub only when the last answer is `hours` old. */
export async function checkRelease(hours: number): Promise<Release | null> {
  const by = await appVersion();
  const last = read();
  if (!due(last, by, hours, Date.now())) return last!.found;
  const found = await newerRelease();
  localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), by, found } satisfies Checked));
  return found;
}
