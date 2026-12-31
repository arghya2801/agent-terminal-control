import { fullTime } from '../lib/format';
import type { Trigger } from '../../sidecar/protocol';

/** The form's fields for when an automation runs; `type` says which of them count. */
export interface When {
  type: 'every' | 'at' | 'cron';
  count: number;
  unit: string;
  at: string;
  cron: string;
}

/** A time as a datetime-local input takes it, which is also how OpenCode reads local time. */
export function atText(ms: number): string {
  const d = new Date(ms);
  return new Date(ms - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export const triggerOf = (w: When): Trigger => (w.type === 'every' ? { type: 'every', every: `${w.count} ${w.unit}` } : w.type === 'at' ? { type: 'at', at: w.at } : { type: 'cron', cron: w.cron.trim() });

export function triggerText(t: Trigger): string {
  if (t.type === 'at') return `Once, ${fullTime(Date.parse(t.at))}`;
  if (t.type === 'cron') return `Cron ${t.cron}`;
  if (t.type === 'event') return `On ${t.event} from ${t.server}`;
  const [count, unit = ''] = t.every.split(/\s+/);
  const one = unit.replace(/s$/, '');
  return Number(count) === 1 ? `Every ${one}` : `Every ${count} ${one}s`;
}
