import type { ChatItem } from '../../sidecar/protocol';
import { toolVerb } from './work';

/** A chat as Markdown: what was said, and each tool call as one line. */
export function markdownOf(title: string, agent: string, items: ChatItem[]): string {
  const out = [`# ${title}`];
  let by = '';
  const speak = (who: string) => {
    if (by !== who) out.push(`## ${who}`);
    by = who;
  };
  for (const i of items) {
    if (i.parent) continue;
    if (i.kind === 'user') {
      by = '';
      speak('You');
      const sent = [...(i.images ?? []).map(() => 'image'), ...(i.files ?? [])];
      out.push([i.text, sent.length ? `*Attached: ${sent.join(', ')}*` : ''].filter(Boolean).join('\n\n'));
    } else if (i.kind === 'message') {
      by = '';
      speak(i.from || 'Message');
      out.push(i.text ?? '');
    } else if (i.kind === 'assistant' && i.text) {
      speak(agent);
      out.push(i.text);
    } else if (i.kind === 'tool') {
      speak(agent);
      const input = (i.input ?? '').split('\n')[0];
      // Enough backticks that one inside the input can't end the code.
      const tick = '`'.repeat(Math.max(0, ...[...input.matchAll(/`+/g)].map((m) => m[0].length)) + 1);
      out.push(`> ${toolVerb(i.tool)}${input ? ` ${tick}${tick.length > 1 ? ` ${input} ` : input}${tick}` : ''}${i.error ? ' (failed)' : ''}`);
    } else if (i.kind === 'notice' && i.text) out.push(`*${i.text}*`);
  }
  return `${out.join('\n\n')}\n`;
}
