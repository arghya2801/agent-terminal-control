import { expect, it } from 'vitest';
import { modelLogo } from './ModelIcon.svelte';

it("finds the maker's logo, and none for a model without one", () => {
  for (const m of ['deepseek-v4.1-flash-free', 'flint-v1.1-free', 'hy4-flash-free', 'mimo-v2.6-flash-free', 'muse-ember-1.1-free', 'nemotron-3.5-super-vl-free']) expect(modelLogo(`opencode/${m}`), m).toBeDefined();
  for (const m of ['opencode/big-pickle', 'opencode/iceman-free', 'openai/gpt-6.1-sol']) expect(modelLogo(m), m).toBeUndefined();
});
