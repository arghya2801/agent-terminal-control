import { PROVIDERS } from './agents';
import type { AgentProvider } from '../types';

/**
 * Which tabs to reopen on launch. Stored in localStorage, so it is read back as
 * untrusted: anything malformed is dropped rather than half-restored.
 */

export type SavedTab =
  /** A Claude session, resumed with its id. `since`: when its agent last stopped.
   *  `resumeAt`: when to go on after a plan limit. `title`: OpenCode's own name for it,
   *  which the index does not have. */
  | { kind: 'session'; provider: AgentProvider; sessionId: string; cwd: string; projectKey: string | null; customTitle: string | null; chat?: true; terminal?: true; done?: true; account?: string; since?: number; startedBy?: string; resumeAt?: number; title?: string }
  /** `chat` reopens it with the chat arguments, so it still cannot change anything. */
  | { kind: 'agent'; provider: AgentProvider; cwd: string; projectKey: string | null; customTitle: string | null; chat?: true; terminal?: true; done?: true; account?: string; since?: number; startedBy?: string }
  /** A shell. `project` marks the one tab a project row opens, so it is reused again. */
  | { kind: 'shell'; cwd: string | null; projectKey: string | null; project: boolean; customTitle: string | null };

export interface SavedTabs {
  tabs: SavedTab[];
  /** Index into `tabs` of the focused tab. */
  active: number;
}

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const strOrNull = (v: unknown): string | null => (str(v) ? v : null);

function parseTab(v: unknown): SavedTab | null {
  if (!v || typeof v !== 'object') return null;
  const t = v as Record<string, unknown>;
  const common = { projectKey: strOrNull(t.projectKey), customTitle: strOrNull(t.customTitle) };
  const provider = (t.provider === undefined ? 'claude' : t.provider) as AgentProvider;
  if (!PROVIDERS.includes(provider)) return null;
  const chat = { ...(t.chat === true ? { chat: true as const } : {}), ...(t.terminal === true ? { terminal: true as const } : {}), ...(t.done === true ? { done: true as const } : {}), ...(str(t.account) ? { account: t.account } : {}), ...(typeof t.since === 'number' && t.since > 0 ? { since: t.since } : {}), ...(str(t.startedBy) ? { startedBy: t.startedBy } : {}) };
  if (t.kind === 'agent' && str(t.cwd)) {
    return { kind: 'agent', provider, cwd: t.cwd, ...common, ...chat };
  }
  if (t.kind === 'session' && str(t.sessionId) && str(t.cwd)) {
    return { kind: 'session', provider, sessionId: t.sessionId, cwd: t.cwd, ...common, ...chat, ...(typeof t.resumeAt === 'number' && t.resumeAt > 0 ? { resumeAt: t.resumeAt } : {}), ...(str(t.title) ? { title: t.title } : {}) };
  }
  if (t.kind === 'shell') {
    return { kind: 'shell', cwd: strOrNull(t.cwd), project: t.project === true, ...common };
  }
  return null;
}

export function parseSavedTabs(text: string | null): SavedTabs | null {
  if (!text) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as SavedTabs).tabs)) return null;
  const all = (raw as { tabs: unknown[] }).tabs;
  const tabs: SavedTab[] = [];
  let active = 0;
  const wanted = (raw as { active?: unknown }).active;
  all.forEach((v, i) => {
    const t = parseTab(v);
    if (!t) return;
    if (i === wanted) active = tabs.length;
    tabs.push(t);
  });
  return tabs.length > 0 ? { tabs, active } : null;
}
