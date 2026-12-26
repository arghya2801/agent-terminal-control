/** Both CLIs hand an agent's message to the model as the user's. Only its wrapping tells them
 *  apart: Claude's history does not keep where a message came from (#442). */

/** How a message from another ATC tab starts. internal/core/index.go keeps it out of titles. */
export const fromTab = (tab: string, message: string) => `[From the agent in the ATC tab "${tab}"]\n\n${message}`;

/** Who sent `text` and what they said, or null when the user did. */
export function fromAgent(text: string): { from: string; text: string } | null {
  const tab = /^\[From the agent in the ATC tab "([^\n]*)"\]\n\n([\s\S]*)$/.exec(text);
  if (tab) return { from: `From "${tab[1]}"`, text: tab[2] };
  const peer = /^Another Claude session sent a message:\n<([\w-]+)[^\n]*>\n([\s\S]*?)\n<\/\1>/.exec(text);
  if (peer) {
    const report = /^\[Subagent hand-back\][^\n]*\n([\s\S]*)$/.exec(peer[2]);
    // The CLI indents every line of a report.
    return report ? { from: 'Report from a subagent', text: report[1].replace(/^ {2}/gm, '') } : { from: 'From another agent', text: peer[2] };
  }
  const lead = /^The coordinator sent a message while you were working:\n([\s\S]*?)(?:\n\nAddress this before completing your current task\.)?\s*$/.exec(text);
  return lead && { from: 'From the agent that started this one', text: lead[1] };
}
