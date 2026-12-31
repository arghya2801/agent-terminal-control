<script lang="ts" module>
  /** The tab Settings last showed, while ATC runs. */
  let lastTab = 's-general';
</script>

<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import { enabledAgents, providerName, PROVIDERS, sessionKey, setAgent } from '../lib/agents';
  import { fuzzyScore } from '../lib/fuzzy';
  import Page from '../lib/Page.svelte';
  import SectionNav from '../lib/SectionNav.svelte';
  import AccountsSection from './AccountsSection.svelte';
  import ClaudeSection from './ClaudeSection.svelte';
  import ConfigSection from './ConfigSection.svelte';
  import KeysSection from './KeysSection.svelte';
  import SecretsSection from './SecretsSection.svelte';
  import StorageSection from './StorageSection.svelte';
  import ProfilesRow from './ProfilesRow.svelte';
  import ThemeEditor from './ThemeEditor.svelte';
  import { findTheme } from '../lib/themes';
  import CliUpdate from '../lib/CliUpdate.svelte';
  import { checkClis, cliState } from '../lib/clis.svelte';
  import { HIDEABLE } from '../lib/hide';
  import { agentRuntimeInUse, appVersion, openSettingsFile, openUrl, shells } from '../lib/ipc';
  import { accountState, appState, refresh, saveSettings, themeState } from '../lib/stores.svelte';
  import { cssVariables } from '../lib/theme';
  import type { Account, AgentProvider, Settings } from '../types';

  let { onClose, onSetup, onSignIn, onConnect, project = '', section, openIds = [] }: { onClose: () => void; onSetup: () => void; onSignIn: (a: Account) => void; onConnect: () => void; project?: string; /** Opens on this section. */ section?: string; /** The sessions open in tabs. */ openIds?: string[] } = $props();

  const SECTIONS = [
    { id: 's-general', label: 'General' },
    { id: 's-accounts', label: 'Accounts' },
    { id: 's-secrets', label: 'Secrets' },
    { id: 's-appearance', label: 'Appearance' },
    { id: 's-chat', label: 'Chat' },
    { id: 's-show', label: 'Show' },
    { id: 's-terminal', label: 'Terminal' },
    { id: 's-sidebar', label: 'Sidebar' },
    { id: 's-agents', label: 'Agents' },
    { id: 's-claude', label: 'Claude' },
    { id: 's-cost', label: 'Cost' },
    { id: 's-config', label: 'Config' },
    { id: 's-names', label: 'Names' },
    { id: 's-keys', label: 'Keyboard' },
    { id: 's-storage', label: 'Storage' },
    { id: 's-advanced', label: 'Advanced' },
    { id: 's-about', label: 'About' },
  ];

  /** What the fields show. Saved a moment after each edit, cleaned up on the way out. */
  let draft = $state<Settings | null>(
    appState.settings ? structuredClone($state.snapshot(appState.settings)) : null,
  );
  // Arguments are edited one per line. A blank line is dropped, so an empty argument,
  // as in Claude's `--tools ""`, is written as "".
  let installed = $state<string[]>([]);
  onMount(() => void shells().then((s) => (installed = s), () => {}));
  let version = $state('');
  onMount(() => void appVersion().then((v) => (version = v), () => {}));
  let runtimeInUse = $state('');
  onMount(() => void agentRuntimeInUse().then((r) => (runtimeInUse = r), () => {}));
  const shellName = (v: string) =>
    v === 'powershell' || /WindowsPowerShell/i.test(v) ? 'Windows PowerShell 5.1'
    : /7-preview/i.test(v) ? 'PowerShell 7 Preview'
    : /WindowsApps/i.test(v) ? 'PowerShell 7 (Microsoft Store)'
    : 'PowerShell 7';

  const joinArgs =(args: string[] | undefined) => (args ?? []).map((a) => (a === '' ? '""' : a)).join('\n');
  function splitArgs(s: string): string[] {
    return s
      .split('\n')
      .map((arg) => arg.trim())
      .filter((arg) => arg.length > 0)
      .map((arg) => (arg === '""' || arg === "''" ? '' : arg));
  }
  const argsOf = (p: AgentProvider) => {
    const a: { args?: string[]; resumeArgs?: string[]; chatArgs?: string[] } | undefined = appState.settings?.[p];
    return { args: joinArgs(a?.args), resumeArgs: joinArgs(a?.resumeArgs), chatArgs: joinArgs(a?.chatArgs) };
  };
  /** Each agent's argument boxes, as typed. */
  let texts = $state({ claude: argsOf('claude'), codex: argsOf('codex'), opencode: argsOf('opencode') });
  const EFFORTS: Record<AgentProvider, string[]> = { claude: ['low', 'medium', 'high', 'xhigh', 'max'], codex: ['minimal', 'low', 'medium', 'high', 'xhigh'], opencode: ['low', 'medium', 'high', 'xhigh', 'max'] };
  let saved = $state(false);
  let editingTheme = $state(false);
  const projects = $derived(appState.index.projects.filter((p) => p.path && p.exists));

  /** Three swatches per theme: the chrome, the accent and the foreground. */
  function swatches(name: string) {
    const t = themeState.themes.find((x) => x.name === name);
    if (!t) return [];
    const v = cssVariables(t);
    return [t.background, v['--accent'], t.foreground];
  }

  const UPDATE_HOURS: [number, string][] = [[6, 'Every 6 hours'], [12, 'Every 12 hours'], [24, 'Every day'], [72, 'Every 3 days'], [168, 'Every week']];

  const clamp = (n: number, lo: number, hi: number, fallback: number) =>
    Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fallback;

  /** The draft as it goes to disk: numbers clamped, blanks back to their defaults. */
  function cleaned(draft: Settings): Settings {
    const agent = (p: AgentProvider) => ({ command: draft[p].command.trim() || p, args: splitArgs(texts[p].args), resumeArgs: splitArgs(texts[p].resumeArgs) });
    return {
      ...draft,
      ui: {
        ...draft.ui,
        sessionsPerProject: clamp(draft.ui.sessionsPerProject, 1, 500, 15),
        sidebarWidth: clamp(draft.ui.sidebarWidth, 160, 800, 260),
        updateHours: clamp(draft.ui.updateHours, 1, 8760, 24),
        toastSeconds: clamp(draft.ui.toastSeconds, 1, 60, 6),
        limitsRefreshSec: clamp(draft.ui.limitsRefreshSec, 15, 3600, 300),
        codexRefreshSec: clamp(draft.ui.codexRefreshSec, 15, 3600, 300),
        chatFontSize: clamp(draft.ui.chatFontSize, 9, 24, 13),
        fontSize: clamp(draft.ui.fontSize, 9, 24, 13),
        chatWidth: draft.ui.chatWidth ? clamp(draft.ui.chatWidth, 400, 2000, 0) : 0,
        chatLineHeight: Number.isFinite(draft.ui.chatLineHeight) ? Math.min(2.2, Math.max(1.2, draft.ui.chatLineHeight)) : 1.6,
        userBubbleWidth: clamp(draft.ui.userBubbleWidth, 30, 100, 85),
      },
      agent: { ...draft.agent, idleStopMinutes: clamp(draft.agent.idleStopMinutes, 0, 1440, 10) },
      terminal: {
        ...draft.terminal,
        fontSize: clamp(draft.terminal.fontSize, 6, 48, 13),
        scrollback: clamp(draft.terminal.scrollback, 0, 1_000_000, 10_000),
        lineHeight: Number.isFinite(draft.terminal.lineHeight) ? Math.min(2, Math.max(1, draft.terminal.lineHeight)) : 1,
        gpuTabs: clamp(draft.terminal.gpuTabs, 0, 12, 4),
      },
      codex: {
        ...draft.codex,
        ...agent('codex'),
        chatArgs: splitArgs(texts.codex.chatArgs),
        homeDir: draft.codex.homeDir?.trim() || null,
      },
      claude: {
        ...draft.claude,
        ...agent('claude'),
        chatArgs: splitArgs(texts.claude.chatArgs),
        scratchDir: draft.claude.scratchDir?.trim() || null,
      },
      opencode: { ...draft.opencode, ...agent('opencode') },
      projects: {
        ...draft.projects,
        claudeProjectsDir: draft.projects.claudeProjectsDir?.trim() || null,
      },
    };
  }

  /** What the fields held at the last save, so a save writes only what was edited since. */
  let base = draft && cleaned(draft);

  /**
   * The draft is not rewritten with the cleaned copy: a width typed as "3" on the way to
   * "300" would be snapped to 160 mid-keystroke. Only edited fields are written, onto the
   * current settings, so a change made elsewhere while the panel is open stays.
   */
  async function save() {
    clearTimeout(pending);
    const prev = appState.settings;
    if (!draft || !prev || !base) return;
    const edited: Record<string, any> = cleaned(draft);
    const was: Record<string, any> = base;
    const next: Record<string, any> = structuredClone($state.snapshot(prev));
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    for (const [section, value] of Object.entries(edited)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const [k, v] of Object.entries(value)) if (!same(v, was[section]?.[k])) next[section] = { ...next[section], [k]: v };
      } else if (!same(value, was[section])) next[section] = value;
    }
    base = edited as Settings;
    if (same(next, prev)) return;
    await saveSettings(next as Settings);
    // Renames and the projects directory only show up after a rescan, which is not free.
    const scanned = (s: Settings) => JSON.stringify([s.projects.names, s.projects.sessionNames, s.projects.claudeProjectsDir]);
    if (scanned(next as Settings) !== scanned(prev)) await refresh();
    saved = true;
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => (saved = false), 1500);
  }

  let pending: ReturnType<typeof setTimeout> | undefined;
  let savedTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    // Read everything that is saved, so any edit schedules a save.
    void JSON.stringify(draft);
    void JSON.stringify(texts);
    pending = setTimeout(() => void save(), 300);
    return () => clearTimeout(pending);
  });
  // Closing writes whatever is still waiting.
  onDestroy(() => void save());

  function removeName(field: 'names' | 'sessionNames', id: string) {
    if (!draft) return;
    const map = { ...draft.projects[field] };
    delete map[id];
    draft.projects[field] = map;
  }

  /**
   * One section shows at a time, the tab. A search looks through every section instead: a
   * row shows when its label fuzzily matches, or when every word typed is in, or fuzzily
   * matches a word of, its label, hint and options. A section with no row left hides its heading. Rows are a grid's cells,
   * two per row (three in Agents, under a header row of its own).
   */
  // Back from Get a token, the new account waits in the Accounts tab.
  let tab = $state(accountState.draft ? 's-accounts' : untrack(() => section ?? lastTab));
  let query = $state('');
  function pick(id: string) {
    tab = lastTab = id;
    query = '';
    body?.closest('.page')?.scrollTo({ top: 0 });
  }
  let search = $state<HTMLInputElement>();
  let body = $state<HTMLElement>();
  let matches = $state(true);
  onMount(() => search?.focus());
  $effect(() => {
    const q = query.trim().toLowerCase();
    if (!body || !draft) return;
    const words = q.split(/\s+/);
    const show = (el: Element, on: boolean) => ((el as HTMLElement).style.display = on ? '' : 'none');
    let any = false;
    for (const h of body.querySelectorAll('h2')) {
      let found = false;
      // Without a search, the other tabs' sections hide whole.
      const off = !q && h.id !== tab;
      for (let el = h.nextElementSibling; el && el.tagName !== 'H2'; el = el.nextElementSibling) {
        if (off) {
          show(el, false);
          continue;
        }
        if (!el.matches('.grid, .agents')) {
          show(el, !q);
          found ||= !q;
          continue;
        }
        const cols = el.matches('.agents') ? 1 + PROVIDERS.length : 2;
        const cells = [...el.children];
        const first = el.matches('.agents') ? cols : 0;
        let rows = 0;
        for (let i = first; i < cells.length; i += cols) {
          const row = cells.slice(i, i + cols);
          const text = `${h.textContent} ${row.map((r) => r.textContent).join(' ')}`.toLowerCase();
          const tokens = text.split(/[^\p{L}\p{N}]+/u);
          const hit = !q || fuzzyScore(row[0].textContent ?? '', q) !== null || words.every((w) => text.includes(w) || tokens.some((t) => fuzzyScore(t, w) !== null));
          for (const cell of row) show(cell, hit);
          if (hit) rows++;
        }
        for (const cell of cells.slice(0, first)) show(cell, rows > 0);
        show(el, rows > 0);
        found ||= rows > 0;
      }
      show(h, found);
      any ||= found;
    }
    matches = any;
  });

  function sessionLabel(id: string): string {
    const shortId = id.slice(id.indexOf(':') + 1, id.indexOf(':') + 9);
    for (const p of appState.index.projects) {
      if (p.sessions.some((s) => sessionKey(s) === id)) return `${p.name} · ${shortId}`;
    }
    return shortId;
  }
</script>

{#snippet useAgent(provider: AgentProvider)}
  {@const on = enabledAgents(draft)}
  <div class="check"><input type="checkbox" aria-label="Use {providerName(provider)}" checked={on.includes(provider)} disabled={on.length === 1 && on.includes(provider)} onchange={(e) => draft && setAgent(draft, provider, e.currentTarget.checked)} /></div>
{/snippet}

{#snippet cliVersion(provider: AgentProvider)}
  {@const c = cliState.list.find((x) => x.provider === provider)}
  <div class="muted" title={c?.path}>
    {#if !c}Not checked{:else if c.missing}Not installed{:else}{c.installed || 'Unknown'}{c.outdated ? `, latest ${c.latest}` : c.latest && c.installed ? ', up to date' : ''}{#if c.outdated}{' '}<CliUpdate cli={c} />{/if}{/if}
  </div>
{/snippet}

<Page title="Settings" modal {onClose}>
  {#snippet actions()}
    {#if saved}<span class="muted saved">Saved</span>{/if}
    <input
      class="search"
      type="search"
      placeholder="Search settings"
      aria-label="Search settings"
      bind:this={search}
      bind:value={query}
      onkeydown={(e) => e.key === 'Escape' && query && (e.stopPropagation(), (query = ''))}
    />
    <button class="btn" onclick={() => openSettingsFile()}>Open settings.json</button>
  {/snippet}
  {#if !draft}
    <p class="err">Settings could not be loaded.</p>
  {:else}
    {#if query.trim() && !matches}<p class="muted none">No settings match “{query.trim()}”.</p>{/if}
    <div class="body" bind:this={body}>
    <SectionNav sections={SECTIONS} current={query.trim() ? null : tab} onPick={pick}>
      <h2 id="s-general">General</h2>
      <div class="grid">
        <label for="setup">Setup</label>
        <div class="check">
          <button id="setup" class="btn" onclick={onSetup}>Open setup</button>
          <span class="muted">Which agents you use, their CLIs, and a few common settings</span>
        </div>
        <label for="rt">Restore tabs</label>
        <label class="check">
          <input id="rt" type="checkbox" bind:checked={draft.ui.restoreTabs} />
          <span class="muted">Reopen last time's tabs on launch; agent sessions resume</span>
        </label>
        <label for="av">Agent tabs open as</label>
        <div>
          <select id="av" bind:value={draft.ui.agentView}>
            <option value="chat">Chat</option>
            <option value="terminal">Terminal</option>
          </select>
          <span class="muted hint">The same CLI and session either way: the chat, or the CLI's own screen. Ctrl+` or Ctrl+Shift+M switches a tab.</span>
        </div>
        <label for="nt">Notifications</label>
        <label class="check">
          <input id="nt" type="checkbox" bind:checked={draft.ui.notifications} />
          <span class="muted">When a background session finishes or needs you and ATC is not focused</span>
        </label>
        <label for="nf">Notify when</label>
        <div class="check">
          <label class="check"><input id="nf" type="checkbox" bind:checked={draft.ui.notifyFinished} /> An agent finishes</label>
          <label class="check"><input type="checkbox" bind:checked={draft.ui.notifyAsking} /> An agent asks a question or for permission</label>
        </div>
        <label for="sawr">Stop at weekly reset</label>
        <label class="check">
          <input id="sawr" type="checkbox" bind:checked={draft.ui.stopAtWeeklyReset} />
          <span class="muted">Stop every working agent a few minutes before Claude's weekly limit resets</span>
        </label>
        <label for="war">Start the next window</label>
        <label class="check">
          <input id="war" type="checkbox" bind:checked={draft.ui.warmAtReset} />
          <span class="muted">Send Claude a greeting just after the 5-hour limit resets, so the next window is already running</span>
        </label>
        <label for="rar">Resume at limit reset</label>
        <label class="check">
          <input id="rar" type="checkbox" bind:checked={draft.agent.resumeAtReset} />
          <span class="muted">When the plan limit stops a chat, tell the agent to continue once it resets. Off, the chat offers it instead</span>
        </label>
        <label for="kaw">Keep Windows awake</label>
        <label class="check">
          <input id="kaw" type="checkbox" bind:checked={draft.ui.keepAwake} />
          <span class="muted">Windows does not go to sleep by itself while an agent works, on battery too. The screen still turns off</span>
        </label>
        <label for="ism">Stop idle agents after</label>
        <div>
          <input id="ism" type="number" min="0" max="1440" bind:value={draft.agent.idleStopMinutes} />
          <span class="muted hint">minutes, to free memory. The chat stays open and its next message starts the agent again. 0 never stops them</span>
        </div>
        <label for="slf">Slash focuses chat</label>
        <label class="check">
          <input id="slf" type="checkbox" bind:checked={draft.ui.slashFocus} />
          <span class="muted">Pressing / outside a text box or terminal puts the cursor in the agent tab's chat box</span>
        </label>
        <label for="srf">Recent commands first</label>
        <label class="check">
          <input id="srf" type="checkbox" bind:checked={draft.ui.slashRecentFirst} />
          <span class="muted">The / menu lists the commands you used last at the top</span>
        </label>
        <label for="sug">Suggest the next message</label>
        <label class="check">
          <input id="sug" type="checkbox" bind:checked={draft.agent.suggestions} />
          <span class="muted">After a turn, the empty chat box shows what Claude expects you to say next. Uses a few tokens. From the next session</span>
        </label>
        <label for="atct">ATC tools</label>
        <label class="check">
          <input id="atct" type="checkbox" bind:checked={draft.agent.atcTools} />
          <span class="muted">Agents in chats can draw pages in the chat, read ATC's version and logs, and work with other tabs: list and read them, and with your permission start and message agents. They ask for tokens in a private card, and for single commands as administrator. From the next session</span>
        </label>
        <label for="aap">Always allow in project</label>
        <label class="check">
          <input id="aap" type="checkbox" bind:checked={draft.agent.alwaysAllowProject} />
          <span class="muted">Claude's permission cards offer a button that saves the rule to the project's .claude/settings.local.json</span>
        </label>
      </div>

      <h2 id="s-accounts">Claude accounts</h2>
      <AccountsSection bind:account={draft.claude.account} {onSignIn} />

      <h2 id="s-secrets">Secrets</h2>
      <SecretsSection />

      <h2 id="s-appearance">Appearance</h2>
      <div class="grid">
        <label for="th">Theme</label>
        <div>
          <select id="th" bind:value={draft.ui.theme}>
            {#each themeState.themes as t (t.name)}
              <option value={t.name}>{t.name}</option>
            {/each}
          </select>
          <span class="swatches" aria-hidden="true">
            {#each swatches(draft.ui.theme) as colour, i (i)}
              <span class="swatch" style="background: {colour}"></span>
            {/each}
          </span>
          <button class="btn" onclick={() => (editingTheme = true)}>Edit…</button>
          <div class="muted hint">Applies as you pick. More themes: any terminal palette in <code>themes/</code> beside <code>settings.json</code>.</div>
        </div>
        <label for="pf">Profiles</label>
        <ProfilesRow bind:ui={draft.ui} />
        <label for="an">Animations</label>
        <div>
          <select id="an" bind:value={draft.ui.animations}>
            <option value="system">Follow Windows</option>
            <option value="on">On</option>
            <option value="off">Off</option>
          </select>
          <span class="muted hint">Windows: Accessibility &gt; Visual effects</span>
        </div>
        <label for="as">Animation speed</label>
        <div class="check">
          <input id="as" type="range" min="0.5" max="3" step="0.25" bind:value={draft.ui.animationSpeed} />
          <span class="speed">{draft.ui.animationSpeed}×</span>
          {#if draft.ui.animationSpeed !== 1}
            <button class="btn" onclick={() => draft && (draft.ui.animationSpeed = 1)}>Reset</button>
          {/if}
        </div>
        <label for="zm">Zoom</label>
        <input id="zm" type="number" min="0.5" max="3" step="0.1" bind:value={draft.ui.zoom} />
        <label for="uf">App font</label>
        <input id="uf" class="wide" placeholder="Segoe UI" bind:value={draft.ui.fontFamily} />
        <label for="ufs">Text size</label>
        <input id="ufs" type="number" min="9" max="24" bind:value={draft.ui.fontSize} />
        <label for="crn">Corners</label>
        <select id="crn" bind:value={draft.ui.corners}>
          <option value="square">Square</option>
          <option value="default">Default</option>
          <option value="round">Round</option>
        </select>
        <label for="sbs">Sidebar side</label>
        <select id="sbs" bind:value={draft.ui.sidebarSide}>
          <option value="left">Left</option>
          <option value="right">Right</option>
        </select>
        <label for="tbp">Tab bar position</label>
        <select id="tbp" disabled={!draft.ui.showTabBar} bind:value={draft.ui.tabBarPosition}>
          <option value="top">Top</option>
          <option value="bottom">Bottom</option>
        </select>
        <label for="tcb">Tab close button</label>
        <select id="tcb" bind:value={draft.ui.tabClose}>
          <option value="always">Always</option>
          <option value="hover">On hover</option>
          <option value="never">Never</option>
        </select>
        <label for="ac">Accent colour</label>
        <div class="check">
          <input id="ac" type="color" value={draft.ui.accent || swatches(draft.ui.theme)[1] || '#539bf5'} oninput={(e) => draft && (draft.ui.accent = e.currentTarget.value)} />
          {#if draft.ui.accent}
            <button class="btn" onclick={() => draft && (draft.ui.accent = '')}>Use the theme's</button>
          {:else}
            <span class="muted">The theme's. Buttons, links and highlights; terminals keep their own colours</span>
          {/if}
        </div>
        <label for="bd">Backdrop</label>
        <div>
          <select id="bd" bind:value={draft.ui.backdrop}>
            <option value="mica">Mica</option>
            <option value="acrylic">Acrylic</option>
            <option value="solid">Solid</option>
          </select>
          <span class="muted hint">Mica and Acrylic let the desktop show faintly through the sidebar. A change between them applies from the next launch</span>
        </div>
        <label for="ss">State shapes</label>
        <label class="check">
          <input id="ss" type="checkbox" bind:checked={draft.ui.stateShapes} />
          <span class="muted">A shape for each tab state as well as a colour: square working, triangle stopped, diamond asking, ring idle</span>
        </label>
      </div>

      <h2 id="s-chat">Chat</h2>
      <div class="grid">
        <label for="cfs2">Chat text size</label>
        <input id="cfs2" type="number" min="9" max="24" bind:value={draft.ui.chatFontSize} />
        <label for="cff">Chat font</label>
        <input id="cff" class="wide" placeholder="The app's font" bind:value={draft.ui.chatFontFamily} />
        <label for="cw">Chat width</label>
        <div>
          <input id="cw" type="number" min="0" max="2000" step="50" bind:value={draft.ui.chatWidth} />
          <span class="muted hint">px. 0 uses the full width</span>
        </div>
        <label for="clh">Line height</label>
        <input id="clh" type="number" min="1.2" max="2.2" step="0.05" bind:value={draft.ui.chatLineHeight} />
        <label for="csp">Spacing</label>
        <select id="csp" bind:value={draft.ui.chatSpacing}>
          <option value="compact">Compact</option>
          <option value="comfortable">Comfortable</option>
          <option value="spacious">Spacious</option>
        </select>
        <label for="ub">Your messages</label>
        <select id="ub" bind:value={draft.ui.userBubble}>
          <option value="right">Right</option>
          <option value="left">Left</option>
        </select>
        <label for="ubw">Your message width</label>
        <div>
          <input id="ubw" type="number" min="30" max="100" step="5" bind:value={draft.ui.userBubbleWidth} />
          <span class="muted hint">%</span>
        </div>
        <label for="cwr">Wrap code</label>
        <label class="check">
          <input id="cwr" type="checkbox" bind:checked={draft.ui.codeWrap} />
          <span class="muted">Wrap long lines in code blocks instead of scrolling</span>
        </label>
        <label for="cdf">Code font</label>
        <input id="cdf" class="wide" placeholder="The terminal's font" bind:value={draft.ui.codeFontFamily} />
        <label for="cto">Tool calls start open</label>
        <label class="check">
          <input id="cto" type="checkbox" bind:checked={draft.ui.toolsOpen} />
        </label>
        <label for="cth">Thinking starts open</label>
        <label class="check">
          <input id="cth" type="checkbox" bind:checked={draft.ui.thinkingOpen} />
        </label>
      </div>

      <h2 id="s-show">Show</h2>
      <div class="grid">
        <label for="stb">Tab bar</label>
        <label class="check">
          <input id="stb" type="checkbox" bind:checked={draft.ui.showTabBar} />
          <span class="muted">Show tabs across the top, as well as in the sidebar's Open view</span>
        </label>
        <label for="urt">Usage reset time</label>
        <label class="check">
          <input id="urt" type="checkbox" bind:checked={draft.ui.usageResetTime} />
          <span class="muted">Show when the 5-hour limit resets, beside the usage chip</span>
        </label>
        <label for="mkh">Mode key hint</label>
        <label class="check">
          <input id="mkh" type="checkbox" bind:checked={draft.ui.showModeKeyHint} />
          <span class="muted">Show Alt+M beside the permission mode chip</span>
        </label>
        <label for="htc">Tool calls</label>
        <label class="check">
          <input id="htc" type="checkbox" bind:checked={draft.ui.hideToolCalls} />
          <span class="muted">Hide tool calls in chat and show only the agent's text</span>
        </label>
        <label for="ssa">Subagent steps</label>
        <label class="check">
          <input id="ssa" type="checkbox" bind:checked={draft.agent.showSubagents} />
          <span class="muted">A Claude subagent's own steps show under its Agent call. From the next session</span>
        </label>
        <label for="og">Output graph</label>
        <label class="check">
          <input id="og" type="checkbox" bind:checked={draft.ui.outputGraph} />
          <span class="muted">Five minutes of output beside each row in the Open view</span>
        </label>
        <label for="rp">Open view rows show</label>
        <div class="check">
          <label class="check"><input id="rp" type="checkbox" bind:checked={draft.ui.rowProject} /> Project</label>
          <label class="check"><input type="checkbox" bind:checked={draft.ui.rowState} /> State and time</label>
          <label class="check"><input type="checkbox" bind:checked={draft.ui.rowContext} /> Context used</label>
        </div>
        {#each HIDEABLE as g (g.area)}
          <label for="hide-{g.items[0].id}">{g.area}</label>
          <div class="check wrap">
            {#each g.items as it, i (it.id)}
              <label class="check">
                <input
                  id={i === 0 ? `hide-${it.id}` : undefined}
                  type="checkbox"
                  checked={!draft.ui.hide.includes(it.id)}
                  onchange={(e) => draft && (draft.ui.hide = e.currentTarget.checked ? draft.ui.hide.filter((x) => x !== it.id) : [...draft.ui.hide, it.id])}
                />
                {it.label}
              </label>
            {/each}
          </div>
        {/each}
      </div>

      <h2 id="s-terminal">Terminal</h2>
      <div class="grid">
        <label for="ff">Font family</label>
        <input id="ff" class="wide" bind:value={draft.terminal.fontFamily} />
        <label for="fs">Font size</label>
        <input id="fs" type="number" min="6" max="48" bind:value={draft.terminal.fontSize} />
        <label for="sb">Scrollback lines</label>
        <input id="sb" type="number" min="0" step="1000" bind:value={draft.terminal.scrollback} />
        <label for="cs">Cursor</label>
        <div class="check">
          <select id="cs" bind:value={draft.terminal.cursorStyle}>
            <option value="bar">Bar</option>
            <option value="block">Block</option>
            <option value="underline">Underline</option>
          </select>
          <label class="check"><input type="checkbox" bind:checked={draft.terminal.cursorBlink} /> Blink</label>
        </div>
        <label for="lh">Line height</label>
        <input id="lh" type="number" min="1" max="2" step="0.05" bind:value={draft.terminal.lineHeight} />
      </div>

      <h2 id="s-sidebar">Sidebar</h2>
      <div class="grid">
        <label for="spp">Sessions per project</label>
        <input id="spp" type="number" min="1" max="500" bind:value={draft.ui.sessionsPerProject} />
        <label for="sw">Width (px)</label>
        <input id="sw" type="number" min="160" max="800" step="10" bind:value={draft.ui.sidebarWidth} />
        <label for="dsv">Start on</label>
        <select id="dsv" bind:value={draft.ui.defaultSidebarView}>
          <option value="open">Open tabs</option>
          <option value="sessions">Sessions</option>
        </select>
        <label for="ogr">Group Open by</label>
        <select id="ogr" bind:value={draft.ui.openGroup}>
          <option value="state">State</option>
          <option value="project">Project</option>
        </select>
        <label for="den">Density</label>
        <select id="den" bind:value={draft.ui.sidebarDensity}>
          <option value="comfortable">Comfortable</option>
          <option value="compact">Compact</option>
        </select>
        <label for="ssg">Scratch and chats</label>
        <label class="check">
          <input id="ssg" type="checkbox" bind:checked={draft.ui.showScratchGroup} />
          <span class="muted">Show scratch sessions and chats at the top of Sessions</span>
        </label>
        <label for="gs">Group subfolders</label>
        <label class="check">
          <input id="gs" type="checkbox" bind:checked={draft.ui.groupSubfolders} />
          <span class="muted">Show subfolder sessions under their parent project</span>
        </label>
        <label for="gb">Group by branch</label>
        <label class="check">
          <input id="gb" type="checkbox" bind:checked={draft.ui.groupByBranch} />
          <span class="muted">Group each project's sessions by git branch</span>
        </label>
        <label for="iw">Idle warning</label>
        <div class="check">
          <label class="check"><input id="iw" type="checkbox" bind:checked={draft.ui.idleWarn} /> <span class="muted">Highlight Open view times after</span></label>
          <input type="number" min="1" aria-label="Idle warning minutes" bind:value={draft.ui.idleWarnMinutes} disabled={!draft.ui.idleWarn} />
          <span class="muted">minutes</span>
          <input type="color" aria-label="Idle warning colour" value={draft.ui.idleWarnColor || getComputedStyle(document.documentElement).getPropertyValue('--warn').trim()} oninput={(e) => draft && (draft.ui.idleWarnColor = e.currentTarget.value)} disabled={!draft.ui.idleWarn} />
          {#if draft.ui.idleWarnColor}<button class="btn" onclick={() => draft && (draft.ui.idleWarnColor = '')}>Use the theme's</button>{/if}
        </div>
        <label for="ta">Task box</label>
        <div class="check">
          <select id="ta" aria-label="Task box agent" bind:value={draft.ui.taskAgent}>
            {#each PROVIDERS as p (p)}<option value={p}>{providerName(p)}</option>{/each}
          </select>
          <span class="muted">in</span>
          <select aria-label="Task box project" bind:value={draft.ui.taskProject}>
            <option value="">This tab's project</option>
            {#each projects as p (p.key)}<option value={p.key}>{p.name}</option>{/each}
          </select>
        </div>
      </div>

      <h2 id="s-agents">Agents</h2>
      <div class="agents">
        <span></span>
        {#each PROVIDERS as p (p)}<span class="col">{providerName(p)}</span>{/each}
        <span>Use<span class="muted hint">One turned off is left out of menus, limits and update checks. Past Claude and Codex sessions stay listed</span></span>
        {#each PROVIDERS as p (p)}{@render useAgent(p)}{/each}
        <label for="claude-command">Command</label>
        {#each PROVIDERS as p (p)}<input id="{p}-command" aria-label="{providerName(p)} command" bind:value={draft[p].command} />{/each}
        <div><span class="check">Version <button class="btn" disabled={cliState.checking} onclick={() => void checkClis()}>{cliState.checking ? 'Checking…' : 'Check now'}</button></span>{#if cliState.error}<span class="hint cli-error" role="alert">{cliState.error}</span>{/if}</div>
        {#each PROVIDERS as p (p)}{@render cliVersion(p)}{/each}
        <label for="claude-resume">Resume arguments<span class="muted hint">One per line; <code>{'{session}'}</code> is the session id</span></label>
        {#each PROVIDERS as p (p)}<textarea id="{p}-resume" aria-label="{providerName(p)} resume arguments" bind:value={texts[p].resumeArgs}></textarea>{/each}
        <label for="claude-launch">Launch arguments<span class="muted hint">Every new and resumed session, e.g. <code>--model</code>. OpenCode takes them in terminal tabs only</span></label>
        {#each PROVIDERS as p (p)}<textarea id="{p}-launch" aria-label="{providerName(p)} launch arguments" bind:value={texts[p].args}></textarea>{/each}
        <label for="claude-chat">Chat arguments<span class="muted hint">Added for chats. Codex keeps its MCP servers; only its commands are read-only. <code>""</code> is an empty argument</span></label>
        <textarea id="claude-chat" bind:value={texts.claude.chatArgs}></textarea>
        <textarea aria-label="Codex chat arguments" bind:value={texts.codex.chatArgs}></textarea>
        <span class="muted hint">ATC sets each chat's permissions to read-only</span>
        <label for="claude-effort">Default effort<span class="muted hint">New and resumed chat and terminal tabs start here. The chat's picker changes one tab. OpenCode: chats only, on models that have it</span></label>
        {#each PROVIDERS as p (p)}
          <select id="{p}-effort" aria-label="{providerName(p)} default effort" bind:value={draft[p].defaultEffort}>
            <option value="">CLI default</option>
            {#each EFFORTS[p] as e (e)}<option value={e}>{e}</option>{/each}
          </select>
        {/each}
        <label for="al">Label requests "atc"<span class="muted hint">Chat tabs label their requests <code>atc</code> rather than the Agent SDK's <code>sdk-ts</code>, which some accounts saw drain the 5-hour limit faster. From the next session</span></label>
        <div class="check"><input id="al" type="checkbox" bind:checked={draft.claude.atcLabel} /></div>
        <span></span>
        <span></span>
        <span>Model providers<span class="muted hint">Sign in to one or add its key for OpenCode's models, in a new tab. OpenCode keeps it</span></span>
        <span></span>
        <span></span>
        <div><button class="btn" onclick={onConnect}>Connect…</button></div>
      </div>
      <div class="grid folders">
        <label for="art">Runtime<span class="muted hint">What runs agent chats. Auto uses Bun on PATH, else downloads Bun, else Node. {runtimeInUse ? `In use: ${runtimeInUse}` : ''}</span></label>
        <input id="art" class="wide" list="art-list" placeholder="auto" bind:value={draft.agent.runtime} />
        <datalist id="art-list"><option value="auto"></option><option value="bun"></option><option value="node"></option></datalist>
        <label for="pd">Claude projects</label>
        <input
          id="pd"
          class="wide"
          placeholder="%USERPROFILE%\.claude\projects"
          value={draft.projects.claudeProjectsDir ?? ''}
          oninput={(e) => draft && (draft.projects.claudeProjectsDir = e.currentTarget.value)}
        />
        <label for="codex-home">Codex home</label>
        <input id="codex-home" class="wide" placeholder="CODEX_HOME or ~/.codex" bind:value={draft.codex.homeDir} />
        <label for="sd">Scratch directory</label>
        <input
          id="sd"
          class="wide"
          placeholder="scratch, in ATC's config directory"
          value={draft.claude.scratchDir ?? ''}
          oninput={(e) => draft && (draft.claude.scratchDir = e.currentTarget.value)}
        />
      </div>
      <p class="muted hint">Empty fields use the default. A new projects directory is watched after a restart.</p>

      <h2 id="s-claude">Claude</h2>
      <ClaudeSection />

      <h2 id="s-cost">Cost</h2>
      <div class="grid">
        <label for="csh">Switch cost hint</label>
        <label class="check">
          <input id="csh" type="checkbox" bind:checked={draft.cost.switchHint} />
          <span class="muted">Claude's model menu says what changing model or effort re-reads while the prompt cache is warm</span>
        </label>
        <label for="cns">New session above</label>
        <div class="check">
          <input id="cns" type="number" min="0" step="10000" bind:value={draft.cost.newSessionAbove} />
          <span class="muted">context tokens: the model menu offers to switch in a new session. 0 never offers</span>
        </div>
        <label for="clc">1-hour cache on API keys</label>
        <label class="check">
          <input id="clc" type="checkbox" bind:checked={draft.cost.longCache} />
          <span class="muted">Sets <code>ENABLE_PROMPT_CACHING_1H</code> for API-key accounts. From the next session</span>
        </label>
        <label for="cch">Compact hint</label>
        <label class="check">
          <input id="cch" type="checkbox" bind:checked={draft.cost.compactHint} />
          <span class="muted">Suggest Compact when a session has been idle until its cache is about to expire</span>
        </label>
        <label for="cca">Compact hint above</label>
        <div class="check">
          <input id="cca" type="number" min="0" step="10000" bind:value={draft.cost.compactAbove} />
          <span class="muted">context tokens</span>
        </div>
        <label for="csm">Subagent model</label>
        <div class="check">
          <select id="csm" bind:value={draft.cost.subagentModel}>
            <option value="inherit">Inherit the session's model</option>
            {#each ['haiku', 'sonnet', 'opus'] as m (m)}<option value={m}>{m}</option>{/each}
          </select>
          <span class="muted">Claude's subagents. Sets <code>CLAUDE_CODE_SUBAGENT_MODEL</code> from the next session; agents that name a model keep it</span>
        </div>
      </div>

      <h2 id="s-config">Config</h2>
      <ConfigSection bind:extra={draft.config.extraFiles} {project} />

      <h2 id="s-names">Names</h2>
      <div class="grid">
        <label for="rm">Suggest names with</label>
        <div>
          <select id="rm" bind:value={draft.ui.renameModel}>
            <option value="haiku">Claude Haiku, latest</option>
            <option value="luna">Codex Luna (gpt-6.1-luna, or gpt-6-luna on a ChatGPT sign-in)</option>
          </select>
          <span class="muted">Right-click a session and choose Rename with Haiku or Luna. Runs through the installed CLI.</span>
        </div>
        <label for="anm">Name new sessions</label>
        <label class="check">
          <input id="anm" type="checkbox" bind:checked={draft.ui.autoName} />
          <span class="muted">After a new chat tab's first turn, name its session with the model above, unless it already has a name</span>
        </label>
        <label for="dth">Describe threads</label>
        <label class="check">
          <input id="dth" type="checkbox" bind:checked={draft.ui.describeThreads} />
          <span class="muted">Hover a thread to read what it is about. The model above writes this for open threads every 3 hours, if they did anything</span>
        </label>
      </div>
      {#each Object.keys(draft.projects.names) as path (path)}
        <div class="rename-row">
          <input class="wide" bind:value={draft.projects.names[path]} aria-label="Name for {path}" />
          <span class="muted path" title={path}>{path}</span>
          <button class="btn" onclick={() => removeName('names', path)} title="Use the folder name again">Reset</button>
        </div>
      {/each}
      {#each Object.keys(draft.projects.sessionNames) as id (id)}
        <div class="rename-row">
          <input class="wide" bind:value={draft.projects.sessionNames[id]} aria-label="Name for session {id}" />
          <span class="muted path" title={id}>{sessionLabel(id)}</span>
          <button class="btn" onclick={() => removeName('sessionNames', id)} title="Use the agent's title again">Reset</button>
        </div>
      {/each}
      {#if !Object.keys(draft.projects.names).length && !Object.keys(draft.projects.sessionNames).length}
        <p class="muted">None yet. Right-click a project or session in the sidebar and choose Rename.</p>
      {/if}

      <h2 id="s-keys">Keyboard</h2>
      <KeysSection bind:keys={draft.ui.keys} />

      <h2 id="s-storage">Storage</h2>
      {#if query.trim()}
        <div class="grid">
          <span>Free disk space</span>
          <div class="check"><button class="btn" onclick={() => pick('s-storage')}>Show folders</button><span class="muted">Clean up what ATC, Claude Code and Codex keep on disk</span></div>
        </div>
      {/if}
      <StorageSection active={tab === 's-storage' && !query.trim()} {openIds} />

      <h2 id="s-advanced">Advanced</h2>
      <div class="grid">
        <label for="sh">Shell</label>
        <div>
          <select id="sh" bind:value={draft.terminal.shell}>
            <option value="auto">Windows PowerShell 5.1 if installed, else PowerShell 7</option>
            {#each installed as path (path)}<option value={path} title={path}>{shellName(path)}</option>{/each}
            {#if draft.terminal.shell !== 'auto' && !installed.includes(draft.terminal.shell)}<option value={draft.terminal.shell}>{shellName(draft.terminal.shell)}</option>{/if}
          </select>
          <span class="muted hint">The PowerShells installed on this machine, for new tabs. Agents start with PowerShell commands, so only PowerShell is offered.</span>
        </div>
        <label for="lp">PowerShell profile</label>
        <label class="check">
          <input id="lp" type="checkbox" bind:checked={draft.terminal.loadProfile} />
          <span class="muted">Load it in new tabs. Off starts tabs faster, without your prompt and aliases</span>
        </label>
        <label for="gpu">GPU-drawn tabs</label>
        <div>
          <input id="gpu" type="number" min="0" max="12" bind:value={draft.terminal.gpuTabs} />
          <span class="muted hint">The most recent tabs drawn with WebGL. 0 draws every tab in software, for remote desktop or GPU trouble</span>
        </div>
        <label for="nti">New tab opens in</label>
        <div>
          <select id="nti" bind:value={draft.ui.newTabIn}>
            <option value="home">Your home folder</option>
            <option value="project">This tab's project</option>
          </select>
        </div>
        <label for="cfc">Confirm close</label>
        <label class="check">
          <input id="cfc" type="checkbox" bind:checked={draft.ui.confirmClose} />
          <span class="muted">Ask before closing a tab with a program running in it</span>
        </label>
        <label for="cfs">Confirm switch</label>
        <label class="check">
          <input id="cfs" type="checkbox" bind:checked={draft.ui.confirmSwitch} />
          <span class="muted">Warn before moving an agent tab between the chat and the terminal</span>
        </label>
        <label for="dq">Detect questions</label>
        <label class="check">
          <input id="dq" type="checkbox" bind:checked={draft.ui.blockedDetection} />
          <span class="muted">Read the screen of Claude or Codex in a terminal tab for a permission prompt or question, and mark the tab as asking</span>
        </label>
        <label for="cu">Check for updates</label>
        <div class="check">
          <select id="cu" bind:value={() => (draft!.ui.checkUpdates ? draft!.ui.updateHours : 0), (h) => ((draft!.ui.checkUpdates = h > 0), h && (draft!.ui.updateHours = h))}>
            <option value={0}>Never</option>
            {#each UPDATE_HOURS as [h, label] (h)}<option value={h}>{label}</option>{/each}
            <!-- A number set in settings.json. -->
            {#if !UPDATE_HOURS.some(([h]) => h === draft!.ui.updateHours)}<option value={draft.ui.updateHours}>Every {draft.ui.updateHours} hours</option>{/if}
          </select>
          <span class="muted">Ask GitHub for a newer ATC. Check for updates in the ⋯ menu works either way</span>
        </div>
        <label for="ccl">Check the agent CLIs</label>
        <label class="check">
          <input id="ccl" type="checkbox" bind:checked={draft.ui.checkClis} />
          <span class="muted">On launch, say when Claude Code or the Codex CLI is missing or behind its latest release on npm</span>
        </label>
        <label for="pl">Automatic prices</label>
        <label class="check">
          <input id="pl" type="checkbox" bind:checked={draft.prices.litellm} />
          <span class="muted">Price new models from LiteLLM's public price list, fetched on launch. Off uses only the built-in table</span>
        </label>
        <label for="tst">In-app notes</label>
        <div class="check">
          <input id="tst" type="checkbox" bind:checked={draft.ui.toasts} />
          <span class="muted">When a background tab finishes while ATC is focused, for</span>
          <input type="number" min="1" max="60" aria-label="Seconds a note stays" bind:value={draft.ui.toastSeconds} />
          <span class="muted">seconds, in the</span>
          <select aria-label="Corner for in-app notes" bind:value={draft.ui.toastCorner}>
            <option value="bottom-right">bottom right</option>
            <option value="bottom-left">bottom left</option>
            <option value="top-right">top right</option>
            <option value="top-left">top left</option>
          </select>
        </div>
        <label for="lr">Claude limits every</label>
        <div class="check">
          <input id="lr" type="number" min="15" max="3600" step="15" bind:value={draft.ui.limitsRefreshSec} />
          <span class="muted">seconds, while ATC is showing. Every ATC window and Claude Code share the account's limit on these checks</span>
        </div>
        <label for="cr">Codex limits every</label>
        <div class="check">
          <input id="cr" type="number" min="15" max="3600" step="15" bind:value={draft.ui.codexRefreshSec} />
          <span class="muted">seconds at most, only while the usage chip's peek or the usage page is open. Each read starts a Codex process and stops it</span>
        </div>
      </div>

      <h2 id="s-about">About</h2>
      <div class="grid">
        <label for="ver">Version</label>
        <div class="check">
          <span id="ver">ATC {version}</span>
          <button class="btn" onclick={() => openUrl('https://github.com/arghya2801/agent-terminal-control/releases')}>Releases</button>
        </div>
      </div>

    </SectionNav>
    </div>
  {/if}
  {#if editingTheme && draft}
    <ThemeEditor
      base={findTheme(themeState.themes, draft.ui.theme)}
      saved={draft.ui.theme}
      onClose={() => (editingTheme = false)}
      onSaved={(name) => {
        if (draft) draft.ui.theme = name;
        editingTheme = false;
      }}
    />
  {/if}
</Page>

<style>
  .cli-error {
    color: var(--danger);
    overflow-wrap: anywhere;
  }
  .agents {
    display: grid;
    grid-template-columns: 190px repeat(3, minmax(0, 220px));
    align-items: start;
    gap: 10px 16px;
  }
  .agents label {
    display: flex;
    flex-direction: column;
    padding-top: 5px;
  }
  .col {
    color: var(--fg-dim);
    font-size: calc(12px * var(--ui-scale, 1));
    font-weight: 600;
  }
  .folders {
    margin-top: 10px;
  }
  .saved {
    animation: atc-fade var(--enter) var(--ease-out);
  }
  /* The search wraps the page without boxing it in. */
  .body {
    display: contents;
  }
  .search {
    width: 220px;
    height: 28px;
    box-sizing: border-box;
    padding: 0 10px;
    font: inherit;
    font-size: calc(13px * var(--ui-scale, 1));
    color: var(--fg);
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: calc(7px * var(--radius-scale, 1));
  }
  .search::placeholder {
    color: var(--fg-faint);
  }
  .search:focus-visible {
    outline: none;
    border-color: color-mix(in srgb, var(--accent) 70%, var(--border));
  }
  .none {
    margin: 24px 0;
    text-align: center;
  }
  textarea {
    min-height: 52px;
    box-sizing: border-box;
    resize: vertical;
  }
  select + .hint {
    margin-left: 8px;
  }
  .grid {
    display: grid;
    grid-template-columns: 190px minmax(0, 1fr);
    align-items: center;
    gap: 10px 16px;
  }
  label {
    color: var(--fg);
    font-size: calc(12px * var(--ui-scale, 1));
  }
  input[type='number'] {
    width: 90px;
  }
  input[type='range'] {
    width: 180px;
    padding: 0;
    border: none;
    accent-color: var(--accent);
  }
  .speed {
    min-width: 4ch;
    color: var(--fg-bright);
    font-size: calc(12px * var(--ui-scale, 1));
    font-variant-numeric: tabular-nums;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .check.wrap {
    flex-wrap: wrap;
    gap: 6px 16px;
  }
  .wide {
    width: 100%;
    max-width: 460px;
    box-sizing: border-box;
  }
  .hint {
    margin-top: 3px;
    font-size: calc(11px * var(--ui-scale, 1));
  }
  select {
    padding: 5px 8px;
    border: 1px solid var(--border);
    border-radius: calc(6px * var(--radius-scale, 1));
    background: var(--bg);
    color: var(--fg-bright);
    font: inherit;
    font-size: calc(12px * var(--ui-scale, 1));
  }
  .swatches {
    display: inline-flex;
    margin-left: 8px;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: calc(4px * var(--radius-scale, 1));
    vertical-align: -3px;
  }
  .swatch {
    width: 14px;
    height: 14px;
  }
  code {
    padding: 0 3px;
    border-radius: calc(3px * var(--radius-scale, 1));
    background: var(--bg-chrome);
  }
  .rename-row {
    display: grid;
    grid-template-columns: minmax(0, 240px) minmax(0, 1fr) auto;
    align-items: center;
    gap: 10px;
    margin-bottom: 6px;
  }
  .path {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
