import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { HTML_CAP } from './events.ts';
import type { AgentEvent, ToolAnswer } from './protocol.ts';

/** What ATC adds to the agents' own tools (#348, #349), the same for Claude and Codex.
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
] satisfies { name: string; description: string; shape: z.ZodRawShape; always?: boolean }[];

const PREFIX = 'mcp__atc__';
/** Claude names MCP tools by their server; ATC's own go by their name alone. */
export const bareName = (tool: string) => (tool.startsWith(PREFIX) ? tool.slice(PREFIX.length) : tool);
export const ALLOWED = TOOLS.map((t) => PREFIX + t.name);

/** `dynamicTools` for a new Codex thread, which keeps them when it resumes. */
export const codexTools = () =>
  TOOLS.map((t) => {
    const { $schema: _, ...inputSchema } = z.toJSONSchema(z.object(t.shape));
    return { type: 'function', name: t.name, description: t.description, inputSchema };
  });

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
          { annotations: { readOnlyHint: true }, alwaysLoad: 'always' in t },
        ),
      ),
    });
  }
}
