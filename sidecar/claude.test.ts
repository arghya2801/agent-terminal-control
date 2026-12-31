import { afterEach, expect, it, vi } from 'vitest';

/** A stand-in for Claude Code: what it says next. */
const fake = vi.hoisted(() => ({ push: (_: object) => {} }));
vi.mock('@anthropic-ai/claude-agent-sdk', async (real) => ({
  ...(await real<object>()),
  query: () => {
    const queue: object[] = [];
    let wake = () => {};
    fake.push = (m) => (queue.push(m), wake());
    return {
      initializationResult: async () => ({ commands: [], models: [] }),
      rewindFiles: async () => ({ canRewind: true }),
      close: () => {},
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (queue.length) yield queue.shift();
          await new Promise<void>((r) => (wake = r));
        }
      },
    };
  },
}));

const { Claude, networkNames } = await import('./claude.ts');

const tick = () => new Promise((r) => setTimeout(r, 0));
const say = async (m: object) => (fake.push({ parent_tool_use_id: null, uuid: crypto.randomUUID(), ...m }), await tick());
const failed = (text: string, model = '<synthetic>') => say({ type: 'assistant', error: 'authentication_failed', request_id: 'req_1', message: { id: 'm', model, content: [{ type: 'text', text }] } });

afterEach(() => vi.restoreAllMocks());

it('logs what an API error needs to be found, and nothing of the chat', async () => {
  const lines: string[] = [];
  const events: any[] = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => (lines.push(String(s)), true));
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => (events.push(JSON.parse(String(s)).ev), true));
  const last = () => lines.filter((l) => l.includes('API ')).at(-1)!;
  const chat = new Claude('t', { cwd: 'C:/app', exe: 'claude', args: [] });
  const image = (kb: number) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD'.repeat((kb * 1024) / 3) } });

  await say({ type: 'system', subtype: 'init', session_id: 's', model: 'opus', permissionMode: 'default', claude_code_version: '9.9.9' });
  expect(lines.join('')).toContain('Claude Code 9.9.9');

  chat.send('my private prompt');
  const prompt = events.findLast((e) => e.item?.kind === 'user').item.id;
  await say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: [image(300)] }] } });
  await say({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, error_status: 403, error: 'unknown' });
  expect(last()).toContain('"status":403');

  await failed('API Error: 403 blocked by http://me:secret@proxy.local/');
  expect(last()).toContain('"text":"API Error: 403 blocked by http://proxy.local/"');
  expect(last()).toContain('"request":"req_1"');
  expect(last()).toContain('"imagesKB":[300]');

  await chat.rewind(prompt);
  await failed('a private reply', 'opus');
  expect(last()).toContain('"imagesKB":[]');
  expect(lines.join('')).not.toMatch(/private|secret|QUJD/);
});

it('names the network variables without their values', () => {
  expect(networkNames({ HTTPS_PROXY: 'http://me:secret@proxy', NODE_EXTRA_CA_CERTS: 'x.pem', NODE_USE_SYSTEM_CA: '1', NO_PROXY: '', PATH: 'C:/' })).toEqual(['HTTPS_PROXY', 'NODE_EXTRA_CA_CERTS', 'NODE_USE_SYSTEM_CA']);
});
