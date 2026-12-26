import type { SubAgent } from '../../sidecar/protocol';

/** Agents in reading order, each followed by those it started. One whose parent is not
 *  listed stands at the top. */
export function tree(all: SubAgent[]): { agent: SubAgent; depth: number }[] {
  const ids = new Set(all.map((a) => a.id));
  const out: { agent: SubAgent; depth: number }[] = [];
  const under = (parent: string | null, depth: number) => {
    for (const agent of all) if ((agent.parent && ids.has(agent.parent) ? agent.parent : null) === parent) out.push({ agent, depth }), under(agent.id, depth + 1);
  };
  under(null, 0);
  return out;
}
