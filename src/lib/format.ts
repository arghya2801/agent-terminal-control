/** Small display helpers, kept pure so they can be unit tested. */
import type { AgentProvider } from '../types';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Compact "how long ago", for session rows. Deliberately coarse: the sidebar is for
 * recognising a session, not for timing it.
 */
export function relativeTime(ms: number, now: number = Date.now()): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const delta = now - ms;
  if (delta < 0) return 'now';
  if (delta < MINUTE) return 'now';
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)}m`;
  if (delta < DAY) return `${Math.floor(delta / HOUR)}h`;
  if (delta < 7 * DAY) return `${Math.floor(delta / DAY)}d`;
  if (delta < 365 * DAY) return `${Math.floor(delta / (7 * DAY))}w`;
  return `${Math.floor(delta / (365 * DAY))}y`;
}

/** "14:32", and the whole date for its tooltip. */
export const clockTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export const fullTime = (ms: number) => new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' });

/** "42s", "3m 05s", "1h 12m". */
export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** "812 B", "4.2 MB", "143 MB", "1.7 GB". */
export function formatBytes(n: number): string {
  let i = 0;
  while (n >= 999.5 && i < 4) {
    n /= 1024;
    i++;
  }
  return `${i && n < 9.95 ? n.toFixed(1) : Math.round(n)} ${['B', 'KB', 'MB', 'GB', 'TB'][i]}`;
}

/** Middle-elide a path so both the drive and the leaf stay readable in a tooltip. */
export function shortenPath(path: string, max = 44): string {
  if (path.length <= max) return path;
  const head = path.slice(0, Math.ceil((max - 1) / 2));
  const tail = path.slice(-Math.floor((max - 1) / 2));
  return `${head}…${tail}`;
}

/** Match counter for the find bar: "3/17", or a word when there is nothing to count. */
export function formatMatches(index: number, count: number, query: string): string {
  if (!query) return '';
  if (count <= 0) return 'no results';
  // The addon reports -1 while a search is still settling, or past its highlight limit.
  if (index < 0) return `${count}`;
  return `${index + 1}/${count}`;
}

/**
 * A title set by the program in a tab, or null when it says nothing useful. ConPTY sets
 * the title to the shell's executable path at startup, which is noise.
 */
export function usableTitle(title: string): string | null {
  const t = title.trim();
  if (!t || /\.exe$/i.test(t)) return null;
  return t;
}

export type Activity = 'working' | 'idle' | 'interrupted';

/** A live tab's state: what the agent is doing, or just "open" before it says. */
export type SessionMark = Activity | 'open' | 'attention' | 'blocked' | 'agents';
export type TabMark = SessionMark | 'exited';

/** One rule for every place a tab's state shows, so they never disagree (#148). */
export function markTitle(mark: TabMark, agent: string): string {
  return {
    working: `${agent} is working`,
    agents: `${agent} is waiting for its own agents`,
    idle: `${agent} is waiting for you`,
    interrupted: `${agent} was interrupted`,
    blocked: `${agent} is asking: a question or permission waits for your answer`,
    attention: 'Finished in the background: needs your attention',
    open: 'Open in a tab',
    exited: 'Exited',
  }[mark];
}

/** A 30-bar sparkline path in a 60x10 box, one bar per 10 s, scaled so a trickle stays short. */
export function sparkPath(h: number[]): string {
  const top = Math.max(4096, ...h);
  return h.map((v, i) => (v ? `M${i * 2 + 0.5} 10V${10 - Math.max(1, (v / top) * 10)}` : '')).join('');
}

/** "3 files, +40 −12, 2 untracked": what an agent has changed in its working tree. */
export function changesText(c: { files: number; insertions: number; deletions: number; untracked: number }): string {
  return [
    c.files && `${c.files} file${c.files === 1 ? '' : 's'} changed, +${c.insertions} −${c.deletions}`,
    c.untracked && `${c.untracked} untracked`,
  ].filter(Boolean).join(', ') || 'No changes';
}

/** `agents`: how many of its own agents a working one only waits for (#423). */
export function tabMark(t: { exited: boolean; attention: boolean; asking?: boolean; activity: Activity | null; agents?: number }): TabMark {
  return t.exited ? 'exited' : t.asking ? 'blocked' : t.attention ? 'attention' : t.activity === 'working' && t.agents ? 'agents' : (t.activity ?? 'open');
}

const isRule = (line: string) => /^\s*─+\s*$|^\s*─{3,}/.test(line);

/** The background agents Claude's TUI says it waits for once its own turn is over: its last line
 *  above the input box, since older ones stay on screen. */
export function waitingAgents(screen: string): number {
  const lines = screen.split('\n');
  const box = lines.flatMap((l, i) => (isRule(l) ? [i] : [])).at(-2) ?? lines.length;
  const last = lines.slice(0, box).findLast((l) => /^\S/.test(l)) ?? '';
  return Number(/waiting for (\d+) background agents? to finish/i.exec(last)?.[1] ?? 0);
}

/** Whether Codex's TUI lists an agent as started and not yet as done. */
export function codexAgentsRun(screen: string): boolean {
  const last = new Map([...screen.matchAll(/^• (Started|Completed|Interrupted) `([^`]+)`/gm)].map((m) => [m[2], m[1]]));
  return [...last.values()].includes('Started');
}

/**
 * Whether an agent's TUI shows a permission prompt or a question, from the bottom of its
 * screen. Adapted from Herdr's detection rules (herdrdev/herdr, distribution/agent-detection).
 */
export function blockedScreen(screen: string, agent: AgentProvider, title = ''): boolean {
  const lines = screen.toLowerCase().split('\n');
  // A prompt takes the place of OpenCode's input box, so its keys are on the last lines.
  if (agent === 'opencode') return lines.filter((l) => l.trim()).slice(-3).some((l) => /^\s*┃.*(enter (confirm|submit|toggle)|esc (dismiss|cancel))/.test(l));
  if (agent === 'codex') {
    // Text after Codex's last `›` prompt line, so an answered prompt above it does not count.
    const prompt = lines.findLastIndex((l) => l.startsWith('›'));
    const tail = lines.slice(prompt + 1).join('\n');
    return title.includes('Action Required') || ['press enter to confirm or esc to cancel', 'enter to submit answer', 'enter to submit all', 'allow command?'].some((s) => tail.includes(s));
  }
  const all = lines.join('\n');
  const rules = lines.flatMap((l, i) => (isRule(l) ? [i] : []));
  const tail = lines.slice((rules.at(-1) ?? -1) + 1).join('\n');
  if (tail.includes('esc to cancel') && (tail.includes('enter to confirm') || (tail.includes('enter to select') && tail.includes('to navigate')))) return true;
  if (all.includes('esc to cancel') && (/mcp server .+ requests your input/.test(all) || all.includes('run a dynamic workflow?'))) return true;
  // Claude's input box sits between the last two rules; a `❯` in it is the idle prompt.
  const box = rules.length > 1 ? lines.slice(rules.at(-2)! + 1, rules.at(-1)).join('\n') : '';
  if (/^\s*❯/m.test(box) && !/esc to cancel|enter to select|to navigate/.test(box)) return false;
  return tail.includes('do you want to proceed?') && tail.includes('esc to cancel');
}

/**
 * What Claude Code's terminal title says about the session. It prefixes the title with
 * `✳` when idle and alternates `◐`/`◑` while working; older builds spun braille dots.
 * Returns the state and the bare session name, or null for a title Claude did not set.
 */
export function claudeTitle(title: string): { activity: Activity; name: string } | null {
  const m = /^\s*([\u2733\u25D0\u25D1\u2800-\u28FF])\s+(.*)$/u.exec(title);
  if (!m) return null;
  return { activity: m[1] === '\u2733' ? 'idle' : 'working', name: m[2].trim() };
}
