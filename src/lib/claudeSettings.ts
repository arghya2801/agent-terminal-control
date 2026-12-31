/** The settings of Claude Code's own settings.json that Settings > Claude shows as fields (#359).
 *  Keys and defaults are from the Agent SDK's `Settings` type. */

export type Json = Record<string, unknown>;

export interface Field {
  /** Where the value sits in settings.json, dotted. */
  path: string;
  label: string;
  hint: string;
  kind: 'switch' | 'choice' | 'number' | 'text';
  /** What Claude does when the key is absent, said beside "Default". */
  unset?: string;
  choices?: [string, string][];
  min?: number;
}

export const FIELDS: Field[] = [
  { path: 'model', label: 'Model', hint: '1M is the 1 million token context window', kind: 'choice', choices: [['opus', 'Opus'], ['opus[1m]', 'Opus, 1M'], ['sonnet', 'Sonnet'], ['sonnet[1m]', 'Sonnet, 1M'], ['haiku', 'Haiku']] },
  { path: 'effortLevel', label: 'Effort', hint: 'How long it thinks before it answers', kind: 'choice', choices: [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high']] },
  { path: 'permissions.defaultMode', label: 'Permission mode', hint: 'The mode a new session starts in', kind: 'choice', unset: 'ask first', choices: [['default', 'Ask first'], ['acceptEdits', 'Accept edits'], ['plan', 'Plan'], ['auto', 'Auto']] },
  { path: 'autoCompactEnabled', label: 'Auto-compact', hint: 'Summarize the conversation when the context window fills', kind: 'switch', unset: 'on' },
  { path: 'autoCompactWindow', label: 'Compact at (tokens)', hint: 'Treat the context window as this size, so it compacts sooner. 100000 or more', kind: 'number', min: 100_000 },
  { path: 'alwaysThinkingEnabled', label: 'Thinking', hint: 'Think first, on models that can', kind: 'switch', unset: 'on' },
  { path: 'showThinkingSummaries', label: 'Thinking summaries', hint: 'Show a summary of the thinking', kind: 'switch' },
  { path: 'autoMemoryEnabled', label: 'Memory', hint: 'Keep notes about each project between sessions', kind: 'switch' },
  { path: 'outputStyle', label: 'Output style', hint: 'How replies are written', kind: 'text' },
  { path: 'language', label: 'Language', hint: 'The language of replies, such as japanese', kind: 'text' },
  { path: 'attribution', label: 'Credit in commits', hint: 'Name Claude in commits and pull requests', kind: 'switch', unset: 'on' },
  { path: 'includeGitInstructions', label: 'Git instructions', hint: 'Tell Claude how to write commits and pull requests', kind: 'switch', unset: 'on' },
  { path: 'cleanupPeriodDays', label: 'Keep sessions (days)', hint: 'Older transcripts are deleted from this computer', kind: 'number', unset: '30', min: 1 },
  { path: 'autoUpdatesChannel', label: 'Updates', hint: 'Which releases Claude Code updates to', kind: 'choice', choices: [['latest', 'Latest'], ['stable', 'Stable']] },
];

/** The value at a field's path. Attribution hidden with empty texts reads as off. */
export function read(settings: Json, path: string): unknown {
  const v = path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Json)[k] : undefined), settings);
  if (path !== 'attribution' || typeof v !== 'object' || !v) return v;
  const { commit, pr } = v as Json;
  return commit === '' && pr === '' ? false : 'custom';
}

/** Where Claude compacts a chat before its window is full: the size picked for the chat, else
 *  the one in settings.json. Null when it uses the whole window or does not compact. */
export function compactsAt(settings: Json, picked: number | null | undefined, window: number): number | null {
  const at = picked ?? settings.autoCompactWindow;
  return settings.autoCompactEnabled !== false && typeof at === 'number' && at < window ? at : null;
}

/** A copy with the value set, or with the key removed when it is undefined. The rest of the
 *  file, and the order of its keys, stays. */
export function write(settings: Json, path: string, value: unknown): Json {
  const [head, ...rest] = path.split('.');
  // The form older CLIs read too.
  if (path === 'attribution') value = value === false ? { commit: '', pr: '' } : undefined;
  const had = settings[head];
  const next = rest.length ? write(had && typeof had === 'object' ? (had as Json) : {}, rest.join('.'), value) : value;
  const out = { ...settings, [head]: next };
  if (next === undefined || (rest.length && !Object.keys(next as Json).length)) delete out[head];
  return out;
}

/** The file's text after a change, indented as it was. Throws when it is not a JSON object. */
export function edited(text: string, path: string, value: unknown): string {
  const settings = JSON.parse(text.trim() || '{}');
  if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) throw new Error('settings.json does not hold an object');
  const indent = /^\{\r?\n([ \t]+)/.exec(text)?.[1] ?? '  ';
  const out = JSON.stringify(write(settings, path, value), null, indent) + '\n';
  return text.includes('\r\n') ? out.replaceAll('\n', '\r\n') : out;
}
