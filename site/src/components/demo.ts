import type { IconName } from '../../../src/lib/Icon.svelte';

export type Provider = 'claude' | 'codex';
export type Item =
  | { kind: 'you' | 'say'; text: string }
  | { kind: 'end'; secs: number; cost?: string }
  | { kind: 'tool'; icon: IconName; verb: string; target: string; meta?: string; add?: number; del?: number; body?: string; open?: boolean };

export interface Thread {
  key: string;
  provider: Provider | null;
  title: string;
  project: string;
  branch: string;
  mark: 'blocked' | 'attention' | 'idle' | 'working' | 'open';
  /** Seconds; the page opens at 0. */
  since: number;
  model?: string;
  cost?: number;
  files?: [count: number, add: number, del: number];
  fill?: number;
  ask?: string;
  queued?: string;
  plan?: string[];
  planDone?: number;
  /** Bytes of output per 10 s, as the app's sparkline takes them. */
  output: number[];
  items: Item[];
}

export const NOTHING_RAN = 'This is a demo on a web page, so nothing ran. In ATC, your message goes to the real CLI, with your own login and settings.';

/** 30 bars of made-up output, the same on the server and in the browser. */
export const bars = (seed: number, quietAfter = 30) =>
  Array.from({ length: 30 }, (_, i) => (i < quietAfter && (i * seed) % 7 > 1 ? 500 + ((i * i * seed * 97) % 3600) : 0));

const session = (key: string, provider: Provider, title: string, project: string, branch: string, items: Item[]): Thread => ({
  key, provider, title, project, branch, items,
  mark: 'idle', since: 0, model: provider === 'codex' ? 'gpt-6.2-sol' : 'Opus 5.6', cost: 0.38, fill: 0.18, output: bars(3, 0),
});

/** Listed under Sessions, and opened by a click there. */
export const past: (Thread & { age: string })[] = [
  { age: '2h', ...session('images', 'codex', 'Compress product images', 'storefront', 'main', [
    { kind: 'you', text: 'The product page is slow. Can you shrink the images?' },
    { kind: 'tool', icon: 'terminal', verb: 'Ran', target: 'node scripts/images.mjs', meta: '41s' },
    { kind: 'say', text: 'Converted 212 images to WebP. The folder went from 184 MB to 39 MB.' },
    { kind: 'end', secs: 96 },
  ]) },
  { age: '3d', ...session('gift', 'claude', 'Add gift cards', 'storefront', 'feat/gift-cards', [
    { kind: 'you', text: 'Add gift cards to checkout.' },
    { kind: 'tool', icon: 'pencil', verb: 'Edited', target: 'src/checkout/GiftCard.ts', add: 88, del: 0 },
    { kind: 'say', text: 'Gift cards work at checkout. Part of a balance can be used, and the rest stays on the card.' },
    { kind: 'end', secs: 412, cost: '$1.94' },
  ]) },
  { age: '1d', ...session('search', 'claude', 'Why is /search slow?', 'api-gateway', 'main', [
    { kind: 'you', text: 'Why does /search take two seconds?' },
    { kind: 'tool', icon: 'search', verb: 'Searched', target: 'func handleSearch', meta: '3 matches' },
    { kind: 'say', text: 'It runs one database query per result to load the author. Loading the authors in a single query should bring it under 100 ms.' },
    { kind: 'end', secs: 38, cost: '$0.21' },
  ]) },
];

export const start: Thread[] = [
  {
    key: 'checkout', provider: 'claude', title: 'Fix flaky checkout', project: 'storefront', branch: 'flaky-test', mark: 'blocked', since: -48,
    model: 'Opus 5.6', cost: 0.84, files: [1, 4, 2], fill: 0.31, output: bars(5, 25), ask: 'npm test -- checkout --repeat 20',
    items: [
      { kind: 'you', text: 'The checkout test fails about one run in ten. Find out why and fix it.' },
      { kind: 'tool', icon: 'file', verb: 'Read', target: 'tests/checkout.test.ts', meta: '142 lines' },
      { kind: 'tool', icon: 'search', verb: 'Searched', target: 'reserveStock', meta: '6 matches' },
      { kind: 'say', text: 'The test reads the stock count before the reservation has been saved. Most runs win that race. I made the test wait for the save.' },
      {
        kind: 'tool', icon: 'pencil', verb: 'Edited', target: 'tests/checkout.test.ts', add: 4, del: 2,
        body: "-  reserveStock(cart);\n-  expect(await stockOf('mug')).toBe(4);\n+  const saved = waitForEvent('stock:saved');\n+  reserveStock(cart);\n+  await saved;\n+  expect(await stockOf('mug')).toBe(4);",
      },
      { kind: 'say', text: "I'd like to run it 20 times to be sure." },
    ],
  },
  {
    key: 'limits', provider: 'codex', title: 'Add rate limits to the API', project: 'api-gateway', branch: 'rate-limits', mark: 'attention', since: -190,
    model: 'gpt-6.2-sol', cost: 0.52, files: [3, 97, 4], fill: 0.44, output: bars(4, 11),
    items: [
      { kind: 'you', text: 'Add a rate limit of 100 requests a minute per API key.' },
      { kind: 'tool', icon: 'pencil', verb: 'Edited', target: 'internal/limit/limit.go', add: 61, del: 0 },
      { kind: 'tool', icon: 'terminal', verb: 'Ran', target: 'go test ./...', meta: '8s', body: 'ok   gateway/internal/limit   0.412s\nok   gateway/internal/http    1.873s' },
      { kind: 'say', text: 'Done. A key over its limit gets a 429 with a Retry-After header. Tests pass. Should internal keys be exempt?' },
      { kind: 'end', secs: 143 },
    ],
  },
  {
    key: 'settings', provider: 'claude', title: 'Move settings to Svelte 5', project: 'dashboard', branch: 'svelte-5', mark: 'working', since: -372,
    model: 'Sonnet 5.6', cost: 1.17, files: [2, 74, 91], fill: 0.62, output: bars(9),
    plan: ['Read the old settings page', 'Move Settings.svelte to runes', 'Move ThemePicker.svelte to runes', 'Run the type check'], planDone: 2,
    items: [
      { kind: 'you', text: 'Move the settings page to Svelte 5 runes.' },
      { kind: 'tool', icon: 'file', verb: 'Read', target: 'src/settings/Settings.svelte', meta: '318 lines' },
      { kind: 'tool', icon: 'pencil', verb: 'Edited', target: 'src/settings/Settings.svelte', add: 74, del: 91 },
    ],
  },
  { key: 'shell', provider: null, title: 'PowerShell', project: 'storefront', branch: 'main', mark: 'open', since: -900, output: bars(2, 6), items: [] },
];
