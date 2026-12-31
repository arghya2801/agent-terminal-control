package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unicode/utf8"
	"unsafe"

	"atc/internal/core"
	"atc/internal/pty"
	"github.com/fsnotify/fsnotify"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"
	"github.com/wailsapp/wails/v3/pkg/w32"
	"golang.org/x/sys/windows"
)

type App struct {
	pageID        string
	firstRun      bool // no settings.json when ATC started
	diskMu        sync.Mutex
	watchMu       sync.Mutex
	claudeRoot    string // claudeRoot and codexRoot are set by arm, under watchMu
	codexRoot     string
	ctx           context.Context
	wapp          *application.App
	win           *application.WebviewWindow
	notifier      *notifications.NotificationService
	config        string
	mu            sync.Mutex
	settings      core.Object
	notes         string
	userCSS       string
	ptys          map[string]*pty.Session
	index         core.Index
	costs         core.Costs
	limits        limitsClient
	history       limitHistory
	watcher       *fsnotify.Watcher
	cancel        context.CancelFunc
	onEmit        func(name string, value any) // for tests
	lastIndex     string
	openCodeError string
	lastSettings  string
	lastActivity  map[string]int64
	settingsErr   string // why settings.json last failed to load, for the page
	badCopied     string // the bad settings.json already copied aside; under diskMu
	unread        bool   // the settings in memory are defaults, and the file has no copy; under diskMu
	agents        sidecar
	openCode      openCode
	searches      atomic.Uint64     // the latest transcript search; older ones stop scanning
	open          string            // the folder from --open, until the page takes it
	secretFiles   map[string]string // handed to agents by this run, by secretKey; deleted on quit
	log           logFile
	crash         *os.File // crash.log, open for the whole run
	quitting      atomic.Bool
	storage       storageSizes
}

// TakeOpen returns the folder ATC was started with `--open`, once (#278).
func (a *App) TakeOpen() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	dir := a.open
	a.open = ""
	return dir
}

// secondLaunch runs when ATC starts while this copy runs: this one comes forward and opens
// the folder the other was given, which then exits.
func (a *App) secondLaunch(d application.SecondInstanceData) {
	slog.Info("ATC was started again; this copy comes forward")
	a.bringForward()
	if dir := openArg(d.Args); dir != "" {
		a.emit("open://dir", dir)
	}
}

// openArg is the folder after `--open`, made absolute: a second launch hands its arguments
// to the first copy, which runs in another directory.
func openArg(args []string) string {
	for i, arg := range args {
		dir, ok := strings.CutPrefix(arg, "--open=")
		if !ok && arg == "--open" && i+1 < len(args) {
			dir, ok = args[i+1], true
		}
		if ok && dir != "" {
			if abs, err := filepath.Abs(dir); err == nil {
				return abs
			}
			return dir
		}
	}
	return ""
}

func NewApp(config string) *App {
	return &App{config: config, log: logFile{dir: config}, ptys: map[string]*pty.Session{}, index: core.Index{CachePath: filepath.Join(config, "index-go.json")}}
}

// bringForward shows the window without changing its size: a maximised window stays
// maximised (#281).
func (a *App) bringForward() {
	if a.win == nil {
		return
	}
	if a.win.IsMinimised() {
		a.win.Restore()
	}
	a.win.Show()
	a.win.Focus()
}

func (a *App) ServiceStartup(ctx context.Context, _ application.ServiceOptions) error {
	a.startup(ctx)
	return nil
}
func (a *App) ServiceShutdown() error {
	a.shutdown()
	return nil
}
func (a *App) startup(ctx context.Context) {
	a.ctx, a.cancel = context.WithCancel(ctx)
	a.load()
	_ = os.MkdirAll(a.config, 0700)
	go a.sweepSecrets()
	go a.scanStorage()
	go core.RefreshPrices(a.config)
	if on, _ := core.Obj(a.getSettings()["prices"])["litellm"].(bool); on {
		go core.RefreshLitellm(a.config)
	}
	var e error
	if a.watcher, e = fsnotify.NewWatcher(); e != nil {
		slog.Error("no file watcher, so the sidebar will not follow changes", "error", e)
	}
	if a.watcher != nil {
		a.arm()
		go a.watch()
	}
}
func (a *App) shutdown() {
	defer a.quit()
	slog.Info("quitting")
	a.quitting.Store(true)
	a.cancel()
	a.dropSecrets()
	if a.watcher != nil {
		a.watcher.Close()
	}
	a.limits.stop()
	a.agents.stop()
	a.killAll()
	a.openCode.quit(a)
}

// killAll ends every terminal, waiting briefly for each to finish.
func (a *App) killAll() {
	a.mu.Lock()
	sessions := []*pty.Session{}
	for id, p := range a.ptys {
		sessions = append(sessions, p)
		delete(a.ptys, id)
	}
	a.mu.Unlock()
	killWait(sessions)
}
func killWait(sessions []*pty.Session) {
	for _, p := range sessions {
		p.Kill()
	}
	for _, p := range sessions {
		select {
		case <-p.Done():
		case <-time.After(2 * time.Second):
			slog.Warn("terminal still running 2 s after its kill", "pid", p.PID)
		}
	}
}
func (a *App) load() {
	path := filepath.Join(a.config, "settings.json")
	if os.Getenv("ATC_CONFIG_DIR") == "" {
		for _, old := range []string{"dev.arghya.atc", "dev.arghya.ccpg"} {
			if core.MigrateSettings(filepath.Join(filepath.Dir(a.config), old), a.config) {
				break
			}
		}
	}
	_, e := os.Stat(path)
	a.firstRun = os.IsNotExist(e)
	s, err := a.readSettings()
	a.unread = err != nil
	if s == nil {
		s = core.Defaults()
	}
	a.settings = s
	a.lastSettings = jsonText(a.settings)
	// Tasks were retired for notes.md (#132). Copy them over once; tasks.json stays on disk.
	notes := filepath.Join(a.config, "notes.md")
	if _, e := os.Stat(notes); os.IsNotExist(e) {
		if text := core.LegacyNotes(a.config); text != "" {
			_ = core.WriteFile(notes, []byte(text))
		}
	}
	b, _ := os.ReadFile(notes)
	a.notes = string(b)
}

// readSettings loads settings.json and copies one that does not load aside, so a later save
// cannot lose it. No settings and no error means the copy was made; an error means it was
// not, and the file must not be saved over. The caller holds diskMu, except at startup.
func (a *App) readSettings() (core.Object, error) {
	path := filepath.Join(a.config, "settings.json")
	b, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return core.Defaults(), nil
	}
	read := err == nil
	var s core.Object
	if read {
		if s, err = core.ParseSettings(b); err == nil {
			return s, nil
		}
		if string(b) == a.badCopied {
			return nil, nil
		}
	}
	message := fmt.Sprintf("settings.json did not load: %v. ", err)
	if read {
		bad, e := core.KeepBad(path, b)
		if e == nil {
			a.badCopied, err = string(b), nil
			message += "A copy is in " + bad
		} else {
			err = e
		}
	}
	if err != nil {
		message += "It could not be copied, so ATC will not save over it."
		err = errors.New(message)
	}
	a.mu.Lock()
	changed := a.settingsErr != message
	if changed {
		slog.Error("settings.json not read", "error", message)
	}
	a.settingsErr = message
	a.mu.Unlock()
	if changed {
		a.emit("settings://error", message)
	}
	return nil, err
}

// SettingsError is why settings.json last failed to load, or empty.
func (a *App) SettingsError() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.settingsErr
}

// adopt takes settings read from disk as the current ones and tells the page.
func (a *App) adopt(s core.Object) {
	a.unread = false
	a.mu.Lock()
	text := jsonText(s)
	changed := text != a.lastSettings
	if changed {
		a.settings = s
		a.lastSettings = text
	}
	a.mu.Unlock()
	if changed {
		slog.Info("settings.json changed on disk")
		a.emit("settings://updated", s)
		a.arm()
	}
}
func jsonText(v any) string { b, _ := json.Marshal(v); return string(b) }
func (a *App) getSettings() core.Object {
	a.mu.Lock()
	defer a.mu.Unlock()
	return core.Obj(core.Clone(a.settings))
}
func (a *App) emit(name string, value any) {
	if a.onEmit != nil {
		a.onEmit(name, value)
	}
	if a.wapp != nil {
		a.wapp.Event.Emit(name, value)
	}
}
func (a *App) arm() {
	if a.watcher == nil {
		return
	}
	a.watchMu.Lock()
	defer a.watchMu.Unlock()
	c, x := core.Roots(a.getSettings())
	a.claudeRoot, a.codexRoot = c, x
	desired := map[string]bool{}
	// Claude sessions are <root>/<project>/<session>.jsonl, so watching one level down is enough.
	for _, target := range []struct {
		path      string
		recursive bool
		shallow   bool
	}{{a.config, false, false}, {c, true, true}, {x, false, false}, {filepath.Join(x, "sessions"), true, false}} {
		root := target.path
		if !core.IsDir(root) {
			for !core.IsDir(root) {
				parent := filepath.Dir(root)
				if parent == root {
					break
				}
				root = parent
			}
			desired[root] = true
			continue
		}
		desired[root] = true
		if target.recursive {
			_ = filepath.WalkDir(root, func(p string, d os.DirEntry, e error) error {
				if e == nil && d.IsDir() {
					desired[p] = true
					if target.shallow && p != root {
						return filepath.SkipDir
					}
				}
				return nil
			})
		}
	}
	existing := map[string]bool{}
	for _, p := range a.watcher.WatchList() {
		existing[p] = true
		if !desired[p] {
			_ = a.watcher.Remove(p)
		}
	}
	for p := range desired {
		if !existing[p] {
			if e := a.watcher.Add(p); e != nil {
				slog.Warn("folder not watched", "path", p, "error", e)
			}
		}
	}
}
func (a *App) watch() {
	var timer *time.Timer
	var tick <-chan time.Time
	var burst time.Time // when the events now waiting for a refresh began
	// Windows reports no write to a database its program keeps open.
	poll := time.NewTicker(2 * time.Second)
	defer poll.Stop()
	stamp := core.OpenCodeStamp()
	for {
		select {
		case <-a.ctx.Done():
			if timer != nil {
				timer.Stop()
			}
			return
		case e, ok := <-a.watcher.Errors:
			if !ok {
				return
			}
			slog.Warn("file watcher", "error", e)
		case e, ok := <-a.watcher.Events:
			if !ok {
				return
			}
			a.watchMu.Lock()
			c, x := a.claudeRoot, a.codexRoot
			a.watchMu.Unlock()
			if e.Has(fsnotify.Create) && core.IsDir(e.Name) {
				if rest, ok := strings.CutPrefix(core.PathKey(e.Name), core.PathKey(c)+`\`); !ok || !strings.Contains(rest, `\`) {
					a.arm()
				}
			}
			if !refreshNeeded(e, a.config, c, x) {
				continue
			}
			if burst.IsZero() {
				burst = time.Now()
			}
			// Wait for quiet, but not forever: agents can write without a pause.
			if timer == nil {
				timer = time.NewTimer(300 * time.Millisecond)
				tick = timer.C
			} else if time.Since(burst) < 2*time.Second {
				timer.Reset(300 * time.Millisecond)
			}
		case <-tick:
			burst = time.Time{}
			a.refreshFiles()
		case <-poll.C:
			if !core.OpenCodeOn(a.getSettings()) {
				continue
			}
			if now := core.OpenCodeStamp(); now != stamp {
				stamp = now
				a.refreshFiles()
			}
		}
	}
}

// refreshNeeded reports whether a filesystem event could change what ATC shows. Only
// <claude root>/<project>/<session>.jsonl is a Claude session: subagent transcripts
// write constantly and must not trigger rescans. Structural changes on the way to a root
// matter because a missing root may just have been created.
func refreshNeeded(e fsnotify.Event, config, claude, codex string) bool {
	p := core.PathKey(e.Name)
	under := func(root string) (string, bool) {
		r := core.PathKey(root)
		if p == r {
			return "", true
		}
		return strings.CutPrefix(p, r+`\`)
	}
	onPathTo := func(root string) bool { r := core.PathKey(root); return r == p || strings.HasPrefix(r, p+`\`) }
	structural := e.Has(fsnotify.Create) || e.Has(fsnotify.Remove) || e.Has(fsnotify.Rename)
	if rest, ok := under(config); ok && (rest == "settings.json" || rest == "notes.md" || rest == "user.css") {
		return true
	}
	if rest, ok := under(claude); ok && rest != "" {
		parts := strings.Split(rest, `\`)
		if len(parts) == 2 && filepath.Ext(rest) == ".jsonl" || structural && len(parts) == 1 && filepath.Ext(rest) == "" {
			return true
		}
	}
	if structural && (onPathTo(claude) || onPathTo(codex)) {
		return true
	}
	rest, ok := under(codex)
	return ok && (rest == "session_index.jsonl" || rest == "sessions" || strings.HasPrefix(rest, `sessions\`))
}
func (a *App) refreshFiles() {
	a.diskMu.Lock()
	if s, _ := a.readSettings(); s != nil {
		a.adopt(s)
	}
	if b, e := os.ReadFile(filepath.Join(a.config, "notes.md")); e == nil {
		a.mu.Lock()
		changed := string(b) != a.notes
		a.notes = string(b)
		a.mu.Unlock()
		if changed {
			a.emit("notes://updated", string(b))
		}
	}
	css := a.UserCSS()
	a.mu.Lock()
	cssChanged := css != a.userCSS
	a.userCSS = css
	a.mu.Unlock()
	if cssChanged {
		a.emit("usercss://updated", css)
	}
	a.diskMu.Unlock()
	snap := a.index.Scan(a.getSettings(), false)
	unread := ""
	if e := a.index.OpenCodeError(); e != nil {
		unread = e.Error()
	}
	text := core.ProjectionKey(snap)
	a.mu.Lock()
	changed := a.lastIndex != text
	a.lastIndex = text
	active := core.Activity(snap)
	moved := maps.Clone(active)
	maps.DeleteFunc(moved, func(id string, at int64) bool { return a.lastActivity[id] == at })
	a.lastActivity = active
	failed := unread != "" && unread != a.openCodeError
	a.openCodeError = unread
	a.mu.Unlock()
	if failed {
		_ = a.AppendLog("can't read OpenCode's sessions: " + unread)
	}
	if changed {
		a.emit("index://updated", snap)
	} else if len(moved) > 0 {
		a.emit("activity://updated", moved)
	}
}
func (a *App) session(id string) (*pty.Session, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	p := a.ptys[id]
	if p == nil {
		return nil, fmt.Errorf("no such pty: %s", id)
	}
	return p, nil
}

// The frontend's command surface. Wails binds every exported method on App and generates
// typed TypeScript for it in src/bindings, so a wrong name or argument fails the build.

// FrontendReady kills the shells and agent sessions of a page that was replaced by a full
// reload.
func (a *App) FrontendReady(pageID string) {
	a.mu.Lock()
	old := []*pty.Session{}
	replaced := a.pageID != pageID
	if replaced {
		for _, p := range a.ptys {
			old = append(old, p)
		}
		a.ptys = map[string]*pty.Session{}
		a.pageID = pageID
	}
	a.mu.Unlock()
	slog.Info("page ready", "replacesAnother", replaced, "terminalsEnded", len(old))
	if replaced {
		a.agents.stop()
	}
	killWait(old)
}

func (a *App) SettingsGet() core.Object { return a.getSettings() }

func (a *App) SettingsSet(settings any) error {
	a.diskMu.Lock()
	defer a.diskMu.Unlock()
	s := a.getSettings()
	data, err := json.Marshal(settings)
	if err != nil {
		return err
	}
	next, err := core.ParseSettings(data)
	if err != nil {
		return err
	}
	onDisk, err := a.readSettings()
	if err != nil {
		return err
	}
	// The page still holds the defaults from startup, so the file wins over this save.
	if a.unread && onDisk != nil {
		a.adopt(onDisk)
		return errors.New("settings.json has been read now; make the change again")
	}
	a.unread = false
	if e := core.Save(filepath.Join(a.config, "settings.json"), next); e != nil {
		return e
	}
	a.mu.Lock()
	a.settings = next
	a.lastSettings = jsonText(next)
	a.mu.Unlock()
	if core.ProjectionChanged(s, next, a.config) {
		a.arm()
		a.emit("index://updated", a.index.Scan(next, false))
	}
	return nil
}

// UserCSS is the user's own stylesheet, user.css in the config folder, applied after the app's.
func (a *App) UserCSS() string {
	b, _ := os.ReadFile(filepath.Join(a.config, "user.css"))
	return string(b)
}

// SaveTheme writes a theme to the themes folder under a name made safe for a file name.
func (a *App) SaveTheme(name string, theme core.Object) (string, error) {
	stem := strings.Trim(regexp.MustCompile(`[^\w -]+`).ReplaceAllString(name, ""), " .")
	if stem == "" {
		return "", fmt.Errorf("a theme needs a name")
	}
	theme["name"] = name
	return stem, core.Save(filepath.Join(a.config, "themes", stem+".json"), theme)
}

func (a *App) NotesGet() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.notes
}

func (a *App) NotesSet(text string) error {
	a.diskMu.Lock()
	defer a.diskMu.Unlock()
	if e := core.WriteFile(filepath.Join(a.config, "notes.md"), []byte(text)); e != nil {
		return e
	}
	a.mu.Lock()
	a.notes = text
	a.mu.Unlock()
	return nil
}

// IndexScan returns the sidebar's projects and sessions; force rereads every transcript.
func (a *App) IndexScan(force bool) any {
	defer timed("index scan", 2*time.Second, "force", force)()
	return a.index.Scan(a.getSettings(), force)
}

func (a *App) UsageCosts() []any {
	defer timed("usage costs", 5*time.Second)()
	return a.costs.Rows(a.getSettings(), a.config)
}

// UsageHistoryError is why UsageCosts lacks older sessions, or empty.
func (a *App) UsageHistoryError() string { return a.costs.HistoryError() }

func (a *App) UsageContext() core.Object { return a.costs.Context(a.getSettings(), a.config) }
func (a *App) ModelInputPrices(models []string) core.Object {
	return core.InputPrices(a.getSettings(), a.config, models)
}

func (a *App) Version() string { return appVersion }

// AtcInfo is what an agent running in ATC reads about it through its atc_info tool (#348).
func (a *App) AtcInfo() string {
	var b strings.Builder
	fmt.Fprintf(&b, "ATC (Agent Terminal Control) %s, a Windows app for Claude Code and Codex sessions.\nSource and issues: https://github.com/arghya2801/agent-terminal-control\n", appVersion)
	fmt.Fprintf(&b, "Settings: %s\n", filepath.Join(a.config, "settings.json"))
	for _, log := range []struct{ name, what string }{{"atc.log", "the app"}, {"sidecar.log", "the process that runs the chats"}} {
		path := filepath.Join(a.config, log.name)
		raw, e := os.ReadFile(path)
		if e != nil {
			continue
		}
		lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
		fmt.Fprintf(&b, "\nLog of %s: %s\nIts last lines:\n", log.what, path)
		for _, l := range lines[max(0, len(lines)-15):] {
			fmt.Fprintf(&b, "  %.300s\n", strings.TrimSpace(l))
		}
	}
	return b.String()
}

// FirstRun reports whether ATC started without a settings.json, as on a new install.
func (a *App) FirstRun() bool { return a.firstRun }

func (a *App) NewerRelease() (any, error) { return newerRelease(appVersion) }

func (a *App) Shells() []string { return pty.Shells() }

// AppendLog adds a line from the page to atc.log in the config folder.
func (a *App) AppendLog(line string) error {
	_, e := a.log.Write([]byte("page: " + line))
	return e
}

// AgentCommand is the line typed into a terminal to start an agent, with task as its first
// message. run says it is about to run, and not only copied.
func (a *App) AgentCommand(provider, sessionID string, chat bool, task string, run bool) (string, error) {
	if !slices.Contains(core.Providers, provider) {
		return "", fmt.Errorf("unknown provider: %s", provider)
	}
	if run && provider == "opencode" {
		a.openCode.use(a)
	}
	cmd := core.AgentCommand(a.getSettings(), provider, sessionID, chat)
	if task != "" {
		if provider == "opencode" {
			cmd += " --prompt"
		}
		cmd += " " + core.Quote(task)
	}
	return cmd, nil
}

// SignInCommand prints a subscription token for a new Claude account (#252).
func (a *App) SignInCommand() string {
	exe := core.Str(core.Obj(a.getSettings()["claude"])["command"])
	if exe == "" {
		exe = "claude"
	}
	return "& " + core.Quote(exe) + " setup-token"
}

// PtySpawn starts a shell and streams its output as events on channel.
func (a *App) PtySpawn(opts pty.Options, channel string) (string, error) {
	if channel == "" {
		return "", fmt.Errorf("missing PTY event channel")
	}
	opts.Env = a.accountEnv(opts.Account)
	id := pty.ID()
	a.mu.Lock()
	page := a.pageID
	a.mu.Unlock()
	p, e := pty.Spawn(opts, func(event pty.Event) {
		if event.T == "x" && event.Code != nil {
			slog.Info("terminal exited", "id", id, "code", *event.Code)
		}
		a.emit(channel, event)
	})
	if e != nil {
		return "", e
	}
	a.mu.Lock()
	stale := a.pageID != page
	if !stale {
		a.ptys[id] = p
	}
	a.mu.Unlock()
	if stale {
		p.Kill()
		return "", fmt.Errorf("page reloaded during spawn")
	}
	slog.Info("terminal started", "id", id, "pid", p.PID, "shell", opts.Shell, "cwd", opts.Cwd, "cols", opts.Cols, "rows", opts.Rows)
	return id, nil
}

func (a *App) PtyWrite(id, data string) error {
	p, e := a.session(id)
	if e != nil {
		return e
	}
	return p.Write(data)
}

func (a *App) PtyResize(id string, cols, rows int) error {
	p, e := a.session(id)
	if e != nil {
		return e
	}
	return p.Resize(cols, rows)
}

func (a *App) PtyAck(id string, bytes int64) error {
	p, e := a.session(id)
	if e != nil {
		return e
	}
	p.Ack(uint64(max(0, bytes)))
	return nil
}

func (a *App) PtyKill(id string) error {
	p, e := a.session(id)
	if e != nil {
		return e
	}
	slog.Info("terminal closed", "id", id, "pid", p.PID)
	p.Kill()
	a.mu.Lock()
	delete(a.ptys, id)
	a.mu.Unlock()
	return nil
}

// PtyBusy names what is still running in the shell, or is null.
func (a *App) PtyBusy(id string) (any, error) {
	p, e := a.session(id)
	if e != nil {
		return nil, e
	}
	return p.Busy(), nil
}

func (a *App) PtyStats(id string) (pty.Stats, error) {
	p, e := a.session(id)
	if e != nil {
		return pty.Stats{}, e
	}
	return p.Stats(), nil
}

func (a *App) ScratchDir() (string, error) {
	dir := core.Scratch(a.getSettings(), a.config)
	return dir, os.MkdirAll(dir, 0700)
}

func (a *App) ListThemes() []any {
	out := []any{}
	files, _ := os.ReadDir(filepath.Join(a.config, "themes"))
	for _, f := range files {
		if f.IsDir() || !strings.EqualFold(filepath.Ext(f.Name()), ".json") {
			continue
		}
		b, e := os.ReadFile(filepath.Join(a.config, "themes", f.Name()))
		var palette any
		if e == nil && json.Unmarshal(b, &palette) == nil {
			out = append(out, core.Object{"stem": strings.TrimSuffix(f.Name(), filepath.Ext(f.Name())), "palette": palette})
		}
	}
	return out
}

func (a *App) OpenSettingsFile() error {
	path := filepath.Join(a.config, "settings.json")
	if _, e := os.Stat(path); os.IsNotExist(e) {
		if e = core.Save(path, a.getSettings()); e != nil {
			return e
		}
	}
	return openTarget(path)
}

var assocIsDangerous = windows.NewLazySystemDLL("shlwapi.dll").NewProc("AssocIsDangerous")

// runsCode reports whether opening the file would execute it.
func runsCode(path string) bool {
	ext := strings.ToLower(filepath.Ext(path))
	if ext == "" {
		return false
	}
	if strings.Contains(";.exe;.com;.bat;.cmd;.msi;.ps1;.vbs;.vbe;.js;.jse;.wsf;.hta;.scr;.lnk;.cpl;.reg;.jar;.py;.pyw;.sh;.msc;.pif;.url;.wsh;.ws;.scf;.msp;.chm;.appref-ms;.application;.settingcontent-ms;.diagcab;.pyc;.pyz;.pyzw;.msix;.appinstaller;.xll;.wsc;.inf;.iso;.vhdx;.jnlp;.rdp;.search-ms;.docm;.dotm;.xlsm;.xltm;.xlam;.pptm;.potm;.ppsm;.ppam;.sldm;", ";"+ext+";") {
		return true
	}
	// Windows knows types the list lacks, and the other way round.
	name, err := windows.UTF16PtrFromString(ext)
	if err != nil {
		return true
	}
	dangerous, _, _ := assocIsDangerous.Call(uintptr(unsafe.Pointer(name)))
	return dangerous != 0
}

// OpenPath opens a file or folder from a link with its default app, if it exists. A
// program or script is shown in Explorer instead, so a link never runs one.
func (a *App) OpenPath(path string) error {
	if !filepath.IsAbs(path) || strings.HasPrefix(path, `\\`) {
		return fmt.Errorf("not a local absolute path: %s", path)
	}
	// Windows ignores trailing dots and spaces, and `:` names a stream; either hides the type.
	path = strings.TrimRight(path, ". ")
	if strings.Contains(path[len(filepath.VolumeName(path)):], ":") {
		return fmt.Errorf("not a file path: %s", path)
	}
	if st, e := os.Stat(path); e != nil {
		return e
	} else if !st.IsDir() && runsCode(path) {
		return revealFile(path)
	}
	return openTarget(path)
}

// Explorer parses its own command line, so the quotes go around the path only.
func revealFile(path string) error {
	cmd := exec.Command("explorer.exe")
	cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: `explorer.exe /select,"` + filepath.Clean(path) + `"`}
	return cmd.Start()
}

func (a *App) OpenInExplorer(path string) error {
	// ShellExecute "open" on a file runs it; folders are all the sidebar opens.
	if st, e := os.Stat(path); e != nil {
		return e
	} else if !st.IsDir() {
		return fmt.Errorf("not a folder: %s", path)
	}
	return openTarget(path)
}

const maxTextFile = 2 << 20

func editableFile(path string) error {
	if !filepath.IsAbs(path) || strings.HasPrefix(path, `\\`) {
		return fmt.Errorf("not a local absolute path: %s", path)
	}
	st, e := os.Lstat(path)
	if e != nil {
		return e
	}
	return checkTextFile(st, path)
}

func checkTextFile(st os.FileInfo, path string) error {
	if !st.Mode().IsRegular() {
		return fmt.Errorf("not a file: %s", path)
	}
	if st.Size() > maxTextFile {
		return fmt.Errorf("file is over 2 MB: %s", path)
	}
	return nil
}

func (a *App) ReadTextFile(path string) (string, error) {
	if e := editableFile(path); e != nil {
		return "", e
	}
	f, e := os.Open(path)
	if e != nil {
		return "", e
	}
	defer f.Close()
	st, e := f.Stat()
	if e != nil {
		return "", e
	}
	if e = checkTextFile(st, path); e != nil {
		return "", e
	}
	b, e := io.ReadAll(io.LimitReader(f, maxTextFile+1))
	if e != nil {
		return "", e
	}
	if len(b) > maxTextFile || !utf8.Valid(b) {
		return "", fmt.Errorf("not a UTF-8 text file under 2 MB: %s", path)
	}
	return string(b), nil
}

func (a *App) WriteTextFile(path, contents string) error {
	if e := editableFile(path); e != nil {
		return e
	}
	if len(contents) > maxTextFile || !utf8.ValidString(contents) {
		return fmt.Errorf("contents are not UTF-8 text under 2 MB")
	}
	f, e := os.OpenFile(path, os.O_WRONLY|os.O_TRUNC, 0)
	if e != nil {
		return e
	}
	_, e = f.WriteString(contents)
	if c := f.Close(); e == nil {
		e = c
	}
	return e
}

type ConfigFile struct {
	Label  string `json:"label"`
	Path   string `json:"path"`
	Exists bool   `json:"exists"`
	// Global: offered even when missing, with Create.
	Global  bool `json:"global"`
	Project bool `json:"project"`
	// Group is the heading it is listed under.
	Group string `json:"group"`
}

var notAlnum = regexp.MustCompile(`[^A-Za-z0-9]`)

func (a *App) ConfigFiles(project string) []ConfigFile {
	claude := core.ClaudeDir()
	_, codex := core.Roots(a.getSettings())
	var out []ConfigFile
	inProject, group := false, "All projects"
	exists := func(path string) bool {
		_, e := os.Stat(path)
		return e == nil
	}
	add := func(label, path string, global bool) {
		if there := exists(path); global || there {
			out = append(out, ConfigFile{label, path, there, global, inProject, group})
		}
	}
	each := func(label, dir string) {
		_ = filepath.WalkDir(dir, func(f string, d fs.DirEntry, e error) error {
			if e == nil && !d.IsDir() && strings.EqualFold(filepath.Ext(f), ".md") {
				rel, _ := filepath.Rel(dir, f)
				add(label+strings.TrimSuffix(filepath.ToSlash(rel), filepath.Ext(f)), f, false)
			}
			return nil
		})
	}
	add("Claude settings", filepath.Join(claude, "settings.json"), true)
	add("Claude instructions", filepath.Join(claude, "CLAUDE.md"), true)
	add("Codex config", filepath.Join(codex, "config.toml"), true)
	add("Codex instructions", filepath.Join(codex, "AGENTS.md"), true)
	add("Codex override", filepath.Join(codex, "AGENTS.override.md"), false)
	add("ATC styles", filepath.Join(a.config, "user.css"), true)
	each("Rule: ", filepath.Join(claude, "rules"))
	if filepath.IsAbs(project) {
		project = filepath.Clean(project)
		inProject, group = true, "This project"
		// Claude reads either place, and both when both are there.
		inner := filepath.Join(project, ".claude", "CLAUDE.md")
		add("Project instructions", filepath.Join(project, "CLAUDE.md"), !exists(inner))
		add("Project instructions, in .claude", inner, false)
		add("Instructions, only yours", filepath.Join(project, "CLAUDE.local.md"), true)
		add("Codex instructions", filepath.Join(project, "AGENTS.md"), true)
		add("Codex override", filepath.Join(project, "AGENTS.override.md"), false)
		each("Rule: ", filepath.Join(project, ".claude", "rules"))
		add("Project settings", filepath.Join(project, ".claude", "settings.json"), false)
		add("Project local settings", filepath.Join(project, ".claude", "settings.local.json"), false)
		group = "Folders above"
		// Not the drive's root, and not your own file, listed above.
		mine, _ := os.Stat(filepath.Join(core.Home(), ".claude", "CLAUDE.md"))
		for d := filepath.Dir(project); filepath.Dir(d) != d; d = filepath.Dir(d) {
			for _, f := range instructionFiles {
				p := filepath.Join(d, f)
				if st, e := os.Stat(p); e == nil && !os.SameFile(st, mine) {
					add(filepath.Base(d)+"/"+f, p, false)
				}
			}
		}
		group = "Memory"
		// Claude names the folder after the project's path, with everything else a dash. A
		// repo's worktrees share the repo's.
		homes := []string{project}
		if repo := core.WorktreeRepo(project); repo != "" {
			homes = append(homes, repo)
		}
		for _, d := range homes {
			each("Memory: ", filepath.Join(claude, "projects", notAlnum.ReplaceAllString(d, "-"), "memory"))
		}
	}
	return out
}

// SubfolderConfigFiles lists the instruction files in the folders below project. It is apart
// from ConfigFiles because a big project takes seconds when Windows has not cached its folders.
func (a *App) SubfolderConfigFiles(project string) []ConfigFile {
	out := []ConfigFile{}
	if !filepath.IsAbs(project) {
		return out
	}
	project = filepath.Clean(project)
	for _, f := range inSubfolders(project) {
		if _, e := os.Stat(f); e == nil {
			rel, _ := filepath.Rel(project, f)
			out = append(out, ConfigFile{filepath.ToSlash(rel), f, true, false, true, "Subfolders"})
		}
	}
	return out
}

var instructionFiles = []string{"CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "AGENTS.override.md"}

// inSubfolders lists the instruction files below dir, nearest first. It reads each folder
// once and stops after 5000, which a home folder passes in a moment.
func inSubfolders(dir string) []string {
	var out []string
	next := []string{dir}
	for i := 0; i < len(next) && i < 5000; i++ {
		entries, _ := os.ReadDir(next[i])
		here := map[string]bool{}
		for _, e := range entries {
			here[strings.ToLower(e.Name())] = true
			switch name := strings.ToLower(e.Name()); {
			case !e.IsDir(), strings.HasPrefix(name, "."), name == "node_modules", name == "vendor", name == "dist", name == "build", name == "target":
			default:
				next = append(next, filepath.Join(next[i], e.Name()))
			}
		}
		for _, f := range instructionFiles {
			if first, _, _ := strings.Cut(f, "/"); i > 0 && here[strings.ToLower(first)] {
				out = append(out, filepath.Join(next[i], f))
			}
		}
	}
	return out
}

// CreateConfigFile makes one of the files ConfigFiles lists for project.
func (a *App) CreateConfigFile(project, path string) error {
	for _, c := range a.ConfigFiles(project) {
		if c.Path == path {
			if e := os.MkdirAll(filepath.Dir(path), 0700); e != nil {
				return e
			}
			f, e := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
			if e != nil {
				return e
			}
			return f.Close()
		}
	}
	return fmt.Errorf("not a config file: %s", path)
}

func (a *App) OpenURL(url string) error {
	if !validURL(url) {
		return fmt.Errorf("not a web link: %s", url)
	}
	return openTarget(url)
}

type FileFilter struct {
	Name       string   `json:"name"`
	Extensions []string `json:"extensions"`
}

// SaveTextFile asks where to save contents and writes them there, returning the path, or
// null when cancelled. The page never names the path, so it can't write anywhere else (#230).
func (a *App) SaveTextFile(defaultPath string, filters []FileFilter, contents string) (any, error) {
	wf := []application.FileFilter{}
	for _, f := range filters {
		patterns := []string{}
		for _, ext := range f.Extensions {
			patterns = append(patterns, "*."+ext)
		}
		wf = append(wf, application.FileFilter{DisplayName: f.Name, Pattern: strings.Join(patterns, ";")})
	}
	path, e := orCancelled(a.wapp.Dialog.SaveFileWithOptions(&application.SaveFileDialogOptions{Filename: defaultPath, Filters: wf}).PromptForSingleSelection())
	if e != nil || path == "" {
		return nil, e
	}
	return path, os.WriteFile(path, []byte(contents), 0600)
}

// orCancelled turns a cancelled dialog into an empty path. Wails reports it as an error from
// an internal package, so only the text can be matched.
func orCancelled(path string, e error) (string, error) {
	if e != nil && strings.Contains(e.Error(), "cancelled by user") {
		return "", nil
	}
	return path, e
}

// FolderDialog returns the chosen folder, or null when cancelled.
func (a *App) FolderDialog() (any, error) {
	path, e := orCancelled(a.wapp.Dialog.OpenFileWithOptions(&application.OpenFileDialogOptions{Title: "Open a folder", CanChooseDirectories: true}).PromptForSingleSelection())
	return core.Nullable(path), e
}

func (a *App) NotificationPermission() (bool, error) {
	return a.notifier.CheckNotificationAuthorization()
}

func (a *App) NotificationRequest() (bool, error) {
	return a.notifier.RequestNotificationAuthorization()
}

// NotificationSend shows a Windows notification; id comes back on a click, as the tab to open.
func (a *App) NotificationSend(title, body, id string) error {
	return a.notifier.SendNotification(notifications.NotificationOptions{ID: id, Title: title, Body: body})
}

// SetWindowTheme matches the title bar and backdrop to a light or dark palette. Wails v3 has
// no runtime theme switch, so this goes to the window directly.
func (a *App) SetWindowTheme(light bool) {
	if a.win != nil {
		if h := a.win.NativeWindow(); h != nil {
			w32.SetTheme(uintptr(h), !light)
		}
	}
}

// GitChanges is what `git diff HEAD` and untracked files say changed in dir, or null when
// dir is not a git working tree.
func (a *App) GitChanges(dir string) (any, error) {
	git := func(args ...string) (string, error) {
		// A repo's own fsmonitor would run a command it names.
		cmd := exec.Command("git", append([]string{"-c", "core.fsmonitor=false", "-C", dir}, args...)...)
		// No console at all: a hidden one fails to start (0xc0000142) under some parents.
		cmd.SysProcAttr = pty.Hidden()
		var stderr strings.Builder
		cmd.Stderr = &stderr
		out, e := cmd.Output()
		if e != nil {
			e = fmt.Errorf("git %s: %w: %s", args[0], e, strings.TrimSpace(stderr.String()))
		}
		return string(out), e
	}
	inside, e := git("rev-parse", "--is-inside-work-tree")
	if e != nil && strings.Contains(e.Error(), "not a git repository") || e == nil && strings.TrimSpace(inside) != "true" {
		return nil, nil
	} else if e != nil {
		return nil, e
	}
	stat, e := git("diff", "--shortstat", "HEAD")
	if e != nil {
		return nil, e
	}
	untracked, e := git("ls-files", "--others", "--exclude-standard")
	if e != nil {
		return nil, e
	}
	lines := strings.FieldsFunc(untracked, func(r rune) bool { return r == '\n' || r == '\r' })
	out := core.Object{"files": int64(0), "insertions": int64(0), "deletions": int64(0), "untracked": int64(len(lines))}
	for _, m := range regexp.MustCompile(`(\d+) (file|insertion|deletion)`).FindAllStringSubmatch(stat, -1) {
		n, _ := strconv.ParseInt(m[1], 10, 64)
		out[map[string]string{"file": "files", "insertion": "insertions", "deletion": "deletions"}[m[2]]] = n
	}
	branch, e := git("branch", "--show-current")
	if branch = strings.TrimSpace(branch); e == nil && branch == "" {
		branch, _ = git("rev-parse", "--short", "HEAD")
	}
	out["branch"] = strings.TrimSpace(branch)
	return out, nil
}

// ClaudeUsage is the default account's plan limits. Only the ~/.claude login's go in the
// history, so another account's readings never mix into its fill graph.
func (a *App) ClaudeUsage() (any, error) {
	acc, ok := a.account(a.defaultAccount())
	if ok {
		return claudeUsage(&acc)
	}
	v, e := claudeUsage(nil)
	if e == nil {
		a.history.record(a.config, "claude", v)
	}
	return v, e
}

func (a *App) CodexUsage() (any, error) {
	v, e := a.limits.read(a.getSettings())
	if e == nil && v != nil {
		a.history.record(a.config, "codex", v)
	}
	return v, e
}

// LimitsHistory is every plan-limit reading of the last 8 days, oldest first, for the
// usage page's fill graph and forecast (#27, #161).
func (a *App) LimitsHistory() ([]core.Object, error) { return a.history.read(a.config) }

func (a *App) CodexUsageStop() { a.limits.stop() }

// newerRelease is the latest GitHub release when it is newer than the running build, else nil.
func newerRelease(current string) (any, error) {
	r, e := latestRelease()
	if e != nil || !newer(strings.TrimPrefix(r.Tag, "v"), current) || !validURL(r.URL) {
		return nil, e
	}
	exe, _ := os.Executable()
	return core.Object{"version": strings.TrimPrefix(r.Tag, "v"), "current": current, "url": r.URL, "installable": installKind(exe) != ""}, nil
}

// newer compares dotted versions number by number; a missing part counts as 0. A
// prerelease (`0.7.3-beta`) comes before the release of the same number.
func newer(a, b string) bool {
	a, preA, _ := strings.Cut(a, "-")
	b, preB, _ := strings.Cut(b, "-")
	x, y := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < max(len(x), len(y)); i++ {
		var m, n int
		if i < len(x) {
			m, _ = strconv.Atoi(x[i])
		}
		if i < len(y) {
			n, _ = strconv.Atoi(y[i])
		}
		if m != n {
			return m > n
		}
	}
	return preA == "" && preB != ""
}

func validURL(url string) bool {
	lower := strings.ToLower(url)
	if !(strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://")) || len(url) <= 8 {
		return false
	}
	for _, r := range url {
		if r <= ' ' || r == '"' {
			return false
		}
	}
	return true
}
func openTarget(target string) error {
	verb, _ := windows.UTF16PtrFromString("open")
	path, e := windows.UTF16PtrFromString(target)
	if e != nil {
		return e
	}
	return windows.ShellExecute(0, verb, path, nil, nil, windows.SW_SHOWNORMAL)
}
