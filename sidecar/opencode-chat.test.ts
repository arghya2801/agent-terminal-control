import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentEvent } from './protocol.ts';

/** A stand-in for OpenCode's server: what it answers, the calls it got, and its event stream. */
const fake = vi.hoisted(() => ({ api: {} as any, up: true, calls: [] as [string, any][], push: (_: any) => {}, end: () => {} }));
vi.mock('@opencode/client', () => ({ OpenCode: { make: () => fake.api } }));
vi.mock('@opencode/client/service', () => ({ Service: { discover: async () => (fake.up ? { url: 'http://127.0.0.1:1' } : undefined), headers: () => ({}) } }));

const { OpenCodeChat } = await import('./opencode.ts');

const said: AgentEvent[] = [];
const requests = () => said.flatMap((e) => (e.t === 'request' ? [e.request] : []));
const items = () => said.flatMap((e) => (e.t === 'item' ? [e.item] : []));
const got = (name: string) => fake.calls.filter(([n]) => n === name).map(([, a]) => a);
const chats: InstanceType<typeof OpenCodeChat>[] = [];
const open = (o: object = {}) => (chats.push(new OpenCodeChat('t', { cwd: 'C:/app', exe: 'opencode', args: [], ...o })), chats.at(-1)!);
const ready = () => vi.waitFor(() => expect(said.some((e) => e.t === 'ready')).toBe(true));
const event = async (type: string, data: object) => (fake.push({ type, data }), await new Promise((r) => setTimeout(r, 0)));

let messages: any[] = [];
let active: Record<string, object> = {};
let model: object | undefined;

beforeEach(() => {
  said.length = fake.calls.length = 0;
  messages = [];
  active = {};
  model = undefined;
  fake.up = true;
  const call = (name: string, answer: (a: any) => unknown = () => ({})) => async (a: any) => (fake.calls.push([name, a]), answer(a));
  const none = async () => ({ data: [] });
  fake.api = {
    event: {
      subscribe: async function* ({ signal }: { signal: AbortSignal }) {
        const queue: any[] = [{ type: 'server.connected' }];
        let wake = () => {};
        let on = true;
        fake.push = (e) => (queue.push(e), wake());
        fake.end = () => ((on = false), wake());
        signal.addEventListener('abort', fake.end);
        while (on) {
          while (queue.length) yield queue.shift();
          if (on) await new Promise<void>((r) => (wake = r));
        }
      },
    },
    model: { list: async () => ({ data: [{ providerID: 'p', id: 'm', name: 'M', enabled: true, variants: [{ id: 'high' }] }] }), default: async () => ({ data: { providerID: 'p', id: 'm' } }) },
    agent: { list: async () => ({ data: [{ id: 'build', mode: 'primary' }] }) },
    command: { list: none },
    skill: { list: none },
    permission: { list: none, reply: call('permission') },
    message: { list: async () => ({ data: messages }) },
    session: {
      create: call('create', () => ({ id: 'ses_1' })),
      get: async () => ({ id: 'ses_1', model }),
      list: none,
      active: async () => ({ data: active }),
      prompt: call('prompt'),
      command: call('command'),
      interrupt: call('interrupt'),
      form: { list: none, reply: call('form') },
    },
    experimental: { session: { contextUsage: async () => ({ window: {} }) } },
  };
  vi.spyOn(process.stdout, 'write').mockImplementation((line) => (said.push(JSON.parse(String(line)).ev), true));
});
afterEach(async () => {
  vi.useRealTimers();
  for (const c of chats.splice(0)) await c.close();
  await new Promise((r) => setTimeout(r, 0));
  vi.restoreAllMocks();
});

it('ends, and closes quietly, when the server stopped during a turn and stays away', async () => {
  const chat = open();
  await ready();
  chat.send('hi');
  await vi.waitFor(() => expect(got('prompt')).toHaveLength(1));
  await event('session.execution.started', { sessionID: 'ses_1' });
  vi.useFakeTimers();
  fake.up = false;
  fake.end();
  await vi.advanceTimersByTimeAsync(1000);
  chat.send('still there?');
  expect(said.some((e) => e.t === 'exit')).toBe(false);
  await vi.advanceTimersByTimeAsync(20_000);
  vi.useRealTimers();
  // What waited for the server is marked, not lost.
  expect(items().at(-1)).toMatchObject({ text: 'still there?', error: true, turn: '' });
  expect(said.at(-1)).toMatchObject({ t: 'exit', message: "OpenCode's server stopped" });
  await expect(chat.close()).resolves.toBeUndefined();
});

it('loads the chat again once a server that restarted is back, and then sends what waited', async () => {
  const chat = open();
  await ready();
  chat.send('hi');
  await vi.waitFor(() => expect(got('prompt')).toHaveLength(1));
  await event('session.execution.started', { sessionID: 'ses_1' });
  await event('form.created', { sessionID: 'ses_1', form: { id: 'f1', sessionID: 'ses_1', title: 'Go?', fields: [] } });
  messages = [{ type: 'user', id: 'm1', text: 'hi', time: { created: 1 } }];
  said.length = 0;
  fake.end();
  await vi.waitFor(() => expect(said.some((e) => e.t === 'resolved')).toBe(true));
  chat.send('go on');
  await vi.waitFor(() => expect(got('prompt')).toHaveLength(2));
  // The history comes first: it would take the message away again.
  expect(said.map((e) => e.t).filter((t) => /^(resolved|clear|history|item)$/.test(t))).toEqual(['resolved', 'clear', 'history', 'item']);
  await event('session.text.ended', { sessionID: 'ses_1', assistantMessageID: 'm9', ordinal: 0, text: 'done' });
  expect(items().at(-1)).toMatchObject({ text: 'done' });
  expect(said.some((e) => e.t === 'exit')).toBe(false);
});

it('gives a chat that opens as the last one closes a server that listens', async () => {
  const first = open();
  await ready();
  said.length = 0;
  const second = open();
  await first.close();
  await ready();
  second.send('hi');
  await vi.waitFor(() => expect(got('prompt')).toHaveLength(1));
  await event('session.execution.started', { sessionID: 'ses_1' });
  await event('session.text.ended', { sessionID: 'ses_1', assistantMessageID: 'm1', ordinal: 0, text: 'here' });
  expect(items().at(-1)).toMatchObject({ text: 'here' });
});

it('marks a message the server refused', async () => {
  fake.api.session.prompt = async () => Promise.reject(new Error('no'));
  const chat = open();
  await ready();
  chat.send('hi');
  await vi.waitFor(() => expect(items().at(-1)).toMatchObject({ text: 'hi', error: true, turn: '' }));
  expect(items()[0].id).toBe(items().at(-1)!.id);
});

it('gives each of two slash commands its own message', async () => {
  fake.api.command.list = async () => ({ data: [{ name: 'one' }, { name: 'two' }] });
  const chat = open({ resume: 'ses_1' });
  await ready();
  chat.send('/one a');
  chat.send('/two b');
  await vi.waitFor(() => expect(got('command')).toHaveLength(2));
  const [one, two] = items().map((i) => i.id);
  for (const id of ['m1', 'm2']) await event('session.inbox.enqueued', { sessionID: 'ses_1', inboxID: id, item: { type: 'user', payload: { text: 'long prompt' } } });
  expect(items().slice(2)).toMatchObject([{ id: one, text: '/one a', turn: 'm1' }, { id: two, text: '/two b', turn: 'm2' }]);
});

it('shows a turn that ended while the chat was loading once', async () => {
  let loaded = () => {};
  messages = [{ type: 'user', id: 'm1', text: 'hi', time: { created: 1 } }, { type: 'idle', id: 'm2', outcome: 'succeeded', time: { created: 2 } }];
  fake.api.message.list = () => new Promise((r) => (loaded = () => r({ data: messages })));
  open({ resume: 'ses_1' });
  await vi.waitFor(() => expect(loaded.length + Number(said.length)).toBe(0));
  await new Promise((r) => setTimeout(r, 5));
  await event('session.execution.succeeded', { sessionID: 'ses_1' });
  loaded();
  await ready();
  const all = said.flatMap((e) => (e.t === 'history' ? e.events : [e])).flatMap((e) => (e.t === 'item' && e.item.kind === 'turn' ? [e.item.id] : []));
  expect(all).toEqual(['m2']);
});

it("offers ATC's tools again only once taking them away is done", async () => {
  const order: string[] = [];
  let removed = () => {};
  fake.api.experimental.mcp = {
    add: async () => void order.push('add'),
    remove: () => new Promise<void>((r) => (removed = () => (order.push('removed'), r()))),
  };
  const first = open({ tools: true });
  await ready();
  await first.close();
  said.length = 0;
  open({ tools: true });
  await new Promise((r) => setTimeout(r, 20));
  expect(order).toEqual(['add']);
  removed();
  await ready();
  expect(order).toEqual(['add', 'removed', 'add']);
});

it('sends an effort with the default model, and leaves the model to OpenCode without one', async () => {
  const chat = open({ effort: 'high' });
  await ready();
  chat.send('hi');
  await vi.waitFor(() => expect(got('create')[0].model).toEqual({ providerID: 'p', id: 'm', variant: 'high' }));
  await chat.close();
  said.length = fake.calls.length = 0;
  const plain = open();
  await ready();
  plain.send('hi');
  await vi.waitFor(() => expect(got('create')).toHaveLength(1));
  expect(got('create')[0].model).toBeUndefined();
});

it("shows a resumed session's own effort, not the one from settings", async () => {
  model = { providerID: 'p', id: 'm', variant: 'default' };
  open({ resume: 'ses_1', effort: 'high' });
  await ready();
  expect(said.find((e) => e.t === 'ready')).toMatchObject({ model: 'p/m', effort: null });
});

it('finishes a tool that already ran when the chat was opened', async () => {
  messages = [{ type: 'assistant', id: 'm1', time: { created: 1 }, content: [{ type: 'tool', id: 'c1', name: 'shell', state: { status: 'running', input: { command: 'make' } } }] }];
  active = { ses_1: {} };
  open({ resume: 'ses_1' });
  await ready();
  await event('session.tool.success', { sessionID: 'ses_1', assistantMessageID: 'm1', id: 'c1', content: 'built' });
  expect(items().at(-1)).toMatchObject({ id: 'm1:c1', input: 'make', output: 'built', done: true });
});

it("shows what a subagent asks to do, also once its parent's turn is over", async () => {
  open({ resume: 'ses_1' });
  await ready();
  await event('session.created', { sessionID: 'ses_kid', parentID: 'ses_1', title: 'Look' });
  await event('session.tool.input.started', { sessionID: 'ses_kid', assistantMessageID: 'k1', id: 'c1', name: 'edit' });
  await event('session.tool.called', { sessionID: 'ses_kid', assistantMessageID: 'k1', id: 'c1', input: { path: 'a.ts', oldString: 'one', newString: 'two' } });
  await event('session.execution.succeeded', { sessionID: 'ses_1' });
  await event('permission.asked', { sessionID: 'ses_kid', id: 'p1', action: 'edit', resources: ['a.ts'], source: { messageID: 'k1', id: 'c1' } });
  expect(requests()[0]).toMatchObject({ tool: 'Edit', input: 'a.ts', body: '-one\n+two' });
});

it('holds a message back until the history is in, which would hide it', async () => {
  let loaded = () => {};
  fake.api.message.list = () => new Promise((r) => (loaded = () => r({ data: [] })));
  const chat = open({ resume: 'ses_1' });
  await vi.waitFor(() => expect(loaded.length).toBe(0));
  await new Promise((r) => setTimeout(r, 5));
  chat.send('hi');
  expect(items()).toEqual([]);
  loaded();
  await vi.waitFor(() => expect(got('prompt')).toHaveLength(1));
  expect(said.findIndex((e) => e.t === 'session')).toBeLessThan(said.findIndex((e) => e.t === 'item'));
});

it('leaves a message unsent when Stop comes before the server is there', async () => {
  let up = () => {};
  const waits = new Promise<void>((r) => (up = r));
  const get = fake.api.session.get;
  fake.api.session.get = async (a: any) => (await waits, get(a));
  const chat = open({ resume: 'ses_1' });
  chat.send('hi');
  chat.interrupt();
  expect(items()).toMatchObject([{ text: 'hi', error: true }]);
  up();
  await ready();
  await new Promise((r) => setTimeout(r, 0));
  expect(got('prompt')).toHaveLength(0);
});

it('does not stop a later turn when Stop is pressed with nothing running', async () => {
  const chat = open({ resume: 'ses_1' });
  await ready();
  chat.interrupt();
  await event('session.execution.started', { sessionID: 'ses_1' });
  expect(got('interrupt')).toHaveLength(0);
});

it('rewinds to a command after the chat was read again', async () => {
  fake.api.command.list = async () => ({ data: [{ name: 'fix' }] });
  const chat = open({ resume: 'ses_1' });
  await ready();
  chat.send('/fix it');
  await vi.waitFor(() => expect(got('command')).toHaveLength(1));
  const item = { type: 'user', payload: { text: 'Fix it' } };
  await event('session.inbox.enqueued', { sessionID: 'ses_1', inboxID: 'msg_1', item });
  const staged = () => event('session.revert.staged', { sessionID: 'ses_1', revert: { messageID: 'msg_1' } });
  await staged();
  messages = [{ id: 'msg_1', type: 'user', text: 'Fix it', time: { created: 1 } }];
  await event('session.revert.cleared', { sessionID: 'ses_1' });
  await vi.waitFor(() => expect(said.some((e) => e.t === 'history')).toBe(true));
  await staged();
  expect(said.findLast((e) => e.t === 'rewound')).toMatchObject({ to: 'msg_1' });
});

it('keeps a question open when the typed answer does not fit it', async () => {
  const chat = open({ resume: 'ses_1' });
  await ready();
  await event('form.created', { sessionID: 'ses_1', form: { id: 'f1', sessionID: 'ses_1', title: 'Go?', fields: [{ key: 'a', type: 'boolean' }] } });
  chat.answer('f1', { allow: true, answers: { a: ['not sure'] } });
  await vi.waitFor(() => expect(said.some((e) => e.t === 'error')).toBe(true));
  expect([got('form'), said.some((e) => e.t === 'resolved')]).toEqual([[], false]);
  chat.answer('f1', { allow: true, answers: { a: ['no'] } });
  await vi.waitFor(() => expect(got('form')[0]).toMatchObject({ answer: { a: false } }));
});
