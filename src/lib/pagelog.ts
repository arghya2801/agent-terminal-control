import { log } from './bound';

const said = (v: unknown) => (v instanceof Error ? (v.stack ?? v.message) : typeof v === 'string' ? v : String((v as { message?: unknown } | null)?.message ?? v));

/** Sends the page's errors, warnings and freezes to atc.log, which outlives the window. */
export function watchPage() {
  window.addEventListener('error', (e) => log(`error: ${said(e.error ?? e.message)}`));
  window.addEventListener('unhandledrejection', (e) => log(`unhandled rejection: ${said(e.reason)}`));
  for (const level of ['warn', 'error'] as const) {
    const print = console[level];
    console[level] = (...parts: unknown[]) => {
      print.apply(console, parts);
      log(`${level}: ${parts.map(said).join(' ')}`);
    };
  }
  new PerformanceObserver((list) => {
    for (const t of list.getEntries()) if (t.duration > 1000) log(`froze for ${Math.round(t.duration)} ms`);
  }).observe({ type: 'longtask' });
  setInterval(() => {
    const used = (performance as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
    if (used) log(`health: heap ${Math.round(used / 1048576)} MB, ${document.getElementsByTagName('*').length} elements`);
  }, 5 * 60_000);
  log(`loaded, ${navigator.userAgent}`);
}
