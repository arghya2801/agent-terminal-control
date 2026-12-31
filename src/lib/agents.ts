import type { AgentProvider, SessionMeta, Settings } from '../types';

/** Every agent ATC runs, in the order it lists them. */
export const PROVIDERS: AgentProvider[] = ['claude', 'codex', 'opencode'];

/** What differs between them in words. `chat`: what a Chat started read-only can do. */
export const AGENTS: Record<AgentProvider, { name: string; cli: string; docs: string; chat: string; chatDetail: string }> = {
  claude: { name: 'Claude', cli: 'Claude Code', docs: 'https://code.claude.com/docs/en/setup', chat: 'no tools', chatDetail: 'No tools or MCP servers: it cannot run commands or touch files' },
  codex: { name: 'Codex', cli: 'Codex CLI', docs: 'https://developers.openai.com/codex/cli', chat: 'read-only sandbox', chatDetail: 'Read-only sandbox: its commands cannot change files' },
  opencode: { name: 'OpenCode', cli: 'OpenCode', docs: 'https://opencode.ai/docs', chat: 'read-only', chatDetail: 'It can read and search, but not run commands or change files' },
};

export const providerName = (provider: AgentProvider): string => AGENTS[provider].name;
export const sessionKey = (session: Pick<SessionMeta, 'provider' | 'id'>): string => `${session.provider}:${session.id}`;

/** The agents ATC offers. OpenCode only once turned on; Claude and Codex, if a hand-edited
 *  file turned everything off. */
export function enabledAgents(s: Pick<Settings, AgentProvider> | null): AgentProvider[] {
  const on = PROVIDERS.filter((p) => s?.[p]?.enabled ?? p !== 'opencode');
  return on.length ? on : ['claude', 'codex'];
}

/** The agent after `provider` among `on`, for a button that goes through them. */
export const nextAgent = (on: AgentProvider[], provider: AgentProvider): AgentProvider => on[(on.indexOf(provider) + 1) % on.length];

/** Turns an agent on or off in `s`. Another one takes over the task box and renames. */
export function setAgent(s: Settings, provider: AgentProvider, on: boolean) {
  s[provider].enabled = on;
  if (on) return;
  const left = enabledAgents(s);
  if (!left.includes(s.ui.taskAgent)) s.ui.taskAgent = left[0];
  // OpenCode's models never name sessions.
  if (provider === 'codex') s.ui.renameModel = 'haiku';
  if (provider === 'claude') s.ui.renameModel = 'luna';
}

/** Only legacy stored identities omit the provider. Native IDs are never changed. */
export function qualifiedSession(id: string): string {
  return PROVIDERS.some((p) => id.startsWith(`${p}:`)) ? id : `claude:${id}`;
}

export function migrateSessionNames(names: Record<string, string>): Record<string, string> {
  const migrated: Record<string, string> = {};
  for (const [id, name] of Object.entries(names)) {
    const key = qualifiedSession(id);
    migrated[key] = names[key] ?? name;
  }
  return migrated;
}
