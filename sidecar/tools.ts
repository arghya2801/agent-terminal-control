import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { HTML_CAP } from './events.ts';
import type { AgentEvent, ToolAnswer } from './protocol.ts';

/** What ATC adds to the agents' own tools (#348, #349, #415, #416, #341), the same for every agent.
 *  Every session pays for a description in context, so they are short. */
const TOOLS = [
  {
    name: 'atc_info',
    description: 'About ATC, the app this chat runs in: version, settings and log paths, last log lines. For questions about ATC or a problem in it.',
    shape: {},
  },
  {
    name: 'show_html',
    description:
      'Draw a self-contained HTML page in the chat: a chart, diagram, table or small interactive view that says more than text would. ' +
      'Inline all CSS, JS and data; nothing loads from the web. Use the CSS variables --fg, --fg-dim, --bg, --surface, --border, --accent, --ok, --warn, --danger to match the theme. The user sees the page, so do not repeat it in text.',
    shape: { title: z.string().describe('A few words'), html: z.string().max(HTML_CAP) },
    always: true,
  },
  {
    name: 'atc_tabs',
    description: "List the tabs open in ATC, with each one's id, project, agent and state.",
    shape: {},
  },
  {
    name: 'atc_read',
    description: 'Read the last messages of another chat open in ATC.',
    shape: { tab: z.string().describe('Id from atc_tabs'), messages: z.number().int().min(1).max(50).optional().describe('Default 6') },
  },
  {
    name: 'atc_start',
    description: 'Start another agent in its own ATC tab, Claude, Codex or OpenCode, and give it a task. It knows nothing of this conversation. The user sees the tab. For work to hand to another provider or to run beside yours.',
    shape: {
      prompt: z.string().min(1),
      provider: z.enum(['claude', 'codex', 'opencode']).optional().describe('Default: yours'),
      project: z.string().optional().describe("Name or folder of a project in ATC. Default: this chat's folder"),
      model: z.string().optional(),
    },
    writes: true,
  },
  {
    name: 'atc_send',
    description: 'Send a message to another chat open in ATC. A working one gets it when it stops.',
    shape: { tab: z.string(), message: z.string().min(1) },
    writes: true,
  },
  {
    name: 'atc_wait',
    description: 'Wait until none of these chats is working, then get the state and last reply of each.',
    shape: { tabs: z.array(z.string()).min(1).max(10), minutes: z.number().min(0.1).max(60).optional().describe('Longest wait, default 10') },
  },
  {
    name: 'request_secret',
    description:
      'Get a token, password or key from the user. Call this instead of asking for one in the chat. The user enters it in a private card and you get the path of a file that holds it. Use the file inside commands; never print or read it.',
    shape: {
      name: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/).describe('Such as GITHUB_TOKEN'),
      reason: z.string().min(1).max(1000).describe('What it is for and which access it needs'),
    },
    always: true,
    writes: true,
  },
  {
    name: 'run_as_admin',
    description:
      'Run one Windows PowerShell command as administrator, when it needs rights you do not have. The user approves it in ATC and then in the Windows prompt. You get the exit code and output. It cannot read input, and stops being watched after 10 minutes.',
    shape: {
      command: z.string().min(1).max(8000),
      reason: z.string().min(1).max(1000).describe('Why it needs administrator rights'),
    },
    always: true,
    writes: true,
  },
] satisfies { name: string; description: string; shape: z.ZodRawShape; always?: boolean; writes?: boolean }[];

const PREFIX = 'mcp__atc__';
/** Claude and OpenCode name MCP tools by their server; ATC's own go by their name alone. */
export const bareName = (tool: string) => TOOLS.find((t) => tool === PREFIX + t.name || tool === `atc_${t.name}`)?.name ?? tool;
export const ALLOWED = TOOLS.map((t) => PREFIX + t.name);

const schemas = () =>
  TOOLS.map((t) => {
    const { $schema: _, ...inputSchema } = z.toJSONSchema(z.object(t.shape));
    return { name: t.name, description: t.description, inputSchema };
  });
/** `dynamicTools` for a new Codex thread, which keeps them when it resumes. */
export const codexTools = () => schemas().map((t) => ({ type: 'function', ...t }));

/** An MCP server on this computer, for OpenCode, whose server is a process of its own. It
 *  names the session in each call, and `find` gives that session's calls. */
export function serveTools(find: (session: string) => Calls | undefined): Promise<{ url: string; headers: Record<string, string>; close: () => void }> {
  const authorization = `Bearer ${randomUUID()}`;
  const answer = async (m: Record<string, any>) => {
    switch (m.method) {
      case 'initialize':
        return { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'atc', version: '1' } };
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: schemas() };
      case 'tools/call': {
        const calls = find(m.params?._meta?.['ai.opencode/sessionID'] ?? '');
        const a = calls ? await calls.run(m.params?.name, m.params?.arguments) : { text: 'This session is not open as a chat in ATC, so its tools do not work here.', error: true };
        return { content: [{ type: 'text', text: a.text }], isError: a.error };
      }
    }
  };
  const server = createServer((req, res) => {
    if (req.headers.authorization !== authorization) return void res.writeHead(401).end();
    if (req.method !== 'POST') return void res.writeHead(405).end();
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      let m: Record<string, any>;
      try {
        m = JSON.parse(body);
      } catch {
        return void res.writeHead(400).end();
      }
      if (m.id === undefined) return void res.writeHead(202).end();
      // A call can wait on the user for long; the comments keep the connection from timing out.
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const alive = setInterval(() => res.write(': waiting\n\n'), 20_000);
      res.on('close', () => clearInterval(alive));
      void answer(m).then((result) => {
        const said = result ? { result } : { error: { code: -32601, message: `ATC has no method ${m.method}` } };
        res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, ...said })}\n\n`);
      });
    });
  });
  return new Promise((done, fail) => {
    server.on('error', fail);
    server.listen(0, '127.0.0.1', () => done({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, headers: { authorization }, close: () => server.close() }));
  });
}

/** One session's calls. The page answers those that need it. */
export class Calls {
  private waiting = new Map<string, (a: ToolAnswer) => void>();
  private n = 0;
  private out: (ev: AgentEvent) => void;

  constructor(out: (ev: AgentEvent) => void) {
    this.out = out;
  }

  async run(name: string, args: unknown): Promise<ToolAnswer> {
    const t = TOOLS.find((x) => x.name === name);
    if (!t) return { text: `ATC has no tool ${name}`, error: true };
    const parsed = z.object(t.shape as z.ZodRawShape).safeParse(args ?? {});
    if (!parsed.success) return { text: z.prettifyError(parsed.error), error: true };
    // The call itself carries the page to the chat.
    if (name === 'show_html') return { text: 'Shown in the chat.' };
    const call = `c${++this.n}`;
    return new Promise((resolve) => {
      this.waiting.set(call, resolve);
      this.out({ t: 'call', call, tool: name, args: parsed.data });
    });
  }

  answer(call: string, a: ToolAnswer) {
    this.waiting.get(call)?.(a);
    this.waiting.delete(call);
  }

  /** A server for one query; it cannot connect twice. */
  claude() {
    return createSdkMcpServer({
      name: 'atc',
      tools: TOOLS.map((t) =>
        tool(
          t.name,
          t.description,
          t.shape as z.ZodRawShape,
          async (args) => {
            const a = await this.run(t.name, args);
            return { content: [{ type: 'text' as const, text: a.text }], isError: a.error };
          },
          { annotations: { readOnlyHint: !('writes' in t) }, alwaysLoad: 'always' in t },
        ),
      ),
    });
  }
}
