import { parsePalette, type Palette } from '../../src/lib/theme';
import mocha from '../../src/themes/catppuccin-mocha.json';

const files = import.meta.glob<Record<string, unknown>>('../../src/themes/*.json', { eager: true, import: 'default' });

/** The site's own palette: Catppuccin Mocha's colours on a ground halfway to ATC Dark. */
export const siteTheme = parsePalette({ ...mocha, name: 'ATC Mocha', background: '#13151d', brightPurple: '#cba6f7', selectionBackground: '#33405c' })!;

export const appThemes = Object.values(files)
  .map((raw) => parsePalette(raw))
  .filter((p): p is Palette => !!p)
  .sort((a, b) => a.name.localeCompare(b.name));

export const repo = 'https://github.com/arghya2801/agent-terminal-control';
export const home = `${import.meta.env.BASE_URL.replace(/\/$/, '')}/`;
