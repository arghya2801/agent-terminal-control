import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { SubAgent } from './protocol.ts';

type Line = { type?: string; timestamp?: string; message?: { id?: string; model?: string; content?: unknown; usage?: Record<string, number> } };
type Read = Pick<SubAgent, 'model' | 'tokens' | 'tools' | 'since'> & { calls: string[] };

/** What a subagent's transcript says about it, and the ids of its own calls, one of which
 *  started each agent nested in it. */
export function readTranscript(text: string): Read {
  const out: Read = { since: 0, calls: [] };
  const wrote = new Map<string, number>();
  let context = 0;
  for (const line of text.split('\n')) {
    let l: Line;
    try {
      l = JSON.parse(line);
    } catch {
      continue;
    }
    // Attachments copied from the chat carry its times.
    if (l.type === 'user' || l.type === 'assistant') out.since ||= Date.parse(l.timestamp ?? '') || 0;
    const m = l.type === 'assistant' ? l.message : undefined;
    if (!m || m.model === '<synthetic>') continue;
    out.model = m.model;
    // Every block of a message repeats its usage.
    const u = m.usage ?? {};
    context = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
    wrote.set(m.id ?? '', u.output_tokens ?? 0);
    for (const b of Array.isArray(m.content) ? m.content : []) if (b?.type === 'tool_use') out.calls.push(b.id);
  }
  out.tools = out.calls.length;
  // As the CLI counts a subagent: what it last read, and all it wrote.
  out.tokens = context + [...wrote.values()].reduce((a, n) => a + n, 0);
  return out;
}

const cache = new Map<string, { stamp: string; read: Read }>();

/** The subagents of a Claude session, from the files the CLI keeps beside its transcript,
 *  oldest first. `running`: the ids and calls of those at work now. */
export async function claudeSubagents(session: string, running: Set<string>): Promise<SubAgent[]> {
  const projects = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
  const found: { meta: Record<string, any>; calls: string[]; agent: SubAgent }[] = [];
  await Promise.all(
    (await readdir(projects).catch(() => [])).map(async (project) => {
      const dir = join(projects, project, session, 'subagents');
      const names = (await readdir(dir).catch(() => [])).filter((n) => /^agent-.+\.jsonl$/.test(n));
      await Promise.all(
        names.map(async (name) => {
          const file = join(dir, name);
          const id = name.slice('agent-'.length, -'.jsonl'.length);
          const at = await stat(file).catch(() => null);
          if (!at) return;
          const stamp = `${at.mtimeMs}:${at.size}`;
          let had = cache.get(file);
          if (had?.stamp !== stamp) cache.set(file, (had = { stamp, read: readTranscript(await readFile(file, 'utf8').catch(() => '')) }));
          const meta = await readFile(join(dir, `agent-${id}.meta.json`), 'utf8').then(JSON.parse, () => ({}));
          const { calls, ...read } = had.read;
          found.push({ meta, calls, agent: { ...read, id, parent: null, title: meta.name || meta.description || 'Subagent', role: meta.agentType, call: meta.toolUseId, state: 'stopped', updated: at.mtimeMs } });
        }),
      );
    }),
  );
  const starter = new Map(found.flatMap((f) => f.calls.map((c) => [c, f.agent] as const)));
  const by = new Map(found.map((f) => [f.agent.id, f]));
  const working = (f: (typeof found)[number]): boolean =>
    running.has(f.agent.id) || running.has(f.agent.call ?? '') || (!f.meta.finished && !!f.agent.parent && working(by.get(f.agent.parent)!));
  for (const f of found) {
    const from = starter.get(f.agent.call ?? '');
    if (from && from !== f.agent) f.agent.parent = from.id;
  }
  for (const f of found) f.agent.state = working(f) ? 'running' : f.meta.finished ? 'done' : 'stopped';
  return found.map((f) => f.agent).sort((a, b) => a.since - b.since || (a.id < b.id ? -1 : 1));
}
