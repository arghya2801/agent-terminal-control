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

const { Claude, blocked403, networkNames } = await import('./claude.ts');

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

it('recognises a proxy 403, not other authentication errors', () => {
  expect(blocked403('authentication_failed', 403, '')).toBe(true);
  expect(blocked403('authentication_failed', null, 'API Error: 403 Your IT Admin has blocked this request.')).toBe(true);
  expect(blocked403('authentication_failed', 401, 'API Error: 401 invalid API key')).toBe(false);
  expect(blocked403('rate_limit', 403, 'API Error: 403')).toBe(false);
});

it('says the company network blocked a 403 and offers to rewind past the last image', async () => {
  const events: any[] = [];
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => (events.push(JSON.parse(String(s)).ev), true));
  const chat = new Claude('t', { cwd: 'C:/app', exe: 'claude', args: [] });
  chat.send('what is in this picture?', [{ mediaType: 'image/png', data: 'QUJD' }]);
  const prompt = events.findLast((e) => e.item?.kind === 'user').item.id;

  await say({ type: 'assistant', error: 'authentication_failed', api_error_status: 403, request_id: 'req_1', message: { id: 'm', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 403 Your IT Admin has blocked this request.' }] } });
  await say({ type: 'result', uuid: 'res', subtype: 'error_during_execution', errors: ['API Error: 403 Your IT Admin has blocked this request.'], num_turns: 0, total_cost_usd: 0 });

  const notices = events.filter((e) => e.t === 'item' && e.item.kind === 'notice').map((e) => e.item);
  expect(notices).toHaveLength(1);
  expect(notices[0].error).toBe(true);
  expect(notices[0].text).toContain('Your company network blocked this message');
  expect(notices[0].text).not.toMatch(/authentication_failed|API error/i);
  expect(notices[0].rewindTo).toBe(prompt);
});

it('rewinds to the prompt whose tool result had the image', async () => {
  const events: any[] = [];
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => (events.push(JSON.parse(String(s)).ev), true));
  const chat = new Claude('t', { cwd: 'C:/app', exe: 'claude', args: [] });
  chat.send('take a screenshot');
  const shot = events.findLast((e) => e.item?.kind === 'user').item.id;
  await say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }] }] } });
  chat.send('now explain it');
  const later = events.findLast((e) => e.item?.kind === 'user').item.id;

  await say({ type: 'assistant', error: 'authentication_failed', api_error_status: 403, request_id: 'req_1', message: { id: 'm', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 403 Blocked' }] } });
  const notice = events.findLast((e) => e.item?.kind === 'notice').item;
  expect(notice.rewindTo).toBe(shot);
  expect(notice.rewindTo).not.toBe(later);
});

it('suggests a new chat for a block after a compaction instead of rewinding past an image', async () => {
  const events: any[] = [];
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => (events.push(JSON.parse(String(s)).ev), true));
  const chat = new Claude('t', { cwd: 'C:/app', exe: 'claude', args: [] });
  chat.send('what is in this picture?', [{ mediaType: 'image/png', data: 'QUJD' }]);
  await say({ type: 'system', subtype: 'compact_boundary', uuid: 'c1' });
  await say({ type: 'assistant', error: 'authentication_failed', api_error_status: 403, request_id: 'req_1', message: { id: 'm', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 403 Blocked' }] } });

  const notice = events.findLast((e) => e.item?.kind === 'notice' && /company network/.test(e.item.text)).item;
  expect(notice.rewindTo).toBeUndefined();
  expect(notice.text).toContain("Rewind can't go back past a compaction, so start a new chat instead.");
});

it('leaves other authentication failures as authentication errors', async () => {
  const events: any[] = [];
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => (events.push(JSON.parse(String(s)).ev), true));
  const chat = new Claude('t', { cwd: 'C:/app', exe: 'claude', args: [] });
  chat.send('hello');
  await failed('API Error: 401 invalid x-api-key');

  const notices = events.filter((e) => e.t === 'item' && e.item.kind === 'notice').map((e) => e.item);
  expect(notices.map((i) => i.text)).toContain('API error: authentication_failed');
  expect(notices.some((i) => /company network/.test(i.text))).toBe(false);
});

it('names the network variables without their values', () => {
  expect(networkNames({ HTTPS_PROXY: 'http://me:secret@proxy', NODE_EXTRA_CA_CERTS: 'x.pem', NODE_USE_SYSTEM_CA: '1', NO_PROXY: '', PATH: 'C:/' })).toEqual(['HTTPS_PROXY', 'NODE_EXTRA_CA_CERTS', 'NODE_USE_SYSTEM_CA']);
});
