# Architecture

ATC is a Windows app: a Go and Wails v3 host with a Svelte 5 and xterm.js 6 frontend. Go
owns the ConPTY processes, transcript discovery, usage accounting, settings and notes.
The frontend owns terminal rendering, the sidebar, tab state and saved tab descriptions.

Until 0.3.1 the host was Rust and Tauri. Its tests were ported to Go, and its index and
cost output over the fixture corpus is frozen in `fixtures/rust-contract.json`, which the
Go tests still have to match. [docs/WAILS-MIGRATION.md](docs/WAILS-MIGRATION.md) has the
measurements from that move.

```mermaid
graph LR
  Shell[PowerShell / ConPTY] <--> PTY[internal/pty]
  PTY <-->|events + write/resize/ack| App[app.go: App methods]
  Files[transcripts + settings + notes] <--> Core[internal/core]
  Core <--> App
  App <-->|Wails binding + events| Transport[src/lib/desktop.ts]
  Transport <--> UI[Svelte + xterm.js]
  App <-->|JSON lines| Sidecar[sidecar: Bun]
  Sidecar <-->|Agent SDK| Claude[claude]
  Sidecar <-->|app-server| Codex[codex]
  Sidecar <-->|HTTP| OpenCode[OpenCode's background server]
```

## Desktop boundary

`main.go` embeds `dist/`, creates the Wails application and its one window, and registers
`App` and the notifications service as Wails services; `App.ServiceStartup` and
`ServiceShutdown` start and stop it. Every exported method on `App` is a command.
`wails3 generate bindings` (`bun run bindings`) writes typed TypeScript for them to
`src/bindings/`, which is committed, and CI fails if it drifts from the Go methods. The
page calls them over Wails' in-process IPC (`@wailsio/runtime`). `src/lib/bound.ts` makes a
failed command reject with the Go error's message, as Wails v2 did; `src/lib/ipc.ts` wraps
the commands with the app's types; `src/lib/desktop.ts` does events (`Events.On`, whose
payload is `ev.data`), PTY channels, notifications, save dialogs and zoom. Closing the
window calls `app.Quit()`, because Wails v3 skips the shutdown hooks when the last window
closes (wails#6368). Wails v3 has no runtime theme switch, so `SetWindowTheme` sets the
window's dark mode directly (`w32.SetTheme`).

`ReadTextFile` and `WriteTextFile` back the Edit file button on Edit and Write calls. Both
take an absolute local path (no UNC) to an existing regular file, not a symlink, of at most
2 MB; read needs valid UTF-8, write never creates a file and rewrites it in place so its
mode and ACLs stay. The page re-reads before saving and refuses if the file changed. The
Instructions page (`ProjectFiles.svelte`) edits Markdown in Milkdown, which writes a whole file
its own way, so `mergeMarkdown.ts` puts only the edited blocks into the original. HTML
pages, images and CSV files open in the chat, or enlarged over it (`Viewer.svelte`), which
asks `ViewFile` every 2 s whether the file changed. A page is a sandboxed `srcdoc` frame
(`src/lib/preview.ts`): Go puts what it loads from its own folder into it as data URLs, and
its policy blocks the web until you press Load them.

One copy runs per exe path (Wails' `SingleInstance`, keyed on a hash of the path), so
`atc-dev` and the installed `atc.exe` run side by side. A second launch hands its arguments
to the running copy and exits. `atc --open <dir>` opens a shell tab in `<dir>`: `main.go`
makes the path absolute first, since the running copy has another working directory. A
first launch keeps it until the page asks (`TakeOpen`); a running copy gets `open://dir`.

A PTY channel subscribes before the spawn. Output arrives as `{t:"o", d}` and exit as
`{t:"x", code}` on the channel's own topic, and the listener detaches on exit or on a
failed spawn. The other events are `index://updated`, `settings://updated` and
`notes://updated`.

## Go modules

| File | Does |
|---|---|
| `app.go` | Lifecycle, command dispatch, PTY registry, file watching, migration |
| `agents.go` | The agent sidecar: starting it, routing its sessions, the CLI each one runs |
| `runtime.go` | What runs the sidecar: Bun on PATH, ATC's own pinned Bun (downloaded and checked), or Node |
| `sidecar/` | Bun: `claude.ts` (Agent SDK), `codex.ts` (app-server), `opencode.ts` (OpenCode's server), `manage.ts` (its MCP servers, plugins, automations and worktrees), `protocol.ts` (the events) |
| `limits.go` | Claude's plan-limit HTTP request and Codex's app-server limits |
| `overview.go` | The overview's CPU, memory and disk, and the branch's pull request through `gh` |
| `storage.go` | The Free disk space page: folder sizes, and which paths may be deleted. `storageKind` lists those; a path it does not know is never offered, and links are not followed. `storageSizes` keeps every folder's total from one scan, 30 s after the start or when the page first opens |
| `diff.go` | The Changes tab's patch: `git diff` plus the files git does not track yet |
| `viewer.go` | Files for the viewer: images as data URLs, pages with their own folder's styles, scripts and images put in |
| `sessions.go` | Session preview, transcript search and Rename with Haiku or Luna |
| `accounts.go` | Claude accounts: DPAPI storage and the env each launch gets |
| `updates.go` | The release check and Install: download, run the installer, quit |
| `opencode.go` | Stops OpenCode's server once nothing is connected to it |
| `clis.go` | The agent CLIs' versions against npm's latest |
| `internal/pty/pty_windows.go` | Shell choice, ConPTY, UTF-8 streaming, backpressure, process cleanup |
| `internal/pty/conpty.go` | Loads the bundled `conpty.dll` beside the exe, else the one in Windows |
| `internal/core/settings.go` | Defaults, paths, atomic saves, agent command lines and quoting |
| `internal/core/validate.go` | Settings JSON validation and legacy defaults |
| `internal/core/index.go` | Claude and Codex discovery, metadata, grouping, the disk cache |
| `internal/core/opencode.go`, `sqlite.go` | OpenCode's sessions, search and usage from its database, through `winsqlite3.dll` |
| `internal/core/costs.go` | Incremental token accounting, deduplication and pricing |
| `internal/core/prices.json` | Built-in prices; files in the config directory override them |

## Logs

`log.go` sends `slog`, the `log` package and Wails to `<config>/atc.log`; the page writes there
through `AppendLog`, and `src/lib/bound.ts` logs every bound method that fails or takes over
5 s. Never log a prompt, a command, call arguments or a secret's value. Wails logs from Warn
up, because its debug lines hold every call's arguments.

A release build has no console, and Wails' own logger drops everything there. It also catches
a panic in a bound method, reports it to that logger and exits, so before `log.go` such a
panic closed ATC without a trace. `onPanic` now writes it to `crash.log`, and
`debug.SetCrashOutput` sends the panics nothing catches there too. Each run keeps
`running-<pid>.txt`, rewritten every minute and deleted on quit; one whose process is gone
means that run crashed, was killed or was cut off by Windows shutting down, and its time says
when. No crash output beside it points to a kill.

## Terminal transport

ConPTY runs every shell. When `conpty.dll` and `OpenConsole.exe` sit beside the exe, ATC
uses them: Windows Terminal's newer ConPTY, fetched by `scripts/conpty.mjs` at build
time. Otherwise it uses the copy built into Windows, which swallows OSC 10/11 colour
queries, so Codex's prompt bar comes out the wrong colour.

The shell is Windows PowerShell 5.1 if installed, since it starts faster, else
PowerShell 7. The `terminal.shell` setting prefers one of them, and `terminal.loadProfile` off adds `-NoProfile`; both reach
Go in the spawn options (`pty.Options.Shell` and `NoProfile`). `ATC_SHELL_NO_PROFILE=1`
does the same for the e2e tests. Child shells lose the launcher's agent markers and
`NO_COLOR`, and get `TERM=xterm-256color`. Without that, oh-my-posh renders black.

A blocking reader puts 32 KiB buffers into a 16-slot queue. A pump decodes UTF-8 across
read boundaries, batches for 8 ms and sends chunks of at most 7,900 encoded bytes. xterm
acknowledges the UTF-8 byte count once it has parsed a chunk. The reader pauses above
2 MiB unacknowledged and resumes below 256 KiB, so a slow renderer slows the shell instead
of growing memory. A startup watchdog answers ConPTY's cursor-position request if xterm
has not, and exit waits for queued output to drain.

Each tab has its own shell. Busy detection looks at the shell's child processes. Closing a
busy tab asks first, unless `ui.confirmClose` is off, and a confirmed close kills the
process tree. Quitting stops the limit helpers, the watchers and every owned PTY.

## Agent sessions

Agent tabs have no terminal. One Bun process, the sidecar in `sidecar/`, runs
every session: Claude through the Agent SDK's `query()`, Codex through `codex app-server`,
OpenCode through its background server. All become the same events (`sidecar/protocol.ts`): `ready` with commands, skills,
models and modes; `item`, `delta`, `output`, `result` and `progress` for the chat;
`request` and `resolved` for permissions, questions and plans; `working`; `exit`.

`agents.go` starts the sidecar on the first session, with the runtime `runtime.go` picks
from Settings > Agents > Runtime (`agent.runtime`). `auto` takes `bun` on PATH when it is
at least `bunMin`, else ATC's own Bun (`bunVersion`), else `node` 18 or later on PATH; `bun`
skips the Node fallback, `node` uses only Node, and anything else is a path. ATC's own Bun
is downloaded on the first chat that needs it into `<config>/runtime/bun-<version>/`: the
zip is checked against the SHA-256 pinned in `runtime.go`, only `bun.exe` is unpacked, and
older versions are deleted. The baseline build is used on CPUs without AVX2. Progress
reaches the chat as `runtime://progress`. `bun scripts/pin-bun.mjs <version>` prints the
constants for a new Bun. The sidecar is `ATC_SIDECAR` when set (the dev host points it at
`sidecar/agent.ts`, which Bun runs directly), else the bundle `bun run build` puts in
`dist/sidecar/agent.mjs`, embedded with `dist/` and written to `<config>/sidecar/`.
`AgentOpen` resolves the CLI from settings (npm's `claude.cmd` and `codex.cmd` become the
scripts beside them, so no shell parses the arguments), passes the `args` and, for chats, `chatArgs` settings, and gives Codex `CODEX_HOME`.
Each `{id, ev}` line goes to that session's Wails channel. Closing stdin ends every
session; quitting and a full page reload do that, then kill whatever is left of the tree.
The sidecar's stderr goes to `<config>/sidecar.log`; the run before it is
`sidecar.old.log`. It logs each Codex message it ignores once, and only the method and id
of an approval, whose command can hold secrets. `emit` logs what each session does (starts,
asks, errors, exits), and `atc.log` gets the exit code and the end of the log when the
sidecar stops by itself. For Claude it also has the CLI's version, the names of the proxy and
certificate variables it started with (never their values), and per API error the HTTP status
of each retry, the CLI's own error text, the request id and the size of each image in the
conversation (#459).

A resumed tab is often only read, so it starts dormant: its history comes from disk
(`getSessionMessages`, or Codex's `thread/read` on a shared app-server) and no CLI runs.
The CLI starts with the first message, or `wake`, which the composer sends when you type.
A Claude CLI holds about 370 MB and a Codex app-server about 40 MB, so `tick` in
`agent.svelte.ts` sends a chat idle for `agent.idleStopMinutes` back to dormant (`sleep`),
unless it has background tasks, a queued message, a scheduled wakeup, or a process that listens
on a port (`ServesPort`). The next CLI resumes the session with the same permission mode and
the session's "Allow for session" rules.

Claude runs with setting sources user, project and local and the `claude_code` system
prompt preset, so it reads the same settings, CLAUDE.md, hooks, skills and MCP servers as
in a terminal. Settings arguments pass through as `extraArgs`. Permission prompts arrive
through `canUseTool`; AskUserQuestion answers go back as `updatedInput.answers`, and
"Always allow" returns the CLI's own suggestions as `updatedPermissions`. A resumed
session's history comes from `getSessionMessages`, which follows the `parentUuid` chain.
Codex history comes from `thread/resume`, approvals are server requests, and `$name` in a
message adds that skill as a `skill` input.

OpenCode is off until `opencode.enabled`. It needs OpenCode 2 (npm package `@opencode/cli`);
the older `opencode-ai` has another API. Its sessions live in one background server, which the
TUI and other programs share. `Server.join` in `sidecar/opencode.ts` finds it or runs `opencode
service start`, and only an OpenCode chat that opens or wakes calls that. The model catalog only
looks for a running server, and restored OpenCode tabs wait in `parked` (`manager.ts`) until you
show them or send them something. One event stream serves all tabs, and `route` hands each event to the tab of its
session or its subagent's parent. The server picks the session id:
OpenCode's gateway refuses its free models, with a 429 that reads like a usage limit, to a
session whose id it did not make. A terminal tab's session is found as Claude's and Codex's are. "Always allow in project" is a rule
OpenCode saves for the project. A Chat gets read-only tools through the session's permissions.
Rewind uses OpenCode's revert, which restores the files too. It is staged, so `redo` can clear it;
the next prompt commits it. Until then the server and the database still list the messages it
took, so the chat (`shows`), a fork and `OpenCodeTurns` leave them out.

What the page needs an answer to goes as `ask` and comes back as `asked`: fork, export, plan
limits and the Tools page (`src/side/Tools.svelte`), all through `manage` in the sidecar. Adding
an MCP server or a plugin runs the `opencode` CLI, which writes the config; the server picks that
up by itself. `!command` is the server's own `session.shell`. It runs outside a turn, so the page
shows it as running while it is in `background`. A message sent to an idle chat goes as `steer`:
as `queue`, the model would first answer the command alone.

The server would stay up on its own, at about 160 MB, so `opencode.go` stops it. From the first
OpenCode tab on, it checks every 5 s which processes have a connection to the server's port.
After three checks without one it runs `opencode service stop`. Another OpenCode window has a
connection, so it keeps the server. So do an active automation, a server that listens beyond this
computer, and a turn that still runs, whoever started it: one goes on after its window closes.
When the server stops by itself, as for an update, its chats look for it for 15 s and load again
(`lost`); they don't start it. Quitting ATC does the same check at once, so a turn left running then keeps the server up. An idle chat lets go of the server like the other
agents' chats stop their CLI (`sleep`). The sidecar asks for `connection: close`, or its pooled
connections would keep the server up.

ATC reads OpenCode's database (`internal/core/opencode.go`) through Windows' own
`winsqlite3.dll` (`sqlite.go`), read-only, and never writes to it. The session list, previews,
search and usage come from there, with no server. A session's `file` is the database's path, `#`
and the session id. Windows reports no write to a database that its program keeps open, so
`watch` compares `OpenCodeStamp`, the commit counter in the `-shm` file, every 2 s.

ATC's own tools are listed once, in `sidecar/tools.ts`. Claude gets them as an in-process MCP
server, Codex as `dynamicTools` on `thread/start`; a Codex thread keeps them when it resumes.
OpenCode gets them from an MCP server on 127.0.0.1 (`serveTools`), added per folder while a chat
is open in it. Each call names its session, and one from a session without a chat is refused.
A call the page must answer goes out as `call`, `src/agent/tools.ts` runs it, and `callResult`
brings the answer back. `show_html` needs no answer: the call's own item carries the page, whole,
and `HtmlCard.svelte` draws it in the viewer's sandbox. Chats started without tools and
terminal tabs have none of this.

`atc_start` and `atc_send` ask with ATC's own card (`askUser` in `agent.svelte.ts`), in every mode,
once per chat for starting and once per tab for messages. `childMode` in `delegate.ts` picks a mode
no looser than the parent's, and the prompt waits until the child reports it. A child has
`Tab.startedBy` and cannot start agents. Its key is null after a restart: the title stays, and
nothing stops the child any more.

`request_secret` hands the agent a path, never the value (`secrets.go`). The page sends the value to
Go once and cannot read it back. Files are in `secrets/` in the config folder, whose access list
names only this Windows user. Codex's sandbox runs as another account and cannot read them, so the
tool tells Codex to run that command outside it. Kept secrets are in `secrets.dat`, sealed like
`accounts.dat`.

`run_as_admin` (`admin.go`) starts Windows PowerShell with the verb `runas`, which brings up UAC. The
command travels on the command line and its output comes back through a named pipe, because another
program of the same user could swap a script or output file before the elevated process opens it.
ATC cannot end an elevated process. `go test` runs the same path with the verb `open`; UAC itself
needs a person.

On the page, `src/agent/agent.svelte.ts` keeps one session per tab and `apply.ts` turns
events into state. Both CLIs hand the model an agent's message as the user's; `sender.ts` knows them
by their wrapping and `apply.ts` makes them items of kind `message`. The manager's agent tabs (`openAgentTab`) have `term: null`; App
portals an `AgentView` into each one's pane, so split, mosaic and zoom apply as they do to
terminals. The manager hears only state changes (`setAgentState`) and hands queued and
broadcast messages to the store (`setAgentHooks`). `switchView` (Ctrl+`) closes an
agent tab and reopens its session the other way: in a terminal with `core.AgentCommand`,
or as a chat. Only one of them can drive a session. `ui.agentView` picks the view for new
tabs, and a saved tab keeps its own (`terminal` in `atc.tabs`).

### Claude accounts

`accounts.go` and `core/accounts.go` (#252). An account is a label, a kind (`oauth`, a
`claude setup-token` token, or `apiKey`) and a secret, all in `<config>/accounts.dat` as
JSON sealed with DPAPI (`CryptProtectData`, current user). Nothing goes in
`settings.json` but `claude.account`, the default id, and `projects.sessionAccounts`,
which account each `provider:id` last ran as. `AccountList` masks secrets;
`AccountSecret` is the one call that returns one.

Go turns an account id into env on each launch, so the secret never reaches the page
except through Show, Copy and Edit: `launch()` for the sidecar, `PtySpawn` (`Options.Account`
-> `Options.Env`, dropped from `ChildEnv` first) for terminals. An `oauth` account also
sets an empty `ANTHROPIC_API_KEY`, which the CLI ignores, so a key in the Windows
environment cannot outrank the token. '' or an unknown id adds nothing: the `~/.claude`
login applies. The page picks the id: `accountFor` in the store (the session's last, then
the default), carried on the manager's `Tab.account`, saved in `atc.tabs`, and recorded
into `sessionAccounts` by an effect in App. Rename with Haiku, the model catalog and the
limits meter use the default.

## Agents in a terminal

`core.AgentCommand` builds the PowerShell line that starts an agent: the command,
`--no-daemon` for Codex, the `args` setting, the `chatArgs` setting for chats, then
`resumeArgs` with `{session}` filled in. Arguments are quoted with `core.Argument`, which
leaves plain words alone and single-quotes the rest. The line is typed into the tab's
shell 400 ms after it starts. OpenCode's line begins with `opencode service start`, so the TUI joins
the shared server, unless the arguments have `--standalone` or `--server`.

Chats start in the scratch directory with chat arguments. Claude's defaults are
`--tools=` and `--strict-mcp-config`: no built-in tools and no MCP servers. Codex has no
switch for its tools or MCP servers, so its default is `--sandbox read-only`. Chats
started before 0.6.0 live in `<config>/chats`, which is still indexed into the Scratch
view. A chat tab's key is `agent:<provider>:chat-N`, and saved tabs carry `chat: true`, so
a restored chat keeps its arguments.

The task box opens a tab with the agent command plus the task as one quoted argument,
waits a frame so the PTY spawns at its real size, then refocuses the previous tab. Queued
messages and broadcast use `sendText`, which writes the text, then Enter 50 ms later. In one
write, Claude Code reads the pair as a paste and keeps the newline in its prompt.

## Discovery and persistence

For Claude, the index reads up to 300 lines or 512 KiB from the head of each transcript,
and the last 64 KiB for renames. It stops early only for an `ai-title`, which often sits
below the first user turn. Human turns are those with `origin.kind == "human"`, with a
string check for files older than that field. Codex transcripts are read incrementally,
keeping partial-record offsets, native ids, activity and child links. Size and
modification time invalidate cache entries. The cache, `index-go.json`, can always be
regenerated.

A session is `provider:id`, with `claude` or `codex` as the provider. A bare id from older
settings means Claude. Discovery groups sessions by canonical working directory, applies
pins and renames, and hides child and archived Codex sessions. Usage still counts child
work, under its parent.

The watcher covers `settings.json`, `notes.md`, Claude's project directories and Codex's
sessions and name index. It watches the nearest existing parent when a root is missing,
and picks up new directories as they appear. Events debounce for 300 ms, and transcript
growth that changes nothing in the sidebar is dropped.

Settings and notes live in `%APPDATA%\Agent Terminal Control`, or `ATC_CONFIG_DIR`.
`Merge` keeps only keys present in `Defaults()`, so a new setting needs a default there or
it never saves. Older settings locations migrate on load. When `notes.md` does not exist,
tasks from `tasks.json` (or from inside `settings.json`) are written into it once as a
checklist; `tasks.json` itself is left alone. A malformed external edit leaves the current
settings in place. Saves write a unique temporary file, rename it, and retry when Windows
reports a sharing conflict. A mutex serializes saves and watcher reloads, and ATC's own
saves are not echoed back into an editor that is open.

The WebView2 profile is `webview-wails` under the config directory, so localStorage
(saved tabs, the notes pane's size, the usage range) lives there.

## Usage

Claude accounting deduplicates response records and counts cache reads and both cache
write durations. Codex prefers structured response usage from its first appearance;
older cumulative records count before that point, and a counter reset starts a new
epoch. Prices match exact model names or known dated snapshots. An unknown model stays
unpriced and marks its totals partial.

Claude Code deletes transcripts after `cleanupPeriodDays` (30 by default). `Costs.remember`
keeps every row in `usage-history.json` in the config folder. A session with a transcript
on disk is recounted from it; one without keeps its saved rows.

`Costs.Context` reports each session's latest request against its model's window:
Claude's input plus cache tokens over the `context` size in `prices.json` (200K when a
model has none), Codex's `last_token_usage` over its own `model_context_window`. The app
asks again when a transcript is written, every 5 s at most. The index does not update for a
transcript that only grew; `activity://updated` carries those sessions' new times instead.

Claude's plan limits use the credentials in `CLAUDE_CONFIG_DIR`, else `~/.claude`, and
never leave Go. Codex limits start the configured CLI as `codex app-server`, run
initialize and `account/rateLimits/read`, then stop it. One provider failing never hides
the other. The header's usage chip shows the 5-hour limit of the active tab's provider,
Claude unless it is a Codex tab (`chipLimit` in `src/lib/plan.ts`), and the time until it
resets. A Codex tab reads Codex's limits when they are older than its refresh interval.

## Updates

`updates.go`. `NewerRelease` asks GitHub for `releases/latest`, which skips prereleases,
once per launch and again from Check for updates. `installKind` reads the install from
where the exe lives: `%ProgramFiles%\ATC` is the MSI, `%LOCALAPPDATA%\ATC` is setup.exe,
and any other `atc.exe` is portable. Anything else, such as `atc-dev.exe`, cannot update
itself. `InstallUpdate` downloads that release's file, taking only links under this
repository's `releases/download/`, then starts `msiexec /i` or the setup.exe and quits.
A portable exe downloads beside itself as `atc.exe.new`, swaps names with the running
exe, which Windows allows, and starts the new one. The old file stays as `atc.exe.old`
until the next update replaces it.

`clis.go` checks the agent CLIs once per launch (`ui.checkClis`), after the tabs open: it runs
`--version` on each and reads the latest from npm, whose version numbers the native installs
share. Claude's `autoUpdatesChannel` picks its `stable` or `latest` tag. A dismissed notice
stays away until the next release (`src/lib/clis.svelte.ts`). `CliUpdate` runs `claude update` or
`codex update`, which pick the method for how the CLI was installed; the page then checks the
version again and shows the CLI's own words if it did not change. A standalone Codex gets
OpenAI's installer run directly, in PowerShell 7 when there is one: `codex update` always starts
Windows PowerShell, which breaks when it inherits PowerShell 7's `PSModulePath` (#398).

## Frontend

| Path | Does |
|---|---|
| `src/App.svelte` | Layout, the pane header (or `TabBar` with `ui.showTabBar`), every chord's action, launching and restoring tabs, toasts |
| `src/terminal/manager.ts` | Every tab, terminal or agent, and every PTY: open, close, split panes, mosaic, WebGL budget, fitting, state marks, output history, blocked detection, `screenText`, `sendText` |
| `src/agent/` | Agent tabs: the session store, `apply` (events to state), the view, the composer and its command menu, request cards |
| `src/sidebar/Sidebar.svelte` | The Sessions and Open views, the filter, the notes pane |
| `src/sidebar/OpenList.svelte` | The Open view: triage order, sections, output graph, Done, Queue, broadcast |
| `src/sidebar/TaskBox.svelte` | The task box at the top of the Open view |
| `src/lib/triage.ts` | `triageOrder`, `nextWaiting`, `triageGroup`, `stateWord` |
| `src/lib/stores.svelte.ts` | `appState`: index, settings, notes; applying them (`applySettings` on a theme, zoom or terminal change, the cheap `applyUi` on every save, `previewTheme` for the theme picker); refresh intervals |
| `src/lib/keymap.ts` | Chords, `ui.keys` overrides (each replaces all of its action's defaults), the shortcut list, newline handling for the agents |
| `src/settings/SetupPanel.svelte` | The setup screen: opened by itself when ATC started without a `settings.json` (`FirstRun`), else offered once in the sidebar until `ui.setupSeen` |
| `src/lib/agents.ts` | `enabledAgents`, which every menu that starts an agent and both limits readers go through |
| `src/settings/KeysSection.svelte` | Settings > Keyboard: record, clear and reset shortcuts |
| `src/lib/restore.ts` | Parsing saved tabs, which are untrusted |
| `src/settings/SettingsPanel.svelte` | The settings page: one section per tab, a search across all of them, saving a moment after each edit |
| `src/usage/UsagePanel.svelte`, `src/tabs/UsageChip.svelte` | The usage page and the header chip |

A terminal tab's state comes from its title. Claude prefixes `✳` when idle and spins
`◐`/`◑` while working; Codex state comes from its session file. Once a terminal agent's
output settles for 250 ms, `watchBlocked` reads the rows on screen with `blockedScreen`
(`src/lib/format.ts`), which looks for a permission prompt or a question. Its rules are
cut down from Herdr's detection rules (herdrdev/herdr, `distribution/agent-detection`).
A match sets `asking`, as a request card does in an agent tab. Claude's spinner outranks
the screen; Codex's prompt shows while its session still says working, so the screen
wins there. A turn that ends with a prompt on screen notifies as blocked, not finished.

`tabMark` turns all this into `blocked`, `attention` (finished in the background),
`working`, `idle`, `interrupted`, `open` or `exited`, and the manager records when each
tab entered its mark. A queued message waits through `blocked`, so it never answers the
prompt.

The Open view sorts with `triageOrder`. Asking (blocked) comes first, then Waiting on
you (attention, interrupted and idle), whichever started waiting most recently first. Waiting on
agents (`agents`: its own turn is over and its subagents still run), working,
open and exited follow, each longest in its state first, and tabs marked done sit
between shells and exited. Snoozed and archived threads (`shelf`) come last in sections that fold.
Both are kept by session in settings, `projects.snoozed` and `projects.archived`; `App.svelte`
ends snoozes that are up every 10 s, and brings a thread back when its agent works again.

`BuildProjects` lists a session under its folder, or under the repo when the folder is in a git
worktree (`internal/core/worktree.go`). It reads the worktree's `.git` file, and keeps each link in
`worktrees.json` in the config folder for when the worktree is gone.

The UI zooms with CSS `zoom` on the page. Wails v2 could not change WebView2's zoom after
startup; v3 can, but the terminal measurements below assume CSS zoom. The terminal area undoes that zoom and scales its font, or xterm measures
wrong. Pointer and `getBoundingClientRect` positions are on-screen pixels, while a fixed
element's `left` and `top` are zoomed again, so menus, tooltips and drags divide by
`pageZoom()` from `src/lib/desktop.ts`.

## Gotchas

Things that cost time once. Add to this list.

**Right-click**
- Wails release builds cancel `contextmenu` unless the element has
  `--default-contextmenu: show` (set on `:root`). Desktop dev builds don't, so a menu that
  works there can be missing from a release.

**Terminals**
- ConPTY sends `ESC[6n` at startup and hangs until something answers. xterm answers, but
  only if `term.onData` is wired to `ptyWrite` before `ptySpawn`. A blank terminal almost
  always means this.
- Spawn after layout settles, at the real size. A shell started at one width and resized
  a moment later looks fine at a prompt, but a resumed Claude session replays its whole
  transcript garbled. `openTab` waits two animation frames, and the first tab waits for
  settings.
- Sizes are tracked per tab (`panesNeedingResize`). One shared "last applied" size made
  every tab after the first keep xterm's 80x24 default.
- Hide panes with `visibility: hidden`. `display: none` measures zero, and FitAddon sends
  that to ConPTY.
- WebView2 keeps about 16 WebGL contexts and silently drops the oldest. Only the most
  recent `gpuTabs` tabs get one, and every addon handles `onContextLoss`.
- xterm 6 has no canvas renderer, `windowsMode` or `fastScrollModifier`.
- Exit comes from waiting on the process, not from the reader. The reader never sees end
  of file while the session holds the pseudo console.
- Output batches on an 8 ms clock, not per read. Tests should check that sends are far
  fewer than lines, not count them.
- Chunks are sized by their encoded length. Escape codes grow six times once encoded for
  the page, and Claude's UI is mostly escape codes.

**Input and focus**
- `attachCustomKeyEventHandler` returning false stops xterm, not the DOM event. A chord
  handled in both places runs twice, which turns every toggle into a no-op. Call
  `stopPropagation`.
- A chord ATC claims never reaches the shell. `keymap.test.ts` checks plain Ctrl+B is not
  claimed, because Claude Code uses it.
- Moving focus to the terminal inside a keydown handler hands it the keypress that
  follows: Enter to finish a rename used to answer a waiting agent with nothing. Move
  focus in a `setTimeout`.
- Windows PowerShell 5.1 drops an empty argument (`''`). Write `--flag=` instead of
  `--flag ""`.

**Svelte and the dev server**
- Runes only compile in `.svelte` and `.svelte.ts` files. In a plain `.ts`, `$state` is a
  value that never updates, with no error.
- Never export anything named `state`; it shadows the rune. The store is `appState`.
- Class names are scoped per component but still collide inside one. A twisty's `open`
  class once picked up the Open view's `.open { flex: 1 }`.
- `manager.ts` keeps terminals in module scope, so a hot update reloads the page instead.
  A pane that goes blank after an edit needs a dev server restart, not debugging.

**Agent sessions**
- The SDK's streaming input drops a message sent while a turn runs unless it carries a
  `priority`. The store queues it on the tab (`queuePrompt`) and the manager sends it when
  the tab goes idle. Send now (Ctrl+X Ctrl+S) sends the queue with `priority: 'next'`,
  so it lands at the next step without stopping the turn; `'now'` ended Claude's turn without
  marking the next one working. Codex gets it through `turn/steer`, or a new turn after a
  running one that takes no input. A steered message shares its turn's id, so rewinding
  from it drops the whole turn.
- With partial messages on, a streamed block's id is `<message id>:<index>`. The CLI then
  sends each finished block as its own assistant message, in order, so the k-th block of
  a message id is the stream with index k.
- A question or permission makes the tab idle, not working, so the Open view puts it under
  waiting and notifies once. `resolved` puts it back to working.
- A turn that ends with subagents still in the background leaves the tab working (`busy` in
  `src/agent/apply.ts`): the CLI starts another turn with their results.
- The overview and the Subagents page (`src/side/`) read subagents from their transcripts, so a
  resumed chat has them without a CLI. While either is open and the chat works they ask every 2 s (`agents`,
  `agentChat`). Claude keeps `<session>/subagents/agent-<id>.jsonl` with a `.meta.json` that
  names the call that started it; that call sits in the parent's transcript, which gives the
  nesting (`sidecar/subagents.ts`). Codex lists a thread's descendants (`thread/list` with
  `ancestorThreadId`). It encrypts the task it gives a subagent, and writes a step only when
  the step ends, so `doing` holds the running ones.
- A Claude subagent gives its report through a `SubagentHandback` call, not as text.
- An SDK session never shows the TUI's "trust this folder?" prompt. Resuming one writes a
  few hundred bytes of metadata to its transcript, as the TUI does.
- Two app-servers cannot hold one Codex thread: the second gets "already has an active
  writer". Stopping the page's browser does not end its sidecar; the next page load does.
- The app-server that loads a Codex thread (`thread/start` or `thread/resume`) holds it
  until that process exits; `thread/unsubscribe` says "unsubscribed" and keeps it. Only
  `thread/read` takes no lock. So every Codex tab reads through one shared app-server, and
  writes through its own, started with its first message and stopped when the tab closes.
- An SDK session has no task list: the CLI drops TaskCreate and TaskUpdate (and TodoWrite)
  from it. Naming them in `allowedTools` adds them back. Bare names there skip
  `canUseTool`, which is fine for tools that only keep a list.
- Claude labels each request with `CLAUDE_CODE_ENTRYPOINT`. Under the SDK it is `sdk-ts`
  or `sdk-cli`, which the 5-hour limit meters at roughly twice the CLI's rate for the same
  tokens (pingdotgg/t3code#24649; weekly limits are unaffected). `launch` in `agents.go`
  sets `atc` unless `claude.atcLabel` is false. A Pro account measured on 2026-11-04 showed
  no SDK penalty (#205), so this is insurance, not a measured fix.
- A Claude rewind needs `enableFileCheckpointing`. `rewindFiles` restores the files, but
  only a dry run lists them. The conversation then resumes at the chain entry before the
  prompt (`resumeSessionAt`). Each prompt the sidecar sends carries its own `uuid`, so it
  can be found again.
- Codex's `thread/revert` changes only the history, never files, and its response comes
  back with no turns. Read the thread with `includeTurns` afterwards.
- Codex's app-server sessions don't offer `update_plan`, so `turn/plan/updated` may never
  arrive.
- OpenCode's TUI submits on the Shift+Enter key record Codex reads as a newline, so
  `manager.ts` sends it a line feed.
- Codex's first shell command can take half a minute when `pwsh` loads a heavy profile.
  The tool line shows it running; nothing is stuck.
- The first `bun run play` after a lockfile change makes Vite re-optimize dependencies and
  reload the page once. Vite listens on 127.0.0.1, because Wails v3's dev proxy dials IPv4.

**Transcripts**
- `~/.claude/projects/<dir>` names are lossy: `D:\Coding\game_tracker_app` becomes
  `D--Coding-game-tracker-app`. Read `cwd` from the JSONL, never decode the name.
- List `*.jsonl` one level deep. `<session>/subagents/*.jsonl` would double the sessions.
- The first human message can be past line 11 or byte 47k, after file-history snapshots.
- `ai-title` often sits below the first user turn. Only an `ai-title` ends the parse early;
  stopping at the first message labels sessions that open with "." by their uuid.
- Human turns are the ones with `origin.kind == "human"`. Older files have no `origin`, so
  the `<command-name>` and `<local-command-caveat>` string checks stay as a fallback.
- `core.Resolve` strips the `\\?\` prefix that symlink resolution adds. PowerShell and
  ConPTY handle it badly, and it never string-matches a transcript's `cwd`.
- A parser change does nothing visible until the cache goes. Bump the `Version` the index
  cache writes in `internal/core/index.go`.
- Claude's `/rename` writes a `custom-title` line, and `App.RenameSession` writes the same
  line. The tail read takes the newest of it and `agent-name`, with no minimum length.
  `RenameSession` restores the file's mtime, since recency means the agent's last write.

**Tooling**
- Bash heredocs and Python here-strings eat backslashes, and backticks in a `git commit
  -m` run as commands. Write files with a real editor or the Write/Edit tools.
- Never paste a raw ESC byte into source; write "the ESC byte (0x1B)".
- `git worktree remove --force` follows a `node_modules` junction and empties the real
  folder. Delete the junction first.
- A test that waits for a string and then counts it sees one, because the echoed command
  arrives first. Make the shell build the marker, as in `'E2E_' + 'ROUNDTRIP'`.
- In the desktop build a plain GET to `/wails/runtime` calls a bound method, and Wails checks
  no origin. A frame's own policy does not stop its scripts from navigating it there, so
  `index.html` has `frame-src 'none'`. Keep it, and show pages only through `srcdoc`.
- Git cannot store an empty directory; fixtures that need one carry a `.gitkeep`.

## Development

`bun run play` runs the dev app on synthetic histories in `playground/config`;
`bun run desktop:dev` runs it on your real ones. Go edits rebuild the host, frontend
edits go through Vite. `scripts/dev-host.mjs` runs Vite and `build/bin/atc-dev.exe`, a build
without the `production` tag, which loads its page from `FRONTEND_DEVSERVER_URL`; saving a
Go file rebuilds and restarts it, and closing the window ends the session. If Vite fails
because port 1420 is taken, an earlier run left it there: stop that process. `bun run
desktop:build` writes `build/bin/atc.exe`: `wails3 generate syso` turns `build/windows`
and `wails.json`'s `info` into Windows resources, then `go build -tags production`.
`bun run desktop:package` adds the MSI and NSIS installers.

`scripts/shot.ps1` captures the window with `PrintWindow`, which works while it is covered
and never grabs another app. A capture taken mid-scroll can show torn glyphs; take another
before believing it. `scripts/sendkeys.ps1` sends real keys but takes focus.

`scripts/drive.mjs` drives the UI without focus or OS input, for agents and scripts:

```
bun scripts/drive.mjs start            # fixtures in a throwaway config; --real for ~/.claude
bun scripts/drive.mjs eval "atc.set({ ui: { corners: 'round' } })"
bun scripts/drive.mjs eval "(await atc.mod('terminal/manager.ts')).screenText(key)"
bun scripts/drive.mjs shot out.png
bun scripts/drive.mjs logs             # console errors, exceptions, rejections since load
bun scripts/drive.mjs stop
```

`start` runs Vite and builds `build/bin/atc-server.exe` with Wails v3's `server` tag: no
window, and the page and its bindings served over HTTP at `http://localhost:34115`,
proxied to Vite. Go's build cache makes an unchanged tree build in about a second, so a
start takes about 15 s. A headless Edge opens that page and talks to the same Go backend.
A hidden desktop window would not do: it renders no frames, so `requestAnimationFrame`,
which opening a terminal waits for, never fires. Native dialogs and notifications are
no-ops in the server build; check them in the desktop build. Edge opens `about:blank` first, so a prelude runs before the app's
scripts: it records errors and adds `window.atc` helpers. `atc.mod(path)` imports the
module instance the app already loaded rather than a second copy. If Vite reloads the
page while it finds dependencies, `start` replaces the Edge page, because a reload cuts
off its terminals; a later reload drops the prelude, and the next command puts it back. State lives in `%TEMP%\atc-drive`; `stop` kills only what `start`
started, and anything on ports 1420 and 34115 that runs from this checkout.

`bun run test` runs Vitest and the Go tests, including native ConPTY tests; on a fresh
checkout run `bun run build` first, since `main.go` embeds `dist/`. `bun run test:e2e`
builds a test binary in `build/e2e` and drives a real WebView2 window over WebDriver with
throwaway fixtures. It needs a desktop, and two of its tests (clipboard, Save dialog) take
focus. It saves screenshots and memory samples in `benchmarks/`. CI runs `bun run test` and
`bun run lint` on pull requests from `develop` to `main` and on pushes to `main`; other
branches skip it. Releases build from `v*` tags, then merge the tagged commit into `develop`.
