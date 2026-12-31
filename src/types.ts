export type AgentProvider = import('../sidecar/protocol').Provider;

/** Mirrors the Go types in internal/pty. Keep the two in sync by hand. */

/** Output and lifecycle share one ordered stream — see internal/pty. */
export type PtyEvent =
  | { t: 'o'; d: string }
  | { t: 'x'; code: number | null }
  | { t: 'e'; msg: string };

export interface SpawnOpts {
  cwd?: string | null;
  cols: number;
  rows: number;
  /** Typed into the shell after it starts, e.g. `claude --resume <uuid>`. */
  initialCommand?: string | null;
  /** A PowerShell's path, or `pwsh` or `powershell`, to prefer that one; anything else prefers Windows PowerShell. */
  shell?: string;
  noProfile?: boolean;
  /** The Claude account the tab's CLI runs as; '' is the ~/.claude login. */
  account?: string;
}

/** A Claude login ATC passes to the CLI (#252): a `claude setup-token` token, or an API key. */
export interface Account {
  id: string;
  label: string;
  kind: 'oauth' | 'apiKey';
  secret: string;
}

export interface StatsSnapshot {
  bytesOut: number;
  sends: number;
  sendsOverThreshold: number;
  inflight: number;
  pausedCount: number;
}

/**
 * Identity for tab reuse. A project tab and a session tab for the same directory are
 * deliberately distinct.
 */
export type TabKey =
  | `project:${string}`
  | `session:${string}`
  | `plain:${string}`
  | `claude:${string}`
  | `agent:${AgentProvider}:${string}`;

export interface Dims {
  cols: number;
  rows: number;
}

export type LabelSource = 'custom' | 'agentName' | 'aiTitle' | 'slug' | 'firstMessage' | 'uuid';

export interface SessionMeta {
  provider: AgentProvider;
  createdAtMs?: number | null;
  activity?: 'working' | 'idle' | 'interrupted' | null;
  activitySequence?: number;
  /** Codex agents it spawned that are in a turn. */
  agents?: number;
  id: string;
  file: string;
  /** Authoritative cwd from the transcript. Null when the head budget found none. */
  cwd: string | null;
  gitBranch: string | null;
  /** The branch of the git worktree it runs in. */
  worktree?: string;
  label: string;
  labelSource: LabelSource;
  mtimeMs: number;
  size: number;
}

export interface Project {
  key: string;
  /** Null for the Unknown group, which has no usable path. */
  path: string | null;
  name: string;
  pinned: boolean;
  exists: boolean;
  lastActiveMs: number;
  sessions: SessionMeta[];
  /** The scratch or chats directory, pinned atop Sessions rather than with projects. */
  kind?: 'scratch' | 'chats';
}

/** What the tab bar and the Open view show for a tab. */
export interface TabSummary {
  key: TabKey;
  provider: AgentProvider | null;
  /** The Claude account it runs as; '' is the ~/.claude login. */
  account: string;
  title: string;
  exited: boolean;
  attention: boolean;
  /** A question or permission prompt waits for an answer. */
  asking: boolean;
  /** Marked done in the Open view; back to waiting once the agent works again. */
  done: boolean;
  /** The title of the chat whose agent started it (#415). */
  startedBy?: string;
  /** Sent when the agent next stops working. */
  queued: string | null;
  /** The directory the shell started in; null for the default. */
  cwd: string | null;
  /** Claude's or Codex's state; null for a plain shell. */
  activity: 'working' | 'idle' | 'interrupted' | null;
  /** While working: how many of its own agents it waits for, its own turn over. */
  agents: number;
  /** An agent tab showing the CLI's own TUI rather than the chat. */
  terminal: boolean;
  projectKey: string | null;
  /** When the tab entered its current state. */
  since: number;
  /** The session it shows, by `provider:id`, and whether that is snoozed or archived (#407). */
  session?: string;
  shelf?: 'snoozed' | 'archived';
  snoozedUntil?: number;
}

export interface IndexSnapshot {
  projects: Project[];
  sessionCount: number;
  /** The project key each worktree folder's sessions are listed under, by the folder's own key. */
  worktrees?: Record<string, string>;
}

export interface Settings {
  version: number;
  projects: {
    claudeProjectsDir: string | null;
    pinned: { path: string; displayName: string | null; order: number }[];
    /** User-chosen project names, by project path. */
    names: Record<string, string>;
    /** User-chosen session labels, by session uuid. */
    sessionNames: Record<string, string>;
    /** The Claude account each session last ran as, by `provider:id` (#252). */
    sessionAccounts: Record<string, string>;
    /** Sessions hidden from the sidebar, by `provider:id`; still on disk (#163). */
    archived: string[];
    /** Sessions kept at the top of the sidebar, by `provider:id`, in the order pinned (#352). */
    pinnedSessions: string[];
    /** When each snoozed session comes back, in ms, by `provider:id` (#407). */
    snoozed: Record<string, number>;
  };
  ui: {
    sidebarWidth: number;
    /** The right sidebar. */
    viewerWidth: number;
    sidebarOpen: boolean;
    sessionsPerProject: number;
    zoom: number;
    notifications: boolean;
    restoreTabs: boolean;
    /** Theme name, matched case-insensitively against the installed themes. */
    theme: string;
    /** Sessions from a subfolder appear under the project containing it. */
    groupSubfolders: boolean;
    /** Sessions appear under the git branch they ran on. */
    groupByBranch: boolean;
    /** Which list the sidebar shows. Unknown values read as sessions. */
    sidebarView: string;
    /** How the overview shows CPU, memory and disk: `tiles`, `bars` or `line`. */
    machineView: string;
    /** `on`, `off`, or anything else to follow Windows' "Show animations". */
    animations: string;
    /** Multiplies animation speed: 2 is twice as fast, 0.5 half. */
    animationSpeed: number;
    /** When the 5-hour limit resets, beside the usage chip. */
    usageResetTime: boolean;
    /** Stop every working agent just before Claude's weekly limit resets (#280). */
    stopAtWeeklyReset: boolean;
    /** Chat shows only what the agent says, not its tool calls (#291). */
    hideToolCalls: boolean;
    /** Send Claude a greeting when the 5-hour limit resets, so the next window starts (#310). */
    warmAtReset: boolean;
    /** Hold off Windows' sleep while an agent works (#412). */
    keepAwake: boolean;
    /** Tabs across the top as well as in the sidebar's Open view. */
    showTabBar: boolean;
    outputGraph: boolean;
    /** What the task box starts with: its agent, and a project key or '' for the focused tab's. */
    taskAgent: AgentProvider;
    taskProject: string;
    /** Where Ctrl+Shift+T opens a shell: the home folder, or the focused tab's project. */
    newTabIn: 'home' | 'project';
    /** How agent tabs open: ATC's chat, or the CLI's own TUI in a terminal. */
    agentView: 'chat' | 'terminal';
    /** Warn before moving an agent tab between the chat and the terminal. */
    confirmSwitch: boolean;
    /** Ask before closing a tab with something running in it. */
    confirmClose: boolean;
    /** In-app notes when a background tab finishes while ATC has focus. */
    toasts: boolean;
    toastSeconds: number;
    limitsRefreshSec: number;
    codexRefreshSec: number;
    /** The small model that suggests session names (#195). */
    renameModel: 'haiku' | 'luna';
    /** Agent chat text size in px; 13 is the size the chat was designed at. */
    chatFontSize: number;
    /** Agent chat font; '' uses the app's font. */
    chatFontFamily: string;
    /** A hex colour that replaces the theme's accent in the chrome; '' keeps the theme's. */
    accent: string;
    /** `mica` or `acrylic` show the desktop through the chrome (from the next launch); `solid` does not. */
    backdrop: 'mica' | 'acrylic' | 'solid';
    /** A distinct shape for each tab state, so it reads without colour. */
    stateShapes: boolean;
    notifyFinished: boolean;
    notifyAsking: boolean;
    toastCorner: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
    /** Read terminal agents' screens for a permission prompt or question. */
    blockedDetection: boolean;
    checkUpdates: boolean;
    /** Hours between checks for a newer ATC. */
    updateHours: number;
    /** Compare the Claude and Codex CLIs with their latest releases on launch (#362). */
    checkClis: boolean;
    /** The setup screen was opened, or its one-time offer dismissed (#363). */
    setupSeen: boolean;
    /** What an Open view row shows besides its name. */
    rowProject: boolean;
    rowState: boolean;
    rowContext: boolean;
    /** The Open view highlights the time of an agent idle this long. */
    idleWarn: boolean;
    idleWarnMinutes: number;
    /** '' uses the theme's warning colour. */
    idleWarnColor: string;
    /** Shortcut overrides by action: a chord such as `Ctrl+Shift+T`, or '' for none. */
    keys: Record<string, string>;
    /** `/` outside any input focuses the chat box (#289). */
    slashFocus: boolean;
    showModeKeyHint: boolean;
    slashRecentFirst: boolean;
    /** The sidebar view on launch. */
    defaultSidebarView: 'open' | 'sessions';
    showScratchGroup: boolean;
    /** Title a new session with the rename model after its first turn. */
    autoName: boolean;
    /** Every 3 hours, have the rename model say what each open thread is about, for its tooltip. */
    describeThreads: boolean;
    /** What the Open view's sections are. */
    openGroup: 'state' | 'project';
    sidebarDensity: 'compact' | 'comfortable';
    /** The app's font; '' keeps Segoe UI. */
    fontFamily: string;
    /** Base text size in px; 13 is the size the app was designed at. */
    fontSize: number;
    corners: 'square' | 'default' | 'round';
    /** Ids of parts of the UI to hide; `HIDEABLE` in lib/hide.ts lists them. */
    hide: string[];
    tabClose: 'always' | 'hover' | 'never';
    sidebarSide: 'left' | 'right';
    tabBarPosition: 'top' | 'bottom';
    /** Chat column width in px; 0 fills the pane. */
    chatWidth: number;
    chatLineHeight: number;
    chatSpacing: 'compact' | 'comfortable' | 'spacious';
    userBubble: 'right' | 'left';
    /** Your messages' widest share of the column, in percent. */
    userBubbleWidth: number;
    codeWrap: boolean;
    /** Chat code font; '' uses the terminal's. */
    codeFontFamily: string;
    toolsOpen: boolean;
    thinkingOpen: boolean;
    /** Theme and accent by project path, over the global ones. */
    projectThemes: Record<string, { theme: string; accent: string }>;
    /** Saved appearance settings by name. */
    profiles: Record<string, Partial<Settings['ui']>>;
  };
  /** `runtime`: what runs the agent sidecar: auto (Bun on PATH, else ATC's own Bun, else Node), bun, node, or a path. */
  agent: { alwaysAllowProject: boolean; showSubagents: boolean; suggestions: boolean; atcTools: boolean; resumeAtReset: boolean; idleStopMinutes: number; runtime: string };
  terminal: TerminalSettings;
  /** `extraFiles`: more files for Settings to edit, by absolute path. */
  config: { extraFiles: string[] };
  /** `args` go on every launch; `chatArgs` on chats too, so they cannot change anything. */
  prices: { litellm: boolean };
  /** `enabled` off leaves the agent out of menus, limits and update checks. */
  codex: { enabled: boolean; command: string; args: string[]; chatArgs: string[]; resumeArgs: string[]; homeDir: string | null; defaultEffort: string };
  claude: { enabled: boolean; command: string; args: string[]; chatArgs: string[]; resumeArgs: string[]; scratchDir: string | null; atcLabel: boolean; account: string; defaultEffort: string };
  opencode: { enabled: boolean; command: string; args: string[]; resumeArgs: string[]; defaultEffort: string };
  cost: CostSettings;
}

/** An agent CLI on this machine; `installed` or `latest` is '' when it could not be read. */
export interface Cli { provider: AgentProvider; path: string; installed: string; latest: string; missing: boolean; outdated: boolean }

export interface CostSettings {
  /** Say what changing model or effort costs in the model menu (#290). */
  switchHint: boolean;
  /** Context tokens above which the model menu offers a new session; 0 never does. */
  newSessionAbove: number;
  /** API-key accounts ask for the 1-hour cache (#309). */
  longCache: boolean;
  compactHint: boolean;
  compactAbove: number;
  /** Subagents' model: 'inherit' or an alias. */
  subagentModel: string;
}


export interface ConfigFile {
  label: string;
  path: string;
  exists: boolean;
  /** Offered even when missing. */
  global: boolean;
  project: boolean;
  group: string;
}

export interface TerminalSettings {
  fontFamily: string;
  fontSize: number;
  scrollback: number;
  cursorStyle: 'bar' | 'block' | 'underline';
  cursorBlink: boolean;
  lineHeight: number;
  /** `auto`, a PowerShell's path, `pwsh` or `powershell`. */
  shell: string;
  loadProfile: boolean;
  /** Tabs drawn with WebGL at once; 0 draws every tab in software. */
  gpuTabs: number;
}

/** Mirrors the rows `Costs.Rows` makes in internal/core/costs.go. */
export interface CostRow {
  provider: AgentProvider;
  totalTokens: number;
  reasoning: number;
  /** UTC hour, `YYYY-MM-DDTHH`. */
  hour: string;
  /** Session uuid, for the per-session breakdown. */
  sessionId: string;
  /** Empty when the transcript recorded no working directory. */
  projectKey: string;
  projectPath: string | null;
  model: string;
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  costUsd: number | null;
  unpriced: boolean;
}
