/**
 * What Go, the sidecar and the chat view say to each other, one JSON object per line.
 * Types only: the frontend imports this file too.
 */
export type Provider = 'claude' | 'codex';

export interface ChatItem {
  id: string;
  /** The page makes `message` of what another agent said; the sidecar sends those as `user`. */
  kind: 'user' | 'message' | 'assistant' | 'thinking' | 'tool' | 'notice' | 'turn';
  text?: string;
  /** Who sent a `message`. */
  from?: string;
  tool?: string;
  /** A tool call in one line: a command, a path, a pattern. */
  input?: string;
  /** The whole call; edits and patches as -/+ lines. */
  body?: string;
  output?: string;
  error?: boolean;
  /** The call has its result. */
  done?: boolean;
  /** Seconds a running call has taken so far. */
  seconds?: number;
  /** The Task call a subagent's item belongs to. */
  parent?: string | null;
  /** A subagent call's model, tokens so far and run time. */
  agentModel?: string;
  agentTokens?: number;
  agentMs?: number;
  /** Codex: the subagent's thread. Claude's is found by the call's own id. */
  agentId?: string;
  durationMs?: number;
  /** When a message was sent, or a turn ended, in ms. The page stamps live ones. */
  at?: number;
  /** A turn's cost and tokens, that turn's alone. Codex reports no cost. */
  costUsd?: number;
  tokens?: Tokens;
  /** Codex: the turn a user message started, to rewind to. */
  turn?: string;
  /** The user said no to this call. */
  declined?: boolean;
  /** A live echo of a message the page sent: how many images it had. The page already
   *  holds them, so they don't come back over IPC (#229). */
  sentImages?: number;
  /** Images sent with a user message, as data URLs. */
  images?: string[];
}

export interface Tokens {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

/** An image to send: its media type and base64 data. */
export interface Image {
  mediaType: string;
  data: string;
}

/** One line of the agent's plan: Claude's tasks, or Codex's plan. */
export interface Step {
  text: string;
  status: 'pending' | 'active' | 'done';
}

/** A shell command or subagent running in the background (#259). Codex's subagents are `local_agent` too. */
export interface BackgroundTask {
  id: string;
  /** As the CLI names it: `local_bash`, `local_agent`, `monitor`... */
  kind: string;
  description: string;
  /** When it was first seen, in ms. */
  since: number;
  /** A subagent's last tool, its tool calls so far, and its progress summary. */
  tool?: string;
  tools?: number;
  summary?: string;
}

/** A subagent of this chat, running or not (#389). */
export interface SubAgent {
  id: string;
  /** The subagent that started it; null when the chat did. */
  parent: string | null;
  title: string;
  /** Its type, such as Explore. */
  role?: string;
  model?: string;
  /** Claude: the call that started it. */
  call?: string;
  /** `stopped`: it neither finished nor runs. */
  state: 'running' | 'done' | 'stopped';
  tokens?: number;
  tools?: number;
  /** When it started, and last changed, in ms. */
  since: number;
  updated: number;
}

export interface Command {
  /** As typed: `/compact`, or `$skill` for a Codex skill. */
  name: string;
  description: string;
  hint?: string;
}

export interface Model {
  id: string;
  label: string;
  description?: string;
  /** The full model id an alias such as `opus` stands for. */
  resolved?: string;
  /** Reasoning effort levels the model takes, lowest first; none means it has no setting. */
  efforts?: string[];
  defaultEffort?: string;
}

export interface Question {
  id: string;
  question: string;
  header?: string;
  multi?: boolean;
  /** The typed answer is shown as dots. */
  secret?: boolean;
  options: { label: string; description?: string }[];
}

/** Something only the user can answer: a permission, a question, a plan. */
export interface AgentRequest {
  id: string;
  kind: 'permission' | 'question' | 'plan' | 'secret';
  tool: string;
  input: string;
  body?: string;
  questions?: Question[];
  /** "Always allow" is on offer. */
  always?: boolean;
  /** "Always allow in project" is on offer. */
  project?: boolean;
  /** From one of ATC's own tools: the card's heading, and what Allow covers. */
  title?: string;
  note?: string;
  /** The agent's reason, above the input. */
  why?: string;
  /** A value for this secret is kept for the project. */
  saved?: boolean;
}

export interface Answer {
  allow: boolean;
  always?: boolean;
  /** Save the rule to the project's .claude/settings.local.json. */
  project?: boolean;
  /** Why not, for the agent to read. */
  message?: string;
  /** Question id -> chosen labels. */
  answers?: Record<string, string[]>;
  /** For ATC's secret card, which the page answers itself; empty takes the kept value. */
  secret?: string;
  keep?: boolean;
}

/** What a call to one of ATC's own tools gives back to the agent. */
export interface ToolAnswer {
  text: string;
  error?: boolean;
}

export type AgentEvent =
  | { t: 'ready'; commands: Command[]; models: Model[]; model?: string; mode?: string; modes: string[]; effort?: string | null }
  | { t: 'session'; id: string }
  | { t: 'history'; events: AgentEvent[] }
  /** The conversation was cleared or rewritten; history follows if any remains. */
  | { t: 'clear' }
  /** No CLI runs: the session was resumed only to read, or `sleep` stopped it. One starts with the next message, or `wake`. */
  | { t: 'dormant' }
  /** Claude: the conversation went back to before item `to`, which goes with all after it. */
  | { t: 'rewound'; to: string }
  | { t: 'item'; item: ChatItem }
  | { t: 'delta'; id: string; kind: 'assistant' | 'thinking'; text: string; parent?: string | null }
  | { t: 'output'; id: string; text: string }
  | { t: 'result'; id: string; output: string; error: boolean; declined?: boolean }
  | { t: 'progress'; id: string; seconds: number }
  | { t: 'working'; on: boolean }
  | { t: 'request'; request: AgentRequest }
  | { t: 'resolved'; id: string }
  | { t: 'model'; model: string }
  | { t: 'mode'; mode: string }
  /** Null is the CLI's default. */
  | { t: 'effort'; effort: string | null }
  /** Claude only: the context size it compacts at, or null for its own. */
  | { t: 'window'; tokens: number | null }
  /** The whole plan as it now stands. */
  | { t: 'plan'; steps: Step[] }
  /** A /btw side question: asked, then answered or failed. Not part of the conversation. */
  | { t: 'btw'; question: string; answer?: string; error?: string }
  /** What Claude expects you to say next, after a turn. */
  | { t: 'suggestion'; text: string }
  /** The CLI's process, to see whether it runs a server before stopping it. */
  | { t: 'process'; pid: number }
  /** The turn stopped because the plan limit ran out; `resetsAt` in ms, when known and ahead. */
  | { t: 'limited'; resetsAt?: number }
  /** Every live background task, replacing the last list. */
  | { t: 'background'; tasks: BackgroundTask[] }
  /** The project's files, relative, answering `files`. */
  | { t: 'files'; files: string[] }
  /** The chat's subagents, oldest first, answering `agents`. */
  | { t: 'agents'; agents: SubAgent[] }
  /** A subagent's whole conversation, answering `agentChat`. */
  | { t: 'agentChat'; agent: string; events: AgentEvent[] }
  /** The agent called one of ATC's own tools; the page answers with `callResult`. */
  | { t: 'call'; call: string; tool: string; args: Record<string, unknown> }
  /** A provider's models, answering `catalog`, before any session of it runs. */
  | { t: 'catalog'; models: Model[] }
  | { t: 'error'; message: string }
  | { t: 'exit'; message?: string };

export type AgentOp =
  | { op: 'open'; id: string; provider: Provider; cwd: string; resume?: string; exe: string; args: string[]; env?: Record<string, string>; model?: string; effort?: string; subagents?: boolean; suggestions?: boolean; tools?: boolean }
  | { op: 'catalog'; id: string; provider: Provider; cwd: string; exe: string; args: string[]; env?: Record<string, string> }
  | { op: 'effort'; id: string; effort: string | null }
  | { op: 'window'; id: string; tokens: number | null }
  | { op: 'send'; id: string; text: string; images?: Image[]; priority?: 'next' }
  | { op: 'interrupt'; id: string }
  | { op: 'stopTask'; id: string; task: string }
  | { op: 'btw'; id: string; question: string }
  | { op: 'answer'; id: string; request: string; answer: Answer }
  | ({ op: 'callResult'; id: string; call: string } & ToolAnswer)
  | { op: 'mode'; id: string; mode: string }
  | { op: 'model'; id: string; model: string }
  /** Title the session through the agent's own rename. */
  | { op: 'rename'; id: string; title: string }
  /** Go back to before a prompt: Claude's item id, or Codex's turn id. */
  | { op: 'rewind'; id: string; to: string }
  | { op: 'files'; id: string }
  | { op: 'agents'; id: string }
  | { op: 'agentChat'; id: string; agent: string }
  | { op: 'wake'; id: string }
  /** Stop an idle session's CLI. */
  | { op: 'sleep'; id: string }
  | { op: 'close'; id: string };
