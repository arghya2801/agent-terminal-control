/** Answers the calls agents make to ATC's own tools; sidecar/tools.ts lists them. */
import { providerName } from '../lib/agents';
import { atcInfo } from '../lib/ipc';
import { getTab } from '../terminal/manager';
import type { ToolAnswer } from '../../sidecar/protocol';
import type { TabKey } from '../types';

export async function runTool(key: TabKey, tool: string): Promise<ToolAnswer> {
  try {
    if (tool === 'atc_info') {
      const t = getTab(key);
      return { text: `${await atcInfo()}\n\nThis chat: the tab "${t?.title ?? ''}", ${t?.provider ? providerName(t.provider) : ''}, in ${t?.cwd ?? ''}` };
    }
    return { text: `ATC has no tool ${tool}`, error: true };
  } catch (e) {
    return { text: String(e instanceof Error ? e.message : e), error: true };
  }
}
