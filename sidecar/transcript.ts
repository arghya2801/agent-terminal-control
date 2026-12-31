import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getSessionMessages, type SessionMessage } from '@anthropic-ai/claude-agent-sdk';

type Block = { type?: string; id?: string; tool_use_id?: string };
type Line = { type?: string; uuid?: string; parentUuid?: string | null; logicalParentUuid?: string | null; isSidechain?: boolean; isMeta?: boolean; timestamp?: string; message?: { id?: string; content?: string | Block[] } };

export const projectsDir = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');

/** The whole conversation. The SDK follows `parentUuid`, which stops at the last compaction;
 *  the boundary's `logicalParentUuid` leads on to what came before (#457). */
export async function sessionMessages(session: string, dir: string): Promise<SessionMessage[]> {
  const recent = await getSessionMessages(session, { dir });
  if (!recent.some((m) => (m as { isCompactSummary?: boolean }).isCompactSummary)) return recent;
  for (const project of await readdir(projectsDir()).catch(() => [])) {
    const text = await readFile(join(projectsDir(), project, `${session}.jsonl`), 'utf8').catch(() => '');
    if (text) return withEarlier(text, recent);
  }
  return recent;
}

/** `recent` and what led up to it, in the order of the transcript. A branch that a rewind
 *  left behind is on no path back, so it stays out. */
export function withEarlier(text: string, recent: SessionMessage[]): SessionMessage[] {
  const lines: Line[] = [];
  for (const line of text.split('\n')) {
    try {
      lines.push(JSON.parse(line));
    } catch {
      continue;
    }
  }
  const by = new Map(lines.flatMap((l) => (l.uuid ? [[l.uuid, l] as const] : [])));
  const path = new Set<Line>();
  let at = by.get(recent.at(-1)?.uuid ?? '');
  while (at && !path.has(at)) {
    path.add(at);
    at = by.get(at.parentUuid ?? at.logicalParentUuid ?? '');
  }
  // Calls made side by side are siblings, and only one of them is on the path.
  const replies = new Set([...path].flatMap((l) => (l.type === 'assistant' && l.message?.id ? [l.message.id] : [])));
  const calls = new Set<string>();
  const known = new Map(recent.map((m) => [m.uuid, m]));
  const out: SessionMessage[] = [];
  for (const l of lines) {
    if (!l.uuid || l.isSidechain || (l.type !== 'user' && l.type !== 'assistant')) continue;
    const blocks = Array.isArray(l.message?.content) ? l.message.content : [];
    const kept = known.has(l.uuid) || path.has(l) || (l.type === 'assistant' ? replies.has(l.message?.id ?? '') : blocks.some((b) => calls.has(b.tool_use_id ?? '')));
    if (!kept) continue;
    for (const b of blocks) if (b.type === 'tool_use' && b.id) calls.add(b.id);
    out.push(known.get(l.uuid) ?? ({ type: l.type, uuid: l.uuid, session_id: '', message: l.message, parent_tool_use_id: null, is_meta: l.isMeta, timestamp: l.timestamp } as unknown as SessionMessage));
    known.delete(l.uuid);
  }
  return [...out, ...known.values()];
}
