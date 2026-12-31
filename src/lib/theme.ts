/**
 * Themes: one palette drives the terminal and the app chrome.
 *
 * A theme file is the shape Windows Terminal and VS Code terminal themes already use — 16
 * ANSI colours plus foreground, background, cursor and selection — so an existing port can
 * be pasted in without editing. Everything the chrome needs beyond those (panel surfaces,
 * borders, dimmed text) is mixed from the palette rather than named in the file, because
 * no published palette carries them. That mixing is what lets a light theme work: mixing
 * the background *towards* the foreground lifts a dark surface and darkens a light one.
 */

/** The 16 ANSI names, in the order a palette file lists them. */
export const ANSI = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const;

export type AnsiName = (typeof ANSI)[number];

export interface Palette extends Record<AnsiName, string> {
  name: string;
  background: string;
  foreground: string;
  cursor: string;
  selection: string;
  /** CSS variables set after the mixed ones, e.g. `{"--bg-surface": "#1e1e2e"}`. */
  ui?: Record<string, string>;
}

/** A theme's `ui` block: `--name` keys with values that cannot break out of a declaration. */
export function parseUi(raw: unknown): Record<string, string> | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const ui = Object.fromEntries(
    Object.entries(raw).filter(([k, v]) => /^--[\w-]+$/.test(k) && typeof v === 'string' && !/[;{}<>]/.test(v)),
  ) as Record<string, string>;
  return Object.keys(ui).length ? ui : undefined;
}

/** The theme editor's first screen: what each colour is seen as, and the palette entries it sets. */
export const SIMPLE: { label: string; hint: string; keys: (AnsiName | 'background' | 'foreground' | 'cursor' | 'selection')[] }[] = [
  { label: 'Background', hint: 'The terminal and chat; panels and borders are mixed from it', keys: ['background'] },
  { label: 'Text', hint: 'All text; dimmed text is mixed from it', keys: ['foreground', 'cursor'] },
  { label: 'Accent', hint: 'Buttons, links, and agents that finished', keys: ['brightBlue', 'blue'] },
  { label: 'Selection', hint: 'Selected text and rows', keys: ['selection'] },
  { label: 'Working', hint: 'Working agents and warnings', keys: ['brightYellow', 'yellow'] },
  { label: 'Good', hint: 'Added lines and success', keys: ['brightGreen', 'green'] },
  { label: 'Bad', hint: 'Removed lines and errors', keys: ['brightRed', 'red'] },
  { label: 'Asking', hint: 'Agents with a question', keys: ['brightMagenta', 'magenta'] },
];

/** The palette with one of `SIMPLE`'s colours changed. Interface overrides that would hide the
 *  change go: an imported theme sets its own accent, and picking another must show. */
export function pickSimple(p: Palette, keys: (typeof SIMPLE)[number]['keys'], value: string): Palette {
  const next: Palette = { ...p, ...Object.fromEntries(keys.map((k) => [k, value])) };
  const before = cssVariables({ ...p, ui: undefined });
  const after = cssVariables({ ...next, ui: undefined });
  next.ui = Object.fromEntries(Object.entries(p.ui ?? {}).filter(([k]) => before[k] === after[k]));
  return next;
}

/** What the interface's CSS variables colour, for the theme editor. */
export const UI_LABELS: Record<string, string> = {
  '--bg': 'Background', '--fg': 'Text', '--bg-chrome': 'Sidebar and header', '--bg-surface': 'Cards and buttons', '--bg-hover': 'Hovered rows',
  '--border': 'Borders', '--fg-bright': 'Headings', '--fg-dim': 'Secondary text', '--fg-faint': 'Hints', '--accent': 'Accent', '--accent-strong': 'Accent, stronger',
  '--on-accent': 'Text on accent', '--danger': 'Errors', '--danger-strong': 'Errors, stronger', '--warn': 'Working and warnings', '--ok': 'Success', '--info': 'Questions',
  '--selection': 'Selection', '--on-selection': 'Selected text', '--claude': 'Claude logo', '--codex': 'Codex logo', '--opencode': 'OpenCode logo', '--chart-1': 'Chart 1', '--chart-2': 'Chart 2',
  '--chart-3': 'Chart 3', '--chart-4': 'Chart 4', '--chart-5': 'Chart 5', '--shadow-pop': 'Shadow of menus', '--ui-font': 'App font',
};

/** "Dracula copy", "Dracula copy 2": a name no theme has yet. */
export function copyName(name: string, taken: string[]): string {
  const base = `${name.replace(/ copy(?: \d+)?$/, '')} copy`;
  const has = (n: string) => taken.some((t) => t.toLowerCase() === n.toLowerCase());
  for (let i = 1; ; i++) {
    const n = i === 1 ? base : `${base} ${i}`;
    if (!has(n)) return n;
  }
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * Read a theme file. Returns null rather than throwing: a malformed file in the user's
 * `themes/` folder must not take the app's theme list down with it.
 *
 * Tolerates the spellings the two ecosystems disagree on — Windows Terminal writes
 * `cursorColor` and `purple`, VS Code writes `terminal.ansiMagenta` — and requires only
 * background and foreground, since a palette missing an ANSI slot is still usable.
 */
export function parsePalette(raw: unknown, fallbackName = ''): Palette | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;

  const pick = (...keys: string[]): string | null => {
    for (const k of keys) {
      const v = o[k] ?? o[`terminal.ansi${k[0].toUpperCase()}${k.slice(1)}`];
      if (typeof v === 'string' && HEX.test(v.trim())) return v.trim().toLowerCase();
    }
    return null;
  };

  const background = pick('background');
  const foreground = pick('foreground');
  if (!background || !foreground) return null;

  const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim() : fallbackName;
  if (!name) return null;

  const colours = {} as Record<AnsiName, string>;
  for (const key of ANSI) {
    // `purple` is Windows Terminal's name for magenta. A missing slot falls back to the
    // foreground, which is visible in every palette, rather than to black.
    const alt = key === 'magenta' ? 'purple' : key === 'brightMagenta' ? 'brightPurple' : key;
    colours[key] = pick(key, alt) ?? foreground;
  }

  return {
    ...colours,
    name,
    background,
    foreground,
    cursor: pick('cursor', 'cursorColor') ?? foreground,
    selection: pick('selection', 'selectionBackground') ?? colours.brightBlack,
    ...(parseUi(o.ui) ? { ui: parseUi(o.ui) } : {}),
  };
}

/**
 * The CSS custom properties the chrome reads. Surfaces and dimmed text are mixed from the
 * palette with `color-mix`, which WebView2 supports natively, so a theme file never has to
 * describe the app's own furniture.
 */
export function cssVariables(p: Palette): Record<string, string> {
  const lift = (pct: number) => `color-mix(in srgb, ${p.background} ${pct}%, ${p.foreground})`;
  const dim = (pct: number) => `color-mix(in srgb, ${p.foreground} ${pct}%, ${p.background})`;
  const light = isLight(p);

  return {
    '--bg': p.background,
    '--fg': dim(88),
    // Chrome sits just off the terminal's background, panels one step further.
    '--bg-chrome': lift(94),
    '--bg-surface': lift(88),
    '--bg-hover': lift(82),
    '--border': lift(78),
    '--fg-bright': p.foreground,
    // Light palettes put their foreground closer to the background, so muted text needs
    // more of it; it stays under --fg so the answer still steps up to --fg-bright.
    '--fg-dim': dim(light ? 86 : 62),
    '--fg-faint': dim(light ? 84 : 55),
    '--accent': p.brightBlue,
    '--accent-strong': p.blue,
    // Text over an accent or danger fill.
    '--on-accent': onAccent(p),
    '--danger': p.brightRed,
    '--danger-strong': p.red,
    '--warn': p.brightYellow,
    '--ok': p.brightGreen,
    '--info': p.brightMagenta,
    '--selection': p.selection,
    '--on-selection': onSelection(p),
    ...p.ui,
  };
}

/**
 * Whether a palette reads as light. Relative luminance of the background, the usual
 * WCAG formula, so `color-scheme` and any future contrast decision agree on one answer.
 */
export function isLight(p: Palette): boolean {
  return luminance(p.background) > 0.4;
}

/** Text over the accent fill: the background when it passes 4.5:1, else white or black.
 *  A light palette's `brightWhite` can be a grey that fails on blue. */
const onAccent = (p: Palette) => readableOn(p.brightBlue, p.background);

/** Selected text: the foreground when it passes 4.5:1 on the selection, else white or
 *  black. Many themes pick a selection close to their foreground (#277). */
export const onSelection = (p: Palette) => readableOn(p.selection, p.foreground);

function readableOn(fill: string, preferred: string): string {
  const ratio = (c: string) => {
    const [a, b] = [luminance(c), luminance(fill)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  };
  if (ratio(preferred) >= 4.5) return preferred;
  return ratio('#ffffff') >= ratio('#000000') ? '#ffffff' : '#000000';
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function rgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) || 0) as [number, number, number];
}

/** Write the palette onto the document, replacing whatever theme was applied before. */
let extra: string[] = [];
export function applyPalette(p: Palette, root: HTMLElement) {
  // A previous theme's `ui` block may have set variables this one does not.
  for (const name of extra) root.style.removeProperty(name);
  extra = Object.keys(p.ui ?? {});
  for (const [name, value] of Object.entries(cssVariables(p))) {
    root.style.setProperty(name, value);
  }
  // Inherited, so every native control — date pickers, number spinners, scrollbars —
  // follows a light theme instead of staying dark against it.
  root.style.colorScheme = isLight(p) ? 'light' : 'dark';
}
