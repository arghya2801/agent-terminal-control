/**
 * What an OpenCode chat manages beside the conversation: MCP servers, skills, plugins, saved
 * permissions, automations, worktrees and plan limits. Each `ask` from the page is one call.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { OpenCodeClient } from '@opencode/client';
import { killTree, log, spawnCli, type Launch } from './events.ts';
import type { AgentTools, Limit } from './protocol.ts';

type Obj = Record<string, any>;
const exec = promisify(execFile);

/** The client gives some lists bare and some in `data`. */
export const list = (r: unknown): Obj[] => (Array.isArray(r) ? r : ((r as Obj)?.data ?? []));

/** What went wrong in the CLI's output: from its first error on, without the stack. */
export function causeOf(said: string): string {
  const lines = said.trim().split(/\r?\n/).filter((l) => !/^\s+(at |\[cause\]|\})|^\}/.test(l));
  const from = lines.findIndex((l) => /^\s*\w*error:/i.test(l));
  return from < 0 ? lines.join('\n').slice(-400) : lines.slice(from).join('\n').slice(0, 400);
}

/** Runs OpenCode's CLI to its end; what it said is the error when it fails. */
export function runCli(o: Launch, args: string[], cwd: string, seconds: number): Promise<string> {
  return new Promise((done, fail) => {
    const p = spawnCli(o.exe, args, { cwd, env: { ...process.env, ...o.env }, windowsHide: true });
    let said = '';
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (said += d));
    const timer = setTimeout(() => (killTree(p), fail(new Error(`OpenCode didn't finish within ${seconds} seconds`))), seconds * 1000);
    p.on('error', (e) => (clearTimeout(timer), fail(e)));
    const end = (code: number | null) => (clearTimeout(timer), code ? fail(new Error(causeOf(said) || `OpenCode ended with code ${code}`)) : done(said));
    p.on('close', end);
    // A server it started keeps the output open, so `close` may never come.
    p.on('exit', (code) => (clearTimeout(timer), setTimeout(end, 200, code)));
  });
}

/** A command line as its arguments; quotes keep spaces together, also inside one: --dir="C:\a b". */
export const words = (line: string) => (line.match(/(?:"[^"]*"|'[^']*'|\S)+/g) ?? []).map((w) => w.replace(/"([^"]*)"|'([^']*)'/g, '$1$2'));

/** A name as a git branch. */
export const branchName = (name: string) =>
  name.trim().toLowerCase().replace(/[^a-z0-9/._-]+/g, '-').replace(/\.{2,}/g, '.').replace(/\/{2,}/g, '/').replace(/^[-./]+|[-./]+$/g, '').replace(/\.lock$/, '');

export function limitsOf(info: Obj | null | undefined): Limit[] {
  if (!info) return [];
  const out: Limit[] = [];
  for (const [key, label] of [['rolling', 'Current session'], ['weekly', 'Current week'], ['monthly', 'Current month']]) {
    const m = info.go?.[key];
    if (m) out.push({ key, label, percent: m.percent, resetsAt: new Date(m.resetsAt).toISOString() });
  }
  for (const b of info.budgets ?? []) {
    out.push({ key: b.id, label: `Budget${b.models?.length === 1 ? ` for ${b.models[0].name}` : ''}, $${b.spent.toFixed(2)} of $${b.limit.toFixed(2)}`, percent: b.limit ? (b.spent / b.limit) * 100 : 100, resetsAt: new Date(b.resetsAt).toISOString() });
  }
  return out;
}

const pluginName = (p: Obj) => p.source.target ?? p.source.path ?? p.id ?? 'Unknown';

async function tools(api: OpenCodeClient, location: { directory: string }): Promise<AgentTools> {
  const { project } = (await api.location.get({ location })) as Obj;
  const [mcp, skills, plugins, saved, automations] = await Promise.all([
    api.mcp.list({ location }),
    api.skill.list({ location }),
    api.plugin.list({ location }),
    api.permission.saved.list({ projectID: project.id }),
    // An experimental call, which a folder's config can turn off.
    api.experimental.automation.list().catch(() => []),
  ]);
  return {
    // ATC offers its own tools as one.
    mcp: list(mcp).filter((m) => m.name !== 'atc').map((m) => ({ name: m.name, status: m.status.status, error: m.status.error, integration: m.integrationID })),
    skills: list(skills).map((s) => ({ id: s.id, description: s.description ?? '', path: s.path.startsWith('skill:') ? undefined : s.path })),
    plugins: list(plugins)
      .filter((p) => p.source.type !== 'builtin' && p.source.type !== 'sdk')
      .map((p) => ({ name: pluginName(p), package: p.source.type === 'package', version: p.source.version, outdated: p.source.outdated, updating: p.source.updating, error: p.state.error })),
    saved: list(saved).map((s) => ({ id: s.id, action: s.action, resource: s.resource })),
    automations: list(automations).map((a) => ({ id: a.id, name: a.name, directory: a.directory, session: a.action.to?.session, trigger: a.trigger, action: a.action, status: a.status, next: a.nextDueAt, runs: a.runCount, last: a.lastRunAt, outcome: a.lastOutcome, output: a.lastOutput })),
  };
}

/** A new worktree of the project on a branch of that name, made when there is none. */
async function worktree(api: OpenCodeClient, directory: string, name: string) {
  const branch = branchName(name);
  if (!branch) throw new Error('Give the worktree a name with letters or digits');
  const { project } = (await api.location.get({ location: { directory } })) as Obj;
  const exists = await exec('git', ['-C', directory, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { windowsHide: true }).then(() => true, () => false);
  const made: Obj = await api.worktree.create({ projectID: project.id, from: directory, name: branch.replaceAll('/', '-'), ...(exists ? { branch } : {}) });
  if (!exists)
    await exec('git', ['-C', made.directory, 'switch', '-c', branch], { windowsHide: true }).catch(async (e) => {
      await api.worktree.remove({ projectID: project.id, directory: made.directory, force: true }).catch((x) => log("opencode: can't remove the worktree:", String(x?.message ?? x)));
      throw new Error(`Can't make the branch ${branch}: ${e.stderr?.trim() || e.message}`);
    });
  return { directory: made.directory, branch };
}

/** `gone`: the chat that asked let go of the server. */
export async function manage(api: OpenCodeClient, o: Launch, session: () => Promise<string>, what: string, a: Obj, gone = () => false): Promise<unknown> {
  const location = { directory: o.cwd };
  const auto = api.experimental.automation;
  switch (what) {
    case 'tools':
      return tools(api, location);
    case 'limits':
      return limitsOf(((await api.experimental.usage.limits({ location })) as Obj).data);
    case 'worktree':
      return worktree(api, o.cwd, String(a.name ?? ''));
    case 'mcp.connect':
      return api.experimental.mcp.connect({ server: a.name, location });
    case 'mcp.disconnect':
      return api.experimental.mcp.disconnect({ server: a.name, location });
    case 'mcp.add': {
      const url = /^https?:\/\//i.test(a.target.trim());
      if (!url && !words(a.target).length) throw new Error('Give a URL or a command');
      return runCli(o, ['mcp', 'add', a.name, ...(a.global ? ['--global'] : []), ...(url ? ['--url', a.target.trim()] : ['--', ...words(a.target)])], o.cwd, 30);
    }
    case 'mcp.signIn': {
      const { data } = (await api.integration.get({ integrationID: a.integration, location })) as Obj;
      const method = data?.methods.find((m: Obj) => m.type === 'oauth');
      if (!method) throw new Error('This server has no sign-in in the browser');
      const at = ((await api.integration.oauth.connect({ integrationID: a.integration, methodID: method.id, location })) as Obj).data;
      return { url: at.url, attempt: at.attemptID };
    }
    // Answers once the browser is done, or the attempt runs out after ten minutes.
    case 'mcp.signedIn':
      for (;;) {
        const { data } = (await api.integration.oauth.status({ integrationID: a.integration, attemptID: a.attempt, location })) as Obj;
        if (data.status === 'complete') return;
        if (data.status !== 'pending') throw new Error(data.message ?? 'The sign-in ran out of time');
        await new Promise((r) => setTimeout(r, 1000));
        if (gone()) return;
      }
    case 'mcp.cancel':
      return api.integration.oauth.cancel({ integrationID: a.integration, attemptID: a.attempt, location });
    case 'plugin.check':
      return void (await api.plugin.check({ location }));
    case 'plugin.update':
      return api.plugin.update({ targets: [a.name], location });
    case 'plugin.add':
      return runCli(o, ['plugin', 'add', a.name], o.cwd, 180);
    case 'plugin.remove':
      return runCli(o, ['plugin', 'remove', a.name], o.cwd, 60);
    case 'saved.remove':
      return api.permission.saved.remove({ id: a.id });
    case 'automation.save': {
      const { id, name, trigger } = a;
      // A message goes to this chat, unless the automation already had one to go to.
      const action = a.action.type === 'prompt' && (!id || a.here) ? { ...a.action, to: { session: await session() } } : a.action;
      if (id) return void (await auto.update({ automationID: id, name, trigger, action }));
      const sessionID = await session();
      return void (await auto.create({ sessionID, directory: o.cwd, name, trigger, action }));
    }
    case 'automation.run':
      return void (await auto.run({ automationID: a.id }));
    case 'automation.pause':
      return void (await auto.pause({ automationID: a.id }));
    case 'automation.resume':
      return void (await auto.resume({ automationID: a.id }));
    case 'automation.delete':
      return void (await auto.delete({ automationID: a.id }));
  }
  throw new Error(`OpenCode has nothing called ${what}`);
}
