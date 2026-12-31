import { describe, expect, it } from 'vitest';
import { blockedScreen, claudeTitle, codexAgentsRun, formatBytes, formatMatches, relativeTime, shortenPath, tabMark, usableTitle, waitingAgents } from './format';

const NOW = 1_700_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('relativeTime', () => {
  it('collapses anything under a minute to "now"', () => {
    expect(relativeTime(NOW - 1000, NOW)).toBe('now');
    expect(relativeTime(NOW, NOW)).toBe('now');
  });

  it('steps through minutes, hours, days, weeks, years', () => {
    expect(relativeTime(NOW - 5 * MIN, NOW)).toBe('5m');
    expect(relativeTime(NOW - 3 * HOUR, NOW)).toBe('3h');
    expect(relativeTime(NOW - 2 * DAY, NOW)).toBe('2d');
    expect(relativeTime(NOW - 20 * DAY, NOW)).toBe('2w');
    expect(relativeTime(NOW - 400 * DAY, NOW)).toBe('1y');
  });

  it('does not render a negative age when clocks disagree', () => {
    // File mtimes can sit slightly in the future across filesystems.
    expect(relativeTime(NOW + 5000, NOW)).toBe('now');
  });

  it('renders nothing for a missing timestamp', () => {
    expect(relativeTime(0, NOW)).toBe('');
    expect(relativeTime(NaN, NOW)).toBe('');
  });
});

describe('shortenPath', () => {
  it('leaves short paths alone', () => {
    const p = String.raw`D:\Coding\p`;
    expect(shortenPath(p)).toBe(p);
  });

  it('keeps the drive and the leaf visible', () => {
    const long = String.raw`D:\Coding\some\very\deeply\nested\project\directory`;
    const out = shortenPath(long, 30);
    expect(out.length).toBeLessThanOrEqual(30);
    expect(out.startsWith('D:')).toBe(true);
    expect(out.endsWith('directory')).toBe(true);
    expect(out).toContain('…');
  });
});

describe('formatMatches', () => {
  it('shows position and total', () => {
    expect(formatMatches(2, 17, 'error')).toBe('3/17');
  });

  it('says so when nothing matched', () => {
    expect(formatMatches(-1, 0, 'zzz')).toBe('no results');
  });

  it('shows nothing at all for an empty query', () => {
    // An empty find bar should look idle, not like a failed search.
    expect(formatMatches(-1, 0, '')).toBe('');
  });

  it('falls back to the bare count while the index is unsettled', () => {
    // The addon reports -1 past its highlight limit.
    expect(formatMatches(-1, 1200, 'e')).toBe('1200');
  });
});

describe('usableTitle', () => {
  it('drops empty titles and executable paths', () => {
    expect(usableTitle('  ')).toBeNull();
    expect(usableTitle(String.raw`C:\Program Files\PowerShell\7\pwsh.exe`)).toBeNull();
    expect(usableTitle(String.raw`C:\WINDOWS\system32\cmd.EXE`)).toBeNull();
  });
  it('keeps real titles', () => {
    expect(usableTitle('✳ Fix copy in Claude Code')).toBe('✳ Fix copy in Claude Code');
  });
});

describe('claudeTitle', () => {
  it('reads an idle session and its name', () => {
    expect(claudeTitle('✳ atc-issue-backlog')).toEqual({ activity: 'idle', name: 'atc-issue-backlog' });
  });

  it('reads both working frames', () => {
    expect(claudeTitle('◐ fix the build')?.activity).toBe('working');
    expect(claudeTitle('◑ fix the build')).toEqual({ activity: 'working', name: 'fix the build' });
  });

  it('treats an older braille spinner as working', () => {
    expect(claudeTitle('⠐ Claude Code')?.activity).toBe('working');
  });

  it('ignores titles Claude did not set', () => {
    expect(claudeTitle(String.raw`C:\Program Files\PowerShell\7\pwsh.exe`)).toBeNull();
    expect(claudeTitle('vim notes.txt')).toBeNull();
    expect(claudeTitle('✳')).toBeNull();
  });
});

describe('tabMark', () => {
  const t = (o: Partial<Parameters<typeof tabMark>[0]>) => tabMark({ exited: false, attention: false, activity: null, ...o });
  it('ranks exited, then attention, then the activity', () => {
    expect(t({ exited: true, attention: true, activity: 'working' })).toBe('exited');
    expect(t({ asking: true, attention: true, activity: 'idle' })).toBe('blocked');
    expect(t({ attention: true, activity: 'working' })).toBe('attention');
    expect(t({ activity: 'interrupted' })).toBe('interrupted');
    expect(t({})).toBe('open');
    expect(t({ activity: 'working', agents: 2 })).toBe('agents');
    expect(t({ asking: true, activity: 'working', agents: 2 })).toBe('blocked');
  });
});

describe('waitingAgents', () => {
  const rule = '─'.repeat(40);
  const screen = (...lines: string[]) => [...lines, '', rule, '❯ ', rule, '  ⏵⏵ auto mode on · ← 3 agents'].join('\n');
  it('reads the count Claude shows, and not one from before it went on', () => {
    expect(waitingAgents(screen('● launched', '✻ Waiting for 2 background agents to finish'))).toBe(2);
    expect(waitingAgents(screen('✻ Waiting for 2 background agents to finish', '● Agent "a" finished · 11s', '✻ Waiting for 1 background agent to finish', '  ⎿  Tip: x'))).toBe(1);
    expect(waitingAgents(screen('✻ Waiting for 1 background agent to finish', '● Agent "b" finished · 21s', '✳ Pondering… (3s)'))).toBe(0);
  });
});

describe('codexAgentsRun', () => {
  it('is true until every started agent is done', () => {
    const started = '• Started `/root/a`\n• Started `/root/b`\n• launched\n• Completed `/root/a`';
    expect(codexAgentsRun(started)).toBe(true);
    expect(codexAgentsRun(`${started}\n• Completed \`/root/b\``)).toBe(false);
    expect(codexAgentsRun('• launched')).toBe(false);
  });
});

describe('blockedScreen', () => {
  const rule = '─'.repeat(40);
  const idle = ['● Done. Tests pass.', '', rule, '❯ ', rule, '  ? for shortcuts'].join('\n');
  const bash = ['● Running the tests.', '', rule, ' Bash command', '', '   npm test', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No, and tell Claude what to do differently (esc)', '', ' Esc to cancel · Tab to amend · ctrl+e to explain'].join('\n');
  const question = [rule, ' ☐ Scope', '', ' Which files?', ' ❯ 1. All', '   2. Only src', '', ' Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');

  it('sees Claude asking for permission or an answer', () => {
    expect(blockedScreen(bash, 'claude')).toBe(true);
    expect(blockedScreen(question, 'claude')).toBe(true);
  });

  it('reads an empty prompt box as idle, even with an old prompt above it', () => {
    expect(blockedScreen(idle, 'claude')).toBe(false);
    expect(blockedScreen(`${bash}\n● Done.\n${idle}`, 'claude')).toBe(false);
  });

  it('sees Codex asking, from its title or below its last prompt', () => {
    expect(blockedScreen('', 'codex', 'Action Required')).toBe(true);
    expect(blockedScreen('› run the tests\n\nAllow command?\n  npm test', 'codex')).toBe(true);
    expect(blockedScreen('Allow command?\n  npm test\n• Ran npm test\n› ', 'codex')).toBe(false);
  });
});

it('writes sizes with two digits at least', () => {
  expect([0, 812, 1000, 4.2 * 2 ** 20, 143 * 2 ** 20, 1.7 * 2 ** 30].map(formatBytes)).toEqual(['0 B', '812 B', '1.0 KB', '4.2 MB', '143 MB', '1.7 GB']);
});

it("reads OpenCode's prompts from the end of its screen", () => {
  const permission = '  ┃  △ Permission required\n  ┃  $ echo hi\n  ┃\n  ┃   Allow once   Always allow   Reject        ctrl+f fullscreen  ⇆ select  enter confirm\n  ┃                    ~/work/app:main\n\n';
  const question = '  ┃  2. B\n  ┃\n  ┃  ↑↓ select  enter submit  esc dismiss\n  ┃                    ~/work/app:main\n';
  const typing = '  ┃  press enter confirm\n  ┃\n  ┃  Build · Big Model\n  ╹▀▀▀▀▀▀▀▀\n  ~/work/app:main      ctrl+p commands\n';
  expect([permission, question, typing].map((s) => blockedScreen(s, 'opencode'))).toEqual([true, true, false]);
});
