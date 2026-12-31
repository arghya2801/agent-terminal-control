/** Answers the calls agents make to ATC's own tools; sidecar/tools.ts lists them. */
import { agents, askUser, send, setMode, startAgent } from './agent.svelte';
import { childMode, lastMessages, lastReply, MODES, waitsOn } from './delegate';
import { fromTab } from './sender';
import { enabledAgents, providerName } from '../lib/agents';
import { atcInfo, runAsAdmin, secretGive, secretList } from '../lib/ipc';
import { accountFor, appState, projectName } from '../lib/stores.svelte';
import { closeTab, displayTitle, getTab, listTabs, openAgentTab, type Tab } from '../terminal/manager';
import type { ToolAnswer } from '../../sidecar/protocol';
import type { AgentProvider, TabKey } from '../types';

/** Agents one chat may have working at a time. */
const MAX_STARTED = 3;

/** An answer the agent reads as an error. */
class Refused extends Error {}
const refuse = (why: string): never => {
  throw new Refused(why);
};

export async function runTool(key: TabKey, tool: string, args: Record<string, any>): Promise<ToolAnswer> {
  try {
    return { text: await (TOOLS[tool] ?? (() => refuse(`ATC has no tool ${tool}`)))(key, args) };
  } catch (e) {
    return { text: String(e instanceof Error ? e.message : e), error: true };
  }
}

// The sidecar has checked the arguments.
const TOOLS: Record<string, (key: TabKey, args: any) => string | Promise<string>> = {
  async atc_info(key) {
    const t = getTab(key);
    return `${await atcInfo()}\n\nThis chat: the tab "${t ? displayTitle(t) : ''}", ${t?.provider ? providerName(t.provider) : ''}, in ${t?.cwd ?? ''}`;
  },
  atc_tabs: (key) =>
    listTabs()
      .map((t) => `${t.key}${t.key === key ? ' (this chat)' : ''}: "${displayTitle(t)}", ${t.provider ? providerName(t.provider) : 'shell'}${t.provider && t.term ? ' in a terminal' : ''}, ${stateOf(t)}${projectName(t.projectKey) ? `, project ${projectName(t.projectKey)}` : ''}${t.cwd ? `, ${t.cwd}` : ''}${t.startedBy ? `, started by "${t.startedBy.title}"` : ''}`)
      .join('\n'),
  atc_read(_, { tab, messages }) {
    const t = chat(tab);
    return `${stateOf(t)}\n\n${lastMessages(agents[t.key].items, messages ?? 6, providerName(t.provider!)) || 'No messages yet.'}`;
  },
  atc_start: start,
  async atc_send(key, { tab, message }) {
    const t = chat(tab);
    if (t.key === key) refuse('That is this chat.');
    if (t.exited) refuse('That session has ended.');
    const me = displayTitle(getTab(key)!);
    if (t.startedBy?.key !== key) {
      const a = await askUser(key, `send:${t.key}`, {
        kind: 'permission', tool: 'atc_send', input: message, body: message,
        title: `${providerName(getTab(key)!.provider!)} wants to message "${displayTitle(t)}"`,
        note: `${agents[t.key].mode ? `That chat works in ${MODES[agents[t.key].mode!] ?? agents[t.key].mode} mode. ` : ''}Allow also covers later messages from here to it.`,
      });
      if (!a.allow) refuse(declined(a.message));
      if (!getTab(t.key)) refuse('That tab was closed.');
    }
    const busy = !!agents[t.key]?.working;
    send(t.key, fromTab(me, message));
    return busy ? 'Queued. It is sent when the tab stops working.' : 'Sent.';
  },
  atc_wait: wait,
  async run_as_admin(key, { command, reason }) {
    // What the card shows must be what runs.
    if (/[\p{Cc}\p{Cf}]/u.test(command.replace(/[\r\n\t]/g, ''))) refuse('The command holds invisible characters. Write it without them.');
    const t = getTab(key)!;
    const a = await askUser(key, null, {
      kind: 'permission', tool: 'run_as_admin', input: command, body: command, why: reason,
      title: `${providerName(t.provider!)} wants to run a command as administrator`,
      note: 'Windows asks you next. The command then runs once in PowerShell with full rights to this computer, in a minimised window. Close that window to stop it.',
    });
    if (!a.allow) refuse(declined(a.message));
    return runAsAdmin(command, t.cwd ?? 'C:\\');
  },
  async request_secret(key, { name, reason }) {
    const t = getTab(key)!;
    const project = secretFolder(key) ?? refuse('This chat has no folder.');
    const saved = (await secretList().catch(() => [])).some((s) => s.name === name && s.project.toLowerCase() === project.toLowerCase());
    const a = await askUser(key, null, {
      kind: 'secret', tool: 'request_secret', input: name, body: reason, saved,
      title: `${providerName(t.provider!)} asks for ${name}`,
      note: "The value stays out of the chat. It goes to a file that this agent's commands can read, deleted after 24 hours and when ATC quits.",
    });
    if (!a.allow) refuse(declined(a.message));
    const path = await secretGive(project, name, a.secret ?? '', !!a.keep);
    return `${secretNote(key, path)} Call request_secret again then.`;
  },
};

/** The folder a chat's kept secrets belong to. */
export const secretFolder = (key: TabKey) => {
  const t = getTab(key);
  return appState.index.projects.find((p) => p.key === t?.projectKey)?.path ?? t?.cwd;
};
/** What an agent reads about a secret handed to it. */
export const secretNote = (key: TabKey, path: string) =>
  `The value is in this file, exactly as entered: ${path}\nUse it inside a command: "$(cat '${path}')" in Bash, (Get-Content -Raw '${path}') in PowerShell. Read it there each time: the user can replace the value.${getTab(key)?.provider === 'codex' ? " Only the user's own account may read the file and your sandbox is another one, so run that command with escalated permissions from the start." : ''} Do not print it or copy it into the project's tracked files. ATC deletes the file after 24 hours and when it quits.`;

const declined = (why?: string) => `The user declined this${why ? `: ${why}` : '.'}`;

function chat(key: TabKey): Tab {
  const t = getTab(key) ?? refuse(`There is no tab ${key}. atc_tabs lists them.`);
  if (!t.provider || t.term || !agents[t.key]) refuse('That tab is a terminal. ATC can only read and message chats.');
  return t;
}

function stateOf(t: Tab): string {
  if (t.exited) return 'ended';
  if (t.asking) return 'waiting for the user to answer it';
  if (t.activity === 'working' || t.queued) return 'working';
  return t.provider ? 'idle' : 'open';
}
const working = (t: Tab) => stateOf(t) === 'working';

async function until(ok: () => boolean, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) if (ok()) return true;
  return ok();
}

let started = 0;
async function start(key: TabKey, a: { prompt: string; provider?: AgentProvider; project?: string; model?: string }): Promise<string> {
  const me = getTab(key)!;
  if (me.startedBy) refuse('Another agent started this chat, so it cannot start more.');
  const provider = a.provider ?? me.provider!;
  if (!enabledAgents(appState.settings).includes(provider)) refuse(`${providerName(provider)} is turned off in ATC's settings.`);
  const same = (x: string | null) => !!x && x.replace(/[\\/]+/g, '\\').replace(/\\$/, '').toLowerCase() === a.project!.replace(/[\\/]+/g, '\\').replace(/\\$/, '').toLowerCase();
  const project = a.project && !same(me.cwd) ? (appState.index.projects.find((p) => same(p.path) || same(p.name)) ?? refuse(`ATC knows no project "${a.project}". Leave it out for this chat's folder.`)) : null;
  const cwd = project ? (project.path ?? refuse('That project has no folder.')) : (me.cwd ?? refuse('This chat has no folder.'));
  const full = () => {
    if (listTabs().filter((t) => t.startedBy?.key === key && !t.exited && (working(t) || !agents[t.key]?.items.length)).length >= MAX_STARTED) refuse(`${MAX_STARTED} agents this chat started are still working. Wait for one first.`);
  };
  full();
  const answer = await askUser(key, 'start', {
    kind: 'permission', tool: 'atc_start', input: a.prompt, body: a.prompt,
    title: `${providerName(me.provider!)} wants to start ${provider === me.provider ? 'another' : 'a'} ${providerName(provider)} agent${project ? ` in ${project.name}` : ''}`,
    note: `Allow also covers the other agents this chat starts, at most ${MAX_STARTED} working at a time. They may do no more than this chat without asking you.`,
  });
  if (!answer.allow) refuse(declined(answer.message));
  full();

  const mode = childMode(agents[key]?.mode, provider);
  const child: TabKey = `agent:${provider}:atc-${Date.now().toString(36)}-${++started}`;
  const account = provider !== 'claude' ? '' : me.provider === 'claude' ? me.account : accountFor(null);
  openAgentTab(child, a.prompt.trim().split('\n')[0].slice(0, 40), cwd, project ? project.key : me.projectKey, provider, account, { key, title: displayTitle(me) });
  void startAgent(child, provider, cwd, { account, model: a.model });
  await until(() => !agents[child] || agents[child].ready || agents[child].exited, 60_000);
  setMode(child, mode);
  // The prompt waits for the mode, or the first step could run in a looser one.
  if (!(await until(() => !agents[child] || agents[child].exited || (agents[child].ready && agents[child].mode === mode), 15_000)) || !agents[child] || agents[child].exited) {
    const why = agents[child]?.items.findLast((i) => i.kind === 'notice')?.text;
    void closeTab(child);
    refuse(`It did not start${why ? `: ${why}` : '.'}`);
  }
  // A command only runs from the start of a message.
  send(child, a.prompt.startsWith('/') ? a.prompt : fromTab(displayTitle(me), a.prompt));
  return `Started as tab ${child}. Use atc_wait to get its answer.`;
}

const waiting = new Map<TabKey, TabKey[]>();
async function wait(key: TabKey, { tabs, minutes }: { tabs: TabKey[]; minutes?: number }): Promise<string> {
  for (const k of tabs) {
    chat(k);
    if (waitsOn(waiting, k, key)) refuse(k === key ? 'That is this chat.' : `${k} is itself waiting on this chat.`);
  }
  waiting.set(key, tabs);
  try {
    const here = () => tabs.map((k) => getTab(k)).filter((t): t is Tab => !!t);
    // A message just sent takes a moment to show as work.
    await new Promise((r) => setTimeout(r, 1500));
    await until(() => !here().some(working) || !agents[key]?.working, (minutes ?? 10) * 60_000);
    return tabs
      .map((k) => {
        const t = getTab(k);
        if (!t || !agents[k]) return `${k}: closed`;
        const said = working(t) ? '' : lastReply(agents[k].items);
        return `${k} "${displayTitle(t)}": ${working(t) ? 'still working' : stateOf(t)}${said ? `\n${said}` : ''}`;
      })
      .join('\n\n');
  } finally {
    waiting.delete(key);
  }
}
