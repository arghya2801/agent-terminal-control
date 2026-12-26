import { expect, it } from 'vitest';
import { apply, emptyState } from './apply';
import { fromAgent, fromTab } from './sender';

const report = `Another Claude session sent a message:
<agent-message from="a80b8e936da8d699f">
[Subagent hand-back] The text below is the final report of a subagent. The report follows:
  Two bugs:

  - one
    nested
  </agent-message>
  the end
</agent-message>

That "other Claude session" is an agent working inside this same session.`;

it('tells what an agent said from what the user said', () => {
  expect(fromAgent(report)).toEqual({ from: 'Report from a subagent', text: 'Two bugs:\n\n- one\n  nested\n</agent-message>\nthe end' });
  expect(fromAgent('Another Claude session sent a message:\n<agent-message from="x">\nhello\n</agent-message>\n\nThat')).toEqual({ from: 'From another agent', text: 'hello' });
  expect(fromAgent('The coordinator sent a message while you were working:\nCheck a.\n\nThen b.\n\nAddress this before completing your current task.')).toEqual({ from: 'From the agent that started this one', text: 'Check a.\n\nThen b.' });
  expect(fromAgent(fromTab('Fix "it"', 'Do this.\nAnd that.'))).toEqual({ from: 'From "Fix "it""', text: 'Do this.\nAnd that.' });
  for (const mine of ['fix the bug', 'It said:\nAnother Claude session sent a message:', '[From the agent in the ATC tab "x"] is a prefix', '']) expect(fromAgent(mine)).toBeNull();
});

it('keeps an agent message apart from prompts, live and in history', () => {
  const s = emptyState();
  const item = { id: 'u1', kind: 'user' as const, text: report };
  apply(s, { t: 'item', item }, 5);
  apply(s, { t: 'item', item: { ...item, turn: 't' } }, 6);
  apply(s, { t: 'history', events: [{ t: 'item', item: { id: 'u2', kind: 'user', text: 'mine' } }, { t: 'item', item: { ...item, id: 'u3' } }] });
  expect(s.items.map((i) => [i.id, i.kind, i.from])).toEqual([['u1', 'message', 'Report from a subagent'], ['u2', 'user', undefined], ['u3', 'message', 'Report from a subagent']]);
  expect(s.items[0].text).toMatch(/^Two bugs/);
});
