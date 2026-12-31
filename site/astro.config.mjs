import { defineConfig } from 'astro/config';
import svelte from '@astrojs/svelte';

export default defineConfig({
  site: 'https://arghya2801.github.io',
  base: '/agent-terminal-control',
  integrations: [svelte()],
  vite: {
    // The demo imports components from the app's src/, which must use this folder's Svelte.
    resolve: { dedupe: ['svelte'] },
    server: { fs: { allow: ['..'] } },
  },
});
