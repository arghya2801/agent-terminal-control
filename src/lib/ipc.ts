/**
 * Typed wrappers over the Go command surface. The calls are the bindings Wails generates
 * from App's methods (`bun run bindings`), so a renamed command or argument fails the check.
 */

import { App, orNull } from './bound';
import { Account as AccountModel } from '../bindings/atc/internal/core/models';
import { Options } from '../bindings/atc/internal/pty/models';
import { Channel } from './desktop';
import { localPath } from './links';
import { inOrder, joined } from './ordered';
import { viewable, viewer } from './viewed.svelte';
import type { Account, AgentProvider, Cli, ConfigFile, CostRow, IndexSnapshot, PtyEvent, Settings, SpawnOpts, StatsSnapshot } from '../types';
import type { AgentEvent } from '../../sidecar/protocol';

export { Channel };

export function ptySpawn(opts: SpawnOpts, onEvent: Channel<PtyEvent>): Promise<string> {
  onEvent.attach();
  return App.PtySpawn(Options.createFrom(opts), onEvent.name).catch((error) => { onEvent.dispose(); throw error; });
}

/** Claude accounts (#252); secrets come back masked, except from `accountSecret`. */
export function accountList(): Promise<Account[]> { return App.AccountList() as unknown as Promise<Account[]>; }
export function accountSecret(id: string): Promise<string> { return App.AccountSecret(id); }
export function accountSave(a: Account): Promise<Account> { return App.AccountSave(AccountModel.createFrom(a)) as Promise<Account>; }
export function accountRemove(id: string): Promise<void> { return App.AccountRemove(id); }
/** Runs one PowerShell command elevated, after the Windows prompt (#341). */
export function runAsAdmin(command: string, cwd: string): Promise<string> { return App.RunAsAdmin(command, cwd); }
/** Secrets kept per project (#332), without their values. */
export async function secretList(): Promise<{ project: string; name: string }[]> { return (await App.SecretList()) ?? []; }
export function secretSave(project: string, name: string, value: string): Promise<void> { return App.SecretSave(project, name, value); }
export function secretRemove(project: string, name: string): Promise<void> { return App.SecretRemove(project, name); }
/** The path of a new file with the secret; an empty value takes the kept one. */
export function secretGive(project: string, name: string, value: string, keep: boolean): Promise<string> { return App.SecretGive(project, name, value, keep); }

export const ptyWrite = joined((id: string, data: string): Promise<void> => App.PtyWrite(id, data));

/** Start a Claude or Codex session in the sidecar, resuming `session` when set. */
export function agentOpen(provider: AgentProvider, cwd: string, o: { session?: string | null; chat?: boolean; model?: string; effort?: string; account?: string }, events: Channel<AgentEvent>): Promise<string> {
  events.attach();
  return App.AgentOpen(provider, cwd, o.session ?? '', !!o.chat, o.model ?? '', o.effort ?? '', o.account ?? '', events.name).catch((error) => { events.dispose(); throw error; });
}

/** A provider's models on `events`, then an exit, without starting a session. */
export function agentCatalog(provider: AgentProvider, events: Channel<AgentEvent>): Promise<void> {
  events.attach();
  return App.AgentCatalog(provider, events.name).catch((error) => { events.dispose(); throw error; });
}

export function agentSend(id: string, op: Record<string, unknown>): Promise<void> { return App.AgentSend(id, op); }

/** Whether anything `pid` started listens on a port. */
export function servesPort(pid: number): Promise<boolean> { return App.ServesPort(pid); }

/** Hold off Windows' sleep, or stop holding it off. */
export function keepAwake(on: boolean): Promise<void> { return App.KeepAwake(on); }

export function agentClose(id: string): Promise<void> { return App.AgentClose(id); }

export function ptyResize(id: string, cols: number, rows: number): Promise<void> { return App.PtyResize(id, cols, rows); }

/** Tells Go the webview has parsed `bytes`, releasing backpressure. */
export function ptyAck(id: string, bytes: number): Promise<void> { return App.PtyAck(id, bytes); }

/** A program running under the tab's shell, or null at a bare prompt. */
export function ptyBusy(id: string): Promise<string | null> { return orNull(App.PtyBusy(id)); }

export function ptyKill(id: string): Promise<void> { return App.PtyKill(id); }

export function ptyStats(id: string): Promise<StatsSnapshot> { return App.PtyStats(id); }

export function indexSnapshot(): Promise<IndexSnapshot> { return App.IndexScan(false); }

export function indexRefresh(force = false): Promise<IndexSnapshot> { return App.IndexScan(force); }

export function settingsGet(): Promise<Settings> { return App.SettingsGet() as unknown as Promise<Settings>; }
/** Why settings.json last failed to load, or ''. */
export function settingsError(): Promise<string> { return App.SettingsError(); }

export const settingsSet = inOrder((settings: Settings): Promise<void> => App.SettingsSet(settings));

export function notesGet(): Promise<string> { return App.NotesGet(); }

export const notesSet = inOrder((text: string): Promise<void> => App.NotesSet(text));

export function openInExplorer(path: string): Promise<void> { return App.OpenInExplorer(path); }

export function configFiles(project: string): Promise<ConfigFile[]> { return App.ConfigFiles(project); }

export function subfolderConfigFiles(project: string): Promise<ConfigFile[]> { return App.SubfolderConfigFiles(project); }

export function createConfigFile(path: string, project = ''): Promise<void> { return App.CreateConfigFile(project, path); }

export function readTextFile(path: string): Promise<string> { return App.ReadTextFile(path); }

/** A page, image or table for the viewer. `have`: the version shown, which is not sent again. */
export function viewFile(path: string, have: number): Promise<{ kind: string; text: string; modified: number }> { return App.ViewFile(path, have); }

export function writeTextFile(path: string, contents: string): Promise<void> { return App.WriteTextFile(path, contents); }

export interface Release { version: string; current: string; url: string; installable: boolean }
/** The latest release when it is newer than this build, or null. */
export function newerRelease(): Promise<Release | null> { return orNull(App.NewerRelease()); }

/** Download the latest release for this kind of install, start it, and quit. */
export function installUpdate(): Promise<void> { return App.InstallUpdate(); }

/** The Claude and Codex CLIs' versions against their latest releases. */
export function cliVersions(): Promise<Cli[]> { return App.CliVersions() as Promise<Cli[]>; }

/** Updates the CLI; resolves to the end of its output. */
export function cliUpdate(provider: AgentProvider): Promise<string> { return App.CliUpdate(provider); }

/** Open an http(s) link in the default browser. */
/** No settings.json when ATC started: a new install. */
export function firstRun(): Promise<boolean> { return App.FirstRun(); }
export function appVersion(): Promise<string> { return App.Version(); }
export function openUrl(url: string): Promise<void> { return App.OpenURL(url); }
export function openPath(path: string): Promise<void> { return App.OpenPath(path); }
/** A link from rendered text: a page, image or table opens over the chat, another local path
 *  with its default app, anything else in the browser. */
export async function openLink(url: string, cwd?: string | null): Promise<void> {
  const path = localPath(url, cwd);
  if (path && viewable(path)) return void (viewer.shown = { path });
  return path ? openPath(path) : openUrl(url);
}

/** The folder from `atc --open <dir>`, once; '' when there was none (#278). */
export function takeOpen(): Promise<string> { return App.TakeOpen(); }

/** The native folder picker; null when cancelled. */
export function pickFolder(): Promise<string | null> { return orNull(App.FolderDialog()); }

/** The directory "Ask Claude" and chats run in; created if missing. */
export function scratchDir(): Promise<string> { return App.ScratchDir(); }

/** Writes text to a path the user picked in the save dialog. */

/** Opens settings.json in the user's default editor, creating it if needed. */
export function openSettingsFile(): Promise<void> { return App.OpenSettingsFile(); }

/** Token use and list-price cost per (UTC hour, project, model), across all transcripts. */
export function usageCosts(): Promise<CostRow[]> { return App.UsageCosts(); }
/** Why those rows lack older sessions, or ''. */
export function usageHistoryError(): Promise<string> { return App.UsageHistoryError(); }

/** Each session's context window on its latest request, by `provider:sessionId`. */
export function usageContext(): Promise<Record<string, { used: number; window: number; first?: number }>> { return App.UsageContext(); }
export function modelInputPrices(models: string[]): Promise<Record<string, number>> { return App.ModelInputPrices(models); }

/** Theme files in the config directory's `themes/` folder, unvalidated. */
/** The program running the agent sidecar, or '' before the first chat. */
export function agentRuntimeInUse(): Promise<string> { return App.AgentRuntimeInUse(); }

export function listThemes(): Promise<{ stem: string; palette: unknown }[]> { return App.ListThemes(); }
/** Saves a theme as themes/<name>.json and returns the file's stem. */
export function saveTheme(name: string, theme: Record<string, unknown>): Promise<string> { return App.SaveTheme(name, theme); }
/** user.css from the config directory, '' when there is none. */
export function userCss(): Promise<string> { return App.UserCSS(); }

/** Plan limits as `/usage` shows them. Shape belongs to the API, so kept loose. */
export function claudeUsage(): Promise<Record<string, unknown>> { return App.ClaudeUsage(); }

/** ATC's version, its settings and log paths and last log lines, for an agent. */
export function atcInfo(): Promise<string> { return App.AtcInfo(); }

/** One line in atc.log in the config folder. */
export function appendLog(line: string): Promise<void> { return App.AppendLog(line); }

/** The PowerShells installed, as paths, Windows PowerShell first. */
export function shells(): Promise<string[]> { return App.Shells(); }

/** With `chat`, the agent starts with the chat arguments from settings: no tools for Claude, a read-only sandbox for Codex. */
/** `run`: it is about to run, not only copied. */
export function agentCommand(provider: AgentProvider, sessionId: string | null = null, chat = false, task = '', run = true): Promise<string> { return App.AgentCommand(provider, sessionId ?? '', chat, task, run); }
export function signInCommand(): Promise<string> { return App.SignInCommand(); }

export interface GitChanges { files: number; insertions: number; deletions: number; untracked: number; /** The commit, when no branch is checked out. */ branch: string }

/** What changed in a working tree since HEAD; null outside git. */
export function gitChanges(dir: string): Promise<GitChanges | null> { return orNull(App.GitChanges(dir)); }

/** Everything uncommitted in `dir`'s repository, as a git patch; null outside git. */
export function gitDiff(dir: string): Promise<{ text: string; truncated: boolean } | null> { return orNull(App.GitDiff(dir)); }

export interface Machine { cpu: number; memoryUsed: number; memoryTotal: number; drive: string; diskUsed: number; diskTotal: number }
/** How busy this computer is, and how full the drive that holds `dir`. */
export function machine(dir: string): Promise<Machine> { return App.Machine(dir); }

/** A file or folder on the Free disk space page. An empty `kind` cannot be deleted; storage.go lists the rest. */
export interface StorageEntry { name: string; path: string; dir: boolean; size: number; files: number; modified: number; kind: string; note: string }
/** The folders ATC and the agents fill, without their sizes. */
export async function storageRoots(): Promise<StorageEntry[]> { return (await App.StorageRoots()) ?? []; }
/** What is in a folder, largest first. */
export async function storageFolder(path: string): Promise<StorageEntry[]> { return (await App.StorageFolder(path)) ?? []; }
/** Files made again when needed, and temporary ones unchanged for a week. */
export function storageScan(force: boolean): Promise<void> { return App.StorageScan(force); }

export async function storageSuggested(): Promise<StorageEntry[]> { return (await App.StorageSuggested()) ?? []; }
/** Answers with what could not be deleted. */
export async function storageDelete(paths: string[], forGood: boolean): Promise<{ path: string; error: string }[]> { return (await App.StorageDelete(paths, forGood)) ?? []; }

export interface PullRequest { number: number; title: string; url: string; state: string; isDraft: boolean; baseRefName: string; passed: number; failed: number; pending: number }
/** The pull request of `dir`'s branch, through the GitHub CLI; null when there is none to show. */
export function pullRequest(dir: string): Promise<PullRequest | null> { return orNull(App.PullRequest(dir)); }

/** The last turns of a session's transcript, read without starting it. */
export function sessionPreview(file: string): Promise<{ role: 'user' | 'assistant' | 'tool'; text: string }[]> { return App.SessionPreview(file) as never; }

/** Sessions whose prompts or replies contain `query`, newest first, one hit each. */
export function searchTranscripts(query: string): Promise<{ session: string; role: string; snippet: string; time: string }[]> { return App.SearchTranscripts(query); }

/** A short name for a session from the model chosen in settings. */
export function describeSession(file: string): Promise<string> { return App.DescribeSession(file); }
export function suggestSessionName(file: string): Promise<string> { return App.SuggestSessionName(file); }

/** Titles a Claude session as /rename does, in its transcript (#295). */
export function renameSession(file: string, name: string): Promise<void> { return App.RenameSession(file, name); }

/** Sends Claude a greeting so the 5-hour limit window starts (#310). */
export function warmClaude(): Promise<void> { return App.WarmClaude(); }

/** Every plan-limit reading of the last 8 days, oldest first, as each endpoint returned it. */
export function limitsHistory(): Promise<{ t: number; provider: 'claude' | 'codex'; body: Record<string, unknown> }[]> { return App.LimitsHistory() as never; }

/** Null when the Codex CLI is not installed. */
export function codexUsage(): Promise<Record<string, unknown> | null> { return orNull(App.CodexUsage()); }
export function codexUsageStop(): Promise<void> { return App.CodexUsageStop(); }
