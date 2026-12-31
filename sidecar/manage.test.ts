import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { branchName, causeOf, limitsOf, manage, runCli, words } from './manage.ts';
import { historyOf, mentioned } from './opencode.ts';

it('splits a command, names a branch and reads plan limits', () => {
  expect(words(`npx -y "my server" --dir 'C:\\a b' x`)).toEqual(['npx', '-y', 'my server', '--dir', 'C:\\a b', 'x']);
  expect(words(`run --dir="C:\\My Files" "" -x='a b'`)).toEqual(['run', '--dir=C:\\My Files', '', '-x=a b']);
  expect(branchName('  Fix: the Parser!  ')).toBe('fix-the-parser');
  expect(branchName('../..')).toBe('');
  expect(limitsOf(null)).toEqual([]);
  expect(limitsOf({ go: { weekly: { percent: 40, resetsAt: 0 } }, budgets: [{ id: 'b', spent: 1, limit: 4, resetsAt: 0 }] })).toMatchObject([
    { key: 'weekly', percent: 40, resetsAt: '1970-01-01T00:00:00.000Z' },
    { key: 'b', label: 'Budget, $1.00 of $4.00', percent: 25 },
  ]);
});

it('sends the files a message names with @, and only those in the project', async () => {
  const root = mkdtempSync(join(tmpdir(), 'atc-'));
  const cwd = join(root, 'app');
  mkdirSync(join(cwd, 'src'), { recursive: true });
  for (const f of ['app/src/a.ts', 'app/my notes.txt', 'secret.txt']) writeFileSync(join(root, f), 'x');
  const found = async (text: string) => (await mentioned(text, cwd)).map((f) => [f.name, f.mention.text, new URL(f.uri).search]);
  expect(await found('look at @src/a.ts#2-4, then @my notes.txt please')).toEqual([
    ['src/a.ts', '@src/a.ts#2-4', '?start=2&end=4'],
    ['my notes.txt', '@my notes.txt', ''],
  ]);
  expect(await found('@../secret.txt @nothing.ts me@src/a.ts')).toEqual([]);
  rmSync(root, { recursive: true });
});

it('shows your own commands, attached files and automations in a transcript', () => {
  const items = historyOf([
    { type: 'user', id: 'm1', text: 'hi', time: { created: 1 }, files: [{ mime: 'text/plain', name: 'a.log' }, { mime: 'text/plain', name: 'b.ts', mention: {} }] },
    { type: 'shell', id: 'm2', shellID: 'sh_1', command: 'ls', status: 'exited', exit: 0, output: { output: 'x' } },
    { type: 'shell', id: 'm3', shellID: 'sh_2', command: 'sleep 9', status: 'killed' },
    { type: 'synthetic', id: 'm4', text: 'Check CI', metadata: { source: 'automation', automation: { name: 'CI' } } },
  ]).map((e) => (e.t === 'item' ? e.item : null));
  expect(items).toMatchObject([
    { files: ['a.log'] },
    { id: 'sh_1', tool: 'Shell', input: 'ls', output: 'x', error: false },
    { id: 'sh_2', error: true, output: 'Stopped' },
    { kind: 'message', from: 'Automation: CI', text: 'Check CI' },
  ]);
});

it('says why the CLI failed, not where', () => {
  expect(causeOf('Starting\nError: Server exited\nError: Port 28894 is in use\n    at map (native:1:11)\n  [cause]: ServeError: \n      at q (x.js:2:1)\n  }\n}\n')).toBe('Error: Server exited\nError: Port 28894 is in use');
  expect(causeOf('Installing\nno such package')).toBe('Installing\nno such package');
});

const launch = (o: object = {}) => ({ cwd: process.cwd(), exe: 'opencode', args: [], ...o });

it('takes a new worktree away again when its branch cannot be made', async () => {
  const root = mkdtempSync(join(tmpdir(), 'atc-'));
  execFileSync('git', ['init', '-q', root]);
  const remove = vi.fn(async () => {});
  const api: any = { experimental: {}, location: { get: async () => ({ project: { id: 'p' } }) }, worktree: { create: async () => ({ directory: join(root, 'gone') }), remove } };
  await expect(manage(api, launch({ cwd: root }), async () => 's', 'worktree', { name: 'New one' })).rejects.toThrow("Can't make the branch new-one");
  expect(remove).toHaveBeenCalledWith({ projectID: 'p', directory: join(root, 'gone'), force: true });
  rmSync(root, { recursive: true });
});

it('gives an automation this chat once it sends messages, and leaves the one it had', async () => {
  const update = vi.fn(async (_: any) => {});
  const api: any = { experimental: { automation: { update } } };
  const save = (a: object) => manage(api, launch(), async () => 'ses_here', 'automation.save', { id: 'a1', name: 'n', trigger: {}, ...a });
  await save({ action: { type: 'prompt', prompt: 'x' }, here: true });
  await save({ action: { type: 'prompt', prompt: 'x', to: { session: 'ses_other' } }, here: false });
  await save({ action: { type: 'shell', command: 'x' }, here: true });
  expect(update.mock.calls.map(([a]) => a.action)).toEqual([{ type: 'prompt', prompt: 'x', to: { session: 'ses_here' } }, { type: 'prompt', prompt: 'x', to: { session: 'ses_other' } }, { type: 'shell', command: 'x' }]);
});

it('ends what the CLI started when it takes too long, and keeps the last it said', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'atc-'));
  const script = (name: string, text: string) => (writeFileSync(join(dir, name), text), join(dir, name));
  // The outer program starts another one, as npm's shim does.
  const inner = script('inner.js', "console.log(process.pid); setInterval(() => {}, 1000);");
  const outer = script('outer.js', "const p = require('child_process').spawn(process.execPath, [process.argv[2]]); p.stdout.on('data', (d) => require('fs').writeFileSync(process.argv[3], String(d).trim())); setInterval(() => {}, 1000);");
  const pid = join(dir, 'pid');
  await expect(runCli(launch({ exe: outer }), [inner, pid], dir, 1.5)).rejects.toThrow("didn't finish within");
  const alive = () => {
    try {
      return process.kill(Number(readFileSync(pid, 'utf8')), 0);
    } catch (e) {
      return (e as NodeJS.ErrnoException).code !== 'ESRCH';
    }
  };
  await vi.waitFor(() => expect(alive()).toBe(false), 5000);
  const last = script('last.js', "process.stderr.write('Error: ' + 'x'.repeat(200), () => process.exit(1));");
  await expect(runCli(launch({ exe: last }), [], dir, 10)).rejects.toThrow('Error: xxx');
  rmSync(dir, { recursive: true, maxRetries: 5, retryDelay: 100 });
}, 15_000);
