import { cliVersions } from './ipc';
import type { AgentProvider, Cli } from '../types';

/** The agent CLIs' versions, for the sidebar's notice and Settings > Agents. */
export const cliState = $state({ list: [] as Cli[], checking: false, error: '' });

const DISMISSED_KEY = 'atc.cliDismissed';
let dismissed = $state<Partial<Record<AgentProvider, string>>>({});
try {
  dismissed = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '{}') ?? {};
} catch {
  // Unreadable: show the notice again.
}

export async function checkClis() {
  if (cliState.checking) return;
  cliState.checking = true;
  cliState.error = '';
  try {
    cliState.list = await cliVersions();
  } catch (e) {
    cliState.error = String(e);
  } finally {
    cliState.checking = false;
  }
}

/** What a dismissal covers: this gap only, so the next release shows again. */
const gap = (c: Cli) => (c.missing ? 'missing' : c.latest);

export const cliNotices = () => cliState.list.filter((c) => (c.missing || c.outdated) && dismissed[c.provider] !== gap(c));

export function dismissCli(c: Cli) {
  dismissed = { ...dismissed, [c.provider]: gap(c) };
  localStorage.setItem(DISMISSED_KEY, JSON.stringify(dismissed));
}

export const CLI_NAMES: Record<AgentProvider, string> = { claude: 'Claude Code', codex: 'Codex CLI' };
export const CLI_DOCS: Record<AgentProvider, string> = {
  claude: 'https://code.claude.com/docs/en/setup',
  codex: 'https://developers.openai.com/codex/cli',
};
