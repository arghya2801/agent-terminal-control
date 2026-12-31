/** The rules for one chat's agent driving other tabs (#415), apart from the tabs themselves. */
import type { ChatItem } from '../../sidecar/protocol';
import type { AgentProvider } from '../types';

/** What the chat calls each permission mode. */
export const MODES: Record<string, string> = {
  build: 'Build',
  default: 'Ask first',
  acceptEdits: 'Accept edits',
  plan: 'Plan',
  auto: 'Auto',
  bypassPermissions: 'Bypass',
  dontAsk: "Don't ask",
  'read-only': 'Read only',
  workspace: 'Auto',
  'full-access': 'Full access',
};

/** The mode an agent started from a chat in some mode gets, per provider: the same, or the
 *  nearest that allows no more. Claude's bypass needs a flag at launch, so auto stands in. */
const MODE_FOR: Record<AgentProvider, Record<string, string>> = {
  claude: { build: 'acceptEdits', plan: 'plan', default: 'default', acceptEdits: 'acceptEdits', auto: 'auto', bypassPermissions: 'auto', 'read-only': 'default', workspace: 'acceptEdits', 'full-access': 'auto' },
  codex: { build: 'workspace', 'read-only': 'read-only', workspace: 'workspace', 'full-access': 'full-access', plan: 'read-only', default: 'read-only', acceptEdits: 'workspace', auto: 'workspace', bypassPermissions: 'full-access' },
  // Build asks for next to nothing, so only a chat that doesn't either starts it.
  opencode: { build: 'build', auto: 'build', bypassPermissions: 'build', 'full-access': 'build' },
};
const STRICTEST: Record<AgentProvider, string> = { claude: 'default', codex: 'read-only', opencode: 'plan' };
/** A mode ATC does not know gets the strictest one that can still work. */
export const childMode = (mode: string | null | undefined, provider: AgentProvider): string =>
  MODE_FOR[provider][mode ?? ''] ?? STRICTEST[provider];

/** Whether `from` waits, directly or through others, on `to`. */
export function waitsOn<K>(waiting: Map<K, K[]>, from: K, to: K, seen = new Set<K>()): boolean {
  if (from === to) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  return (waiting.get(from) ?? []).some((next) => waitsOn(waiting, next, to, seen));
}

/** What an agent may read of another chat, in characters. */
const READ_CAP = 20_000;
/** The end of a conversation: its last `n` messages, without tool calls and thoughts. */
export function lastMessages(items: ChatItem[], n: number, name: string): string {
  const said = items.filter((i) => !i.parent && (i.kind === 'user' || i.kind === 'message' || i.kind === 'assistant') && i.text?.trim());
  const text = said.slice(-n).map((i) => `${i.kind === 'user' ? 'User' : i.kind === 'message' ? i.from : name}: ${i.text!.trim()}`).join('\n\n');
  return text.length > READ_CAP ? `[earlier text cut]\n${text.slice(-READ_CAP)}` : text;
}

/** What the agent said since the last prompt: the end of it, which is the answer. */
export function lastReply(items: ChatItem[]): string {
  const from = items.findLastIndex((i) => (i.kind === 'user' || i.kind === 'message') && !i.parent);
  const text = items.slice(from + 1).findLast((i) => i.kind === 'assistant' && !i.parent && i.text?.trim())?.text?.trim() ?? '';
  return text.length > READ_CAP ? `[earlier text cut]\n${text.slice(-READ_CAP)}` : text;
}
