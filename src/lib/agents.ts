import type { AgentProvider, SessionMeta, Settings } from '../types';

export const providerName = (provider: AgentProvider): string => provider === 'codex' ? 'Codex' : 'Claude';
export const sessionKey = (session: Pick<SessionMeta, 'provider' | 'id'>): string => `${session.provider}:${session.id}`;

/** The agents ATC offers. Both, if a hand-edited file turned both off. */
export function enabledAgents(s: Pick<Settings, 'claude' | 'codex'> | null): AgentProvider[] {
  const all: AgentProvider[] = ['claude', 'codex'];
  const on = all.filter((p) => s?.[p].enabled !== false);
  return on.length ? on : all;
}

/** Turns an agent on or off in `s`. The other one takes over the task box and renames. */
export function setAgent(s: Settings, provider: AgentProvider, on: boolean) {
  s[provider].enabled = on;
  if (on) return;
  s.ui.taskAgent = provider === 'codex' ? 'claude' : 'codex';
  s.ui.renameModel = provider === 'codex' ? 'haiku' : 'luna';
}

/** Only legacy stored identities omit the provider. Native IDs are never changed. */
export function qualifiedSession(id: string): string {
  return /^(claude|codex):/.test(id) ? id : `claude:${id}`;
}

export function migrateSessionNames(names: Record<string, string>): Record<string, string> {
  const migrated: Record<string, string> = {};
  for (const [id, name] of Object.entries(names)) {
    const key = qualifiedSession(id);
    migrated[key] = names[key] ?? name;
  }
  return migrated;
}
