package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"atc/internal/core"
	"github.com/fsnotify/fsnotify"
)

func TestTasksMoveIntoNotesOnceAndStayOnDisk(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("ATC_CONFIG_DIR", dir)
	tasks := `[{"id":1,"title":"keep me","state":"done"}]`
	os.WriteFile(filepath.Join(dir, "tasks.json"), []byte(tasks), 0600)
	a := NewApp(dir)
	a.load()
	if a.notes != "- [x] keep me\n" {
		t.Fatalf("%q", a.notes)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "tasks.json")); string(b) != tasks {
		t.Fatal("tasks.json was changed")
	}
	// Once notes.md exists, it is the only source, even when emptied.
	os.WriteFile(filepath.Join(dir, "notes.md"), nil, 0600)
	a.load()
	if a.notes != "" {
		t.Fatalf("tasks migrated twice: %q", a.notes)
	}
}
func TestACancelledDialogIsNotAnError(t *testing.T) {
	if path, e := orCancelled("", fmt.Errorf("cancelled by user")); path != "" || e != nil {
		t.Fatal(path, e)
	}
	if _, e := orCancelled("", fmt.Errorf("access denied")); e == nil {
		t.Fatal("a real failure was hidden")
	}
}
func badCopy(t *testing.T, path, want string) {
	t.Helper()
	copies, _ := filepath.Glob(path + ".bad-*")
	for _, c := range copies {
		if b, _ := os.ReadFile(c); string(b) == want {
			return
		}
	}
	t.Fatal("no copy holds the original bytes", copies)
}
func TestAMalformedSettingsFileSurvivesASave(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("ATC_CONFIG_DIR", dir)
	path := filepath.Join(dir, "settings.json")
	original := `{"ui":{"zoom":1.2} "projects":{}}`
	os.WriteFile(path, []byte(original), 0600)
	a := NewApp(dir)
	a.load()
	if !strings.Contains(a.SettingsError(), path+".bad-") {
		t.Fatalf("%q", a.SettingsError())
	}
	if e := a.SettingsSet(core.Defaults()); e != nil {
		t.Fatal(e)
	}
	badCopy(t, path, original)
}
func TestABadEditWhileRunningSurvivesASave(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("ATC_CONFIG_DIR", dir)
	path := filepath.Join(dir, "settings.json")
	a := NewApp(dir)
	a.load()
	for i, save := range []func(){a.refreshFiles, func() {}} {
		original := fmt.Sprintf(`{"ui":{"zoom":"%d"}}`, i)
		os.WriteFile(path, []byte(original), 0600)
		save() // the watcher saw it, or the app saved before it did
		if e := a.SettingsSet(core.Defaults()); e != nil {
			t.Fatal(e)
		}
		badCopy(t, path, original)
		if !strings.Contains(a.SettingsError(), "ui.zoom") {
			t.Fatalf("%q", a.SettingsError())
		}
	}
}
func TestSettingsUnreadAtStartupAreNotSavedOver(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("ATC_CONFIG_DIR", dir)
	path := filepath.Join(dir, "settings.json")
	os.Mkdir(path, 0700) // unreadable
	a := NewApp(dir)
	a.load()
	if e := a.SettingsSet(core.Defaults()); e == nil {
		t.Fatal("saved over a file that was never read")
	}
	os.Remove(path)
	original := `{"ui":{"sidebarWidth":300}}`
	os.WriteFile(path, []byte(original), 0600)
	if e := a.SettingsSet(core.Defaults()); e == nil {
		t.Fatal("the defaults from startup replaced the file")
	}
	if b, _ := os.ReadFile(path); string(b) != original || core.Num(core.Obj(a.SettingsGet()["ui"])["sidebarWidth"]) != 300 {
		t.Fatal(string(b))
	}
}
func TestASaveKeepsSettingsThisVersionDoesNotKnow(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("ATC_CONFIG_DIR", dir)
	path := filepath.Join(dir, "settings.json")
	os.WriteFile(path, []byte(`{"later":{"a":1},"ui":{"laterToo":"x"}}`), 0600)
	a := NewApp(dir)
	a.load()
	s := a.SettingsGet()
	core.Obj(s["ui"])["sidebarWidth"] = 300
	if e := a.SettingsSet(s); e != nil {
		t.Fatal(e)
	}
	saved, e := core.LoadSettings(path)
	if e != nil || core.Num(core.Obj(saved["later"])["a"]) != 1 || core.Obj(saved["ui"])["laterToo"] != "x" || core.Num(core.Obj(saved["ui"])["sidebarWidth"]) != 300 {
		t.Fatal(saved, e)
	}
}
func TestAGrowingTranscriptSendsItsTimeAndNotTheIndex(t *testing.T) {
	dir, projects := t.TempDir(), t.TempDir()
	t.Setenv("ATC_CONFIG_DIR", dir)
	settings, _ := json.Marshal(core.Object{"projects": core.Object{"claudeProjectsDir": projects}, "codex": core.Object{"homeDir": t.TempDir()}})
	os.WriteFile(filepath.Join(dir, "settings.json"), settings, 0600)
	id := "11111111-1111-4111-8111-111111111111"
	file := filepath.Join(projects, "p", id+".jsonl")
	os.MkdirAll(filepath.Dir(file), 0700)
	line := func(kind, text string) string {
		return jsonText(core.Object{"type": kind, "sessionId": id, "cwd": projects, "timestamp": "2026-01-01T00:00:00Z", "message": core.Object{"role": kind, "content": text}}) + "\n"
	}
	os.WriteFile(file, []byte(line("user", "hello")), 0600)
	a := NewApp(dir)
	a.load()
	var got []string
	var moved any
	a.onEmit = func(name string, v any) { got, moved = append(got, name), v }
	a.refreshFiles()
	a.refreshFiles()
	if !slices.Equal(got, []string{"index://updated"}) {
		t.Fatal(got)
	}
	os.WriteFile(file, []byte(line("user", "hello")+line("assistant", "hi")), 0600)
	at := time.Now().Add(time.Minute)
	os.Chtimes(file, at, at)
	a.refreshFiles()
	if !slices.Equal(got, []string{"index://updated", "activity://updated"}) || moved.(map[string]int64)["claude:"+id] != at.UnixMilli() {
		t.Fatal(got, moved)
	}
}
func TestConstantWritesDoNotHoldBackTheRefresh(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("ATC_CONFIG_DIR", dir)
	settings, _ := json.Marshal(core.Object{"projects": core.Object{"claudeProjectsDir": t.TempDir()}, "codex": core.Object{"homeDir": t.TempDir()}})
	os.WriteFile(filepath.Join(dir, "settings.json"), settings, 0600)
	a := NewApp(dir)
	a.load()
	events := make(chan fsnotify.Event)
	a.watcher = &fsnotify.Watcher{Events: events, Errors: make(chan error)}
	ctx, cancel := context.WithCancel(context.Background())
	a.ctx = ctx
	done := make(chan struct{})
	go func() { a.watch(); close(done) }()
	defer func() { cancel(); <-done }()
	os.WriteFile(filepath.Join(dir, "notes.md"), []byte("x"), 0600)
	for start := time.Now(); time.Since(start) < 4*time.Second; time.Sleep(50 * time.Millisecond) {
		events <- fsnotify.Event{Name: filepath.Join(dir, "notes.md"), Op: fsnotify.Write}
		if a.NotesGet() == "x" {
			return
		}
	}
	t.Fatal("no refresh while the writes went on")
}
func TestInvalidSettingsAreNeverRewrittenOnLoad(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("ATC_CONFIG_DIR", dir)
	path := filepath.Join(dir, "settings.json")
	original := `{"ui":{"zoom":"1.2"},"tasks":[{"id":1,"title":"keep me"}]}`
	os.WriteFile(path, []byte(original), 0600)
	if _, e := core.LoadSettings(path); e == nil {
		t.Fatal("fixture must fail settings validation")
	}
	NewApp(dir).load()
	if b, _ := os.ReadFile(path); string(b) != original {
		t.Fatalf("invalid settings were rewritten: %s", b)
	}
}
func TestOpenArgIsAbsolute(t *testing.T) {
	wd, _ := os.Getwd()
	for args, want := range map[string]string{
		"--open repo":      filepath.Join(wd, "repo"),
		`--open=C:\code\x`: `C:\code\x`,
		"--open":           "",
		"--other repo":     "",
	} {
		if got := openArg(strings.Fields(args)); got != want {
			t.Errorf("openArg(%q) = %q, want %q", args, got, want)
		}
	}
}

func TestAppVersionComesFromWailsJSON(t *testing.T) {
	b, _ := os.ReadFile("package.json")
	var pkg struct{ Version string }
	json.Unmarshal(b, &pkg)
	if appVersion == "" || appVersion != pkg.Version {
		t.Fatalf("wails.json says %q, package.json says %q", appVersion, pkg.Version)
	}
}
func TestNewerComparesVersionsNumerically(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want bool
	}{{"0.10.0", "0.9.3", true}, {"0.6.0", "0.6.0", false}, {"0.6", "0.6.1", false}, {"1.0.0", "0.99.99", true}, {"0.7.1", "0.7.3-beta", false}, {"0.7.3", "0.7.3-beta", true}, {"0.7.3-beta", "0.7.3", false},
		{"1.4.0", "1.3.14", true}, {"1.4.0", "1.4.5", false}, {"1.4.0", "2.0", false}, {"1.4.1", "1.4", true}} {
		if newer(c.a, c.b) != c.want {
			t.Error(c)
		}
	}
}
func TestLinksAndCommands(t *testing.T) {
	for _, url := range []string{"https://github.com/a/b?c=1&d=2", "HTTP://x.y", "https://www.google.com/maps/@51.5,-0.12,14z"} {
		if !validURL(url) {
			t.Fatal(url)
		}
	}
	for _, url := range []string{"file:///C:/Windows/System32/calc.exe", `C:\Windows\notepad.exe`, "javascript:alert(1)", "https://", "https://a b", "https://a\"b", "ms-settings:"} {
		if validURL(url) {
			t.Fatal(url)
		}
	}
	a := NewApp(t.TempDir())
	a.load()
	if e := a.PtyWrite("missing", ""); e == nil {
		t.Fatal("missing terminal accepted")
	}
	if _, e := a.AgentCommand("wrong", "", false, "", true); e == nil {
		t.Fatal("invalid provider accepted")
	}
	if cmd, e := a.AgentCommand("opencode", "", false, "it's", false); e != nil || !strings.HasSuffix(cmd, " --prompt 'it''s'") {
		t.Fatal(cmd, e)
	}
	if e := a.OpenInExplorer(os.Args[0]); e == nil {
		t.Fatal("opened a file, which would run it")
	}
}
func TestLimitResponseNotificationsErrorsCancellation(t *testing.T) {
	messages := make(chan core.Object, 4)
	messages <- core.Object{"method": "account/updated"}
	messages <- core.Object{"id": float64(2), "result": core.Object{"rateLimits": nil}}
	v, e := limitResponse(context.Background(), messages, 2)
	if e != nil || core.Obj(v)["rateLimits"] != nil {
		t.Fatal(v, e)
	}
	messages <- core.Object{"id": float64(3), "error": core.Object{"message": "not signed in"}}
	if _, e = limitResponse(context.Background(), messages, 3); e == nil {
		t.Fatal("error lost")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Millisecond)
	defer cancel()
	if _, e = limitResponse(ctx, messages, 4); e == nil {
		t.Fatal("cancel ignored")
	}
}
func TestMissingCustomCLIReportsError(t *testing.T) {
	s := core.Defaults()
	core.Obj(s["codex"])["command"] = "atc-nonexistent-codex-123.exe"
	var client limitsClient
	if _, e := client.read(s); e == nil {
		t.Fatal("missing customized CLI hidden")
	}
}
func TestPersistenceReloadDoesNotLoseLatestSave(t *testing.T) {
	dir := t.TempDir()
	a := NewApp(dir)
	a.load()
	s := a.getSettings()
	core.Obj(s["projects"])["claudeProjectsDir"] = filepath.Join(dir, "claude")
	core.Obj(s["codex"])["homeDir"] = filepath.Join(dir, "codex")
	a.settings = s
	core.Save(filepath.Join(dir, "settings.json"), s)
	a.lastSettings = jsonText(s)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; i < 20; i++ {
			a.refreshFiles()
		}
	}()
	for i := 0; i < 20; i++ {
		if err := a.NotesSet(fmt.Sprintf("note %d", i)); err != nil {
			t.Fatal(err)
		}
	}
	wg.Wait()
	a.refreshFiles()
	if got := a.NotesGet(); got != "note 19" {
		t.Fatal(got)
	}
	// An edit made outside ATC is picked up.
	os.WriteFile(filepath.Join(dir, "notes.md"), []byte("from an editor"), 0600)
	a.refreshFiles()
	if got := a.NotesGet(); got != "from an editor" {
		t.Fatal(got)
	}
}
func TestHeadlessCommandsAndValidation(t *testing.T) {
	dir := t.TempDir()
	a := NewApp(dir)
	a.load()
	if err := a.SettingsSet(nil); err == nil {
		t.Fatal("SettingsSet accepted a missing payload")
	}
	path, err := a.ScratchDir()
	if err != nil || !core.IsDir(path) {
		t.Fatal(path, err)
	}
	os.MkdirAll(filepath.Join(dir, "themes"), 0700)
	os.WriteFile(filepath.Join(dir, "themes", "valid.json"), []byte(`{"background":"#123456"}`), 0600)
	os.WriteFile(filepath.Join(dir, "themes", "bad.json"), []byte("{bad"), 0600)
	if v := a.ListThemes(); len(v) != 1 {
		t.Fatal(v)
	}
}

// A release build runs the embedded sidecar, written beside the settings once.
func TestEmbeddedSidecarIsWrittenOnce(t *testing.T) {
	dir := t.TempDir()
	path, err := extractSidecar(dir)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(path)
	if len(b) < 100_000 {
		t.Fatalf("%s is not the sidecar bundle (%d bytes)", path, len(b))
	}
	st, _ := os.Stat(path)
	if again, err := extractSidecar(dir); err != nil || again != path {
		t.Fatal(again, err)
	}
	if st2, _ := os.Stat(path); !st2.ModTime().Equal(st.ModTime()) {
		t.Fatal("rewrote an unchanged sidecar")
	}
	if _, err := agentExe("claude", "definitely-not-a-cli"); err == nil || !strings.Contains(err.Error(), "Settings > Agents") {
		t.Fatal(err)
	}
}
func TestBackoffHonoursRetryAfterThenDoublesUpToHalfAnHour(t *testing.T) {
	var b backoff
	now := time.Now()
	if b.blocked(now) != nil {
		t.Fatal("blocked before any 429")
	}
	b.hit("120", now)
	if b.blocked(now.Add(119*time.Second)) == nil || b.blocked(now.Add(121*time.Second)) != nil {
		t.Fatal("Retry-After not honoured", b.until.Sub(now))
	}
	for _, want := range []time.Duration{4, 8, 16, 30, 30} {
		b.hit("", now)
		if b.wait != want*time.Minute {
			t.Fatal(b.wait, want)
		}
	}
	b.reset()
	b.hit("", now)
	if b.wait != 2*time.Minute {
		t.Fatal("a success did not reset the wait", b.wait)
	}
}
func TestGitChangesCountsTheDiffAndUntrackedFiles(t *testing.T) {
	dir := t.TempDir()
	a := NewApp(t.TempDir())
	if c, e := a.GitChanges(dir); c != nil || e != nil {
		t.Fatal("a plain folder reported changes")
	}
	run := func(args ...string) {
		cmd := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=t", "-c", "user.email=t@t"}, args...)...)
		if out, e := cmd.CombinedOutput(); e != nil {
			t.Fatal(string(out))
		}
	}
	run("init", "-q", "-b", "work")
	os.WriteFile(filepath.Join(dir, "a.txt"), []byte("one\n"), 0600)
	run("add", ".")
	run("commit", "-qm", "first")
	os.WriteFile(filepath.Join(dir, "a.txt"), []byte("two\nthree\n"), 0600)
	os.WriteFile(filepath.Join(dir, "new file.txt"), []byte("x"), 0600)
	c, e := a.GitChanges(dir)
	got := core.Obj(c)
	if got["files"] != int64(1) || got["insertions"] != int64(2) || got["deletions"] != int64(1) || got["untracked"] != int64(1) || got["branch"] != "work" || e != nil {
		t.Fatal(got, e)
	}
}
func TestLimitHistoryKeepsChangesForEightDays(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "limits-history.jsonl")
	old := fmt.Sprintf(`{"t":%d,"provider":"claude","body":{"five_hour":{"utilization":1}}}`, time.Now().Add(-9*24*time.Hour).UnixMilli())
	os.WriteFile(path, []byte(old+"\n"), 0600)
	var h limitHistory
	h.record(dir, "claude", core.Object{"five_hour": core.Object{"utilization": 10}})
	h.record(dir, "claude", core.Object{"five_hour": core.Object{"utilization": 10}})
	h.record(dir, "codex", core.Object{"rateLimits": nil})
	h.record(dir, "claude", core.Object{"five_hour": core.Object{"utilization": 12}})
	got, e := h.read(dir)
	if e != nil || len(got) != 3 || got[0]["provider"] != "claude" || got[1]["provider"] != "codex" {
		t.Fatal(got, e)
	}
	if b, _ := os.ReadFile(path); strings.Contains(string(b), `"utilization":1}`) {
		t.Fatal("a 9-day-old reading was kept")
	}
}
func TestClaudeUsageHonorsIsolatedHome(t *testing.T) {
	t.Setenv("CLAUDE_CONFIG_DIR", t.TempDir())
	if _, err := claudeUsage(nil); err == nil || !strings.Contains(err.Error(), "not signed in") {
		t.Fatal(err)
	}
}

// The executable doubles as a deterministic Codex app-server for integration tests.
func TestMain(m *testing.M) {
	if mode := os.Getenv("ATC_TEST_APP_SERVER"); mode != "" && len(os.Args) > 1 && os.Args[1] == "app-server" {
		if mode == "hang" {
			time.Sleep(time.Minute)
			os.Exit(0)
		}
		decoder := json.NewDecoder(os.Stdin)
		encoder := json.NewEncoder(os.Stdout)
		var request core.Object
		if decoder.Decode(&request) != nil || request["method"] != "initialize" {
			os.Exit(2)
		}
		encoder.Encode(core.Object{"id": 1, "result": core.Object{}})
		if decoder.Decode(&request) != nil || request["method"] != "initialized" {
			os.Exit(3)
		}
		if decoder.Decode(&request) != nil || request["method"] != "account/rateLimits/read" {
			os.Exit(4)
		}
		encoder.Encode(core.Object{"method": "account/updated"})
		encoder.Encode(core.Object{"id": 2, "result": core.Object{"rateLimits": core.Object{"primary": core.Object{"usedPercent": 42}}}})
		os.Exit(0)
	}
	os.Exit(m.Run())
}
func TestCodexAppServerHandshakeAndCancellation(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	s := core.Defaults()
	core.Obj(s["codex"])["command"] = executable
	core.Obj(s["codex"])["homeDir"] = t.TempDir()
	t.Setenv("ATC_TEST_APP_SERVER", "reply")
	var client limitsClient
	result, err := client.read(s)
	if err != nil || core.Num(core.Obj(core.Obj(core.Obj(result)["rateLimits"])["primary"])["usedPercent"]) != 42 {
		t.Fatal(result, err)
	}
	t.Setenv("ATC_TEST_APP_SERVER", "hang")
	done := make(chan error, 1)
	go func() { _, err := client.read(s); done <- err }()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		client.mu.Lock()
		started := client.child != nil
		client.mu.Unlock()
		if started {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	client.stop()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("cancelled app-server reported success")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("app-server did not cancel")
	}
	client.mu.Lock()
	defer client.mu.Unlock()
	if client.child != nil || client.cancel != nil {
		t.Fatal("helper lifecycle not cleared")
	}
}

type testTransport func(*http.Request) (*http.Response, error)

func (f testTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestClaudeUsageResponseAndErrors(t *testing.T) {
	home := t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", home)
	previous := http.DefaultClient
	t.Cleanup(func() { http.DefaultClient = previous })
	for _, tc := range []struct {
		name, body string
		status     int
		wantError  bool
	}{{"success", `{"five_hour":{"utilization":25}}`, 200, false}, {"unauthorized", `{}`, 401, true}, {"malformed", `{broken`, 200, true}} {
		t.Run(tc.name, func(t *testing.T) {
			core.Save(filepath.Join(home, ".credentials.json"), core.Object{"claudeAiOauth": core.Object{"accessToken": "test-token", "expiresAt": time.Now().Add(time.Hour).UnixMilli(), "subscriptionType": "test"}})
			http.DefaultClient = &http.Client{Transport: testTransport(func(r *http.Request) (*http.Response, error) {
				if r.Method != "GET" || r.Header.Get("Authorization") != "Bearer test-token" || r.Header.Get("anthropic-beta") == "" {
					t.Error("invalid usage request")
				}
				return &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.body)), Header: make(http.Header)}, nil
			})}
			result, err := claudeUsage(nil)
			if (err != nil) != tc.wantError {
				t.Fatal(err)
			}
			if err == nil && (core.Obj(result)["subscriptionType"] != "test" || core.Num(core.Obj(core.Obj(result)["five_hour"])["utilization"]) != 25) {
				t.Fatal(result)
			}
		})
	}
	core.Save(filepath.Join(home, ".credentials.json"), core.Object{"claudeAiOauth": core.Object{"accessToken": "test-token", "expiresAt": 1}})
	if _, err := claudeUsage(nil); err == nil || !strings.Contains(err.Error(), "expired") {
		t.Fatal(err)
	}
}

func TestTheLogKeepsTwoDaysOfLines(t *testing.T) {
	a := NewApp(t.TempDir())
	old := time.Now().Add(-49 * time.Hour).Format("2006-01-02 15:04:05.000")
	recent := time.Now().Add(-time.Hour).Format("2006-01-02 15:04:05.000")
	os.WriteFile(filepath.Join(a.config, "atc.log"), []byte(old+" gone\n"+recent+" kept\n"), 0o600)
	if e := a.AppendLog("new\nline"); e != nil {
		t.Fatal(e)
	}
	b, _ := os.ReadFile(filepath.Join(a.config, "atc.log"))
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	if len(lines) != 2 || !strings.HasSuffix(lines[0], " kept") || !strings.HasSuffix(lines[1], " page: new line") {
		t.Fatal(lines)
	}
}

func TestArmWatchesClaudeProjectsButNotDeeper(t *testing.T) {
	claude, codex := t.TempDir(), t.TempDir()
	os.MkdirAll(filepath.Join(claude, `proj\session\subagents`), 0o700)
	os.MkdirAll(filepath.Join(codex, `sessions\2026\01`), 0o700)
	a := NewApp(t.TempDir())
	a.settings = core.Object{"projects": map[string]any{"claudeProjectsDir": claude}, "codex": map[string]any{"homeDir": codex}}
	a.watcher, _ = fsnotify.NewWatcher()
	defer a.watcher.Close()
	a.arm()
	watched := map[string]bool{}
	for _, p := range a.watcher.WatchList() {
		watched[p] = true
	}
	if !watched[filepath.Join(claude, "proj")] || watched[filepath.Join(claude, `proj\session`)] || !watched[filepath.Join(codex, `sessions\2026\01`)] {
		t.Fatal(a.watcher.WatchList())
	}
}

func TestConfigFiles(t *testing.T) {
	claude, proj := t.TempDir(), t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", claude)
	a := NewApp(t.TempDir())
	os.WriteFile(filepath.Join(proj, "CLAUDE.md"), nil, 0600)
	memory := filepath.Join(claude, "projects", regexp.MustCompile("[^A-Za-z0-9]").ReplaceAllString(proj, "-"), "memory")
	os.MkdirAll(memory, 0700)
	os.WriteFile(filepath.Join(memory, "MEMORY.md"), nil, 0600)
	got := a.ConfigFiles(proj)
	if last := got[len(got)-1]; last.Label != "Memory: MEMORY" || !last.Project || got[0].Project {
		t.Error(got)
	}
	if len(got) != 9 || got[0].Path != filepath.Join(claude, "settings.json") || got[0].Exists || got[4].Label != "ATC styles" || got[5].Path != filepath.Join(proj, "CLAUDE.md") || !got[5].Exists {
		t.Fatal(got)
	}
	for _, f := range []string{".claude/CLAUDE.md", ".claude/rules/go/tests.md", "web/CLAUDE.md", "node_modules/x/CLAUDE.md", "AGENTS.override.md"} {
		p := filepath.Join(proj, f)
		os.MkdirAll(filepath.Dir(p), 0700)
		os.WriteFile(p, nil, 0600)
	}
	groups := map[string]string{}
	for _, f := range append(a.ConfigFiles(proj), a.SubfolderConfigFiles(proj)...) {
		groups[f.Label] = f.Group
	}
	for label, group := range map[string]string{"Project instructions": "This project", "Project instructions, in .claude": "This project", "Rule: go/tests": "This project", "Codex override": "This project", "web/CLAUDE.md": "Subfolders", "node_modules/x/CLAUDE.md": "", "Memory: MEMORY": "Memory"} {
		if groups[label] != group {
			t.Errorf("%s is under %q, want %q", label, groups[label], group)
		}
	}
	if e := a.CreateConfigFile("", got[0].Path); e != nil {
		t.Fatal(e)
	}
	if e := a.CreateConfigFile("", got[0].Path); e == nil {
		t.Error("create overwrote")
	}
	if e := a.CreateConfigFile(proj, filepath.Join(proj, "AGENTS.md")); e != nil {
		t.Error(e)
	}
	if e := a.CreateConfigFile(proj, filepath.Join(proj, "x.txt")); e == nil {
		t.Error("created a non-config file")
	}
}

func TestTextFileGuards(t *testing.T) {
	a := NewApp(t.TempDir())
	dir := t.TempDir()
	file := filepath.Join(dir, "a.txt")
	os.WriteFile(file, []byte("one\r\ntwo"), 0600)
	if got, e := a.ReadTextFile(file); e != nil || got != "one\r\ntwo" {
		t.Fatalf("read = %q, %v", got, e)
	}
	if e := a.WriteTextFile(file, "three"); e != nil {
		t.Fatal(e)
	}
	if b, _ := os.ReadFile(file); string(b) != "three" {
		t.Fatalf("wrote %q", b)
	}
	bad := filepath.Join(dir, "bad.bin")
	os.WriteFile(bad, []byte{0xff, 0xfe}, 0600)
	big := filepath.Join(dir, "big.txt")
	os.WriteFile(big, make([]byte, maxTextFile+1), 0600)
	missing := filepath.Join(dir, "new.txt")
	for name, path := range map[string]string{"relative": "a.txt", "dir": dir, "binary": bad, "large": big, "missing": missing} {
		if _, e := a.ReadTextFile(path); e == nil {
			t.Errorf("read allowed: %s", name)
		}
	}
	if _, e := a.ReadTextFile(`\\host\share\a.txt`); e == nil {
		t.Error("read allowed a UNC path")
	}
	link := filepath.Join(dir, "link.txt")
	if os.Symlink(file, link) == nil {
		if _, e := a.ReadTextFile(link); e == nil {
			t.Error("read followed a symlink")
		}
		if e := a.WriteTextFile(link, "x"); e == nil {
			t.Error("write followed a symlink")
		}
	}
	if e := a.WriteTextFile(missing, "x"); e == nil {
		t.Error("write created a file")
	}
	if _, e := os.Stat(missing); e == nil {
		t.Error("file exists after write")
	}
	if e := a.WriteTextFile(file, "\xff"); e == nil {
		t.Error("write allowed invalid UTF-8")
	}
}
func TestOpenPathRefusesBadTargets(t *testing.T) {
	a := &App{}
	exe := filepath.Join(t.TempDir(), "x.exe")
	os.WriteFile(exe, nil, 0600)
	for _, p := range []string{"x.EXE", "a.ps1", "a.py", "a.xll", "a.wsc", "a.jnlp", "a.inf", "a.iso", "a.vhdx", "a.rdp", "a.search-ms",
		"a.docm", "a.dotm", "a.xlsm", "a.xltm", "a.xlam", "a.pptm", "a.potm", "a.ppsm", "a.ppam", "a.sldm"} {
		if !runsCode(p) {
			t.Errorf("runsCode(%q) is false", p)
		}
	}
	for _, p := range []string{"a.txt", "a.md", "a.pdf", "a.png", "a.docx", "noextension"} {
		if runsCode(p) {
			t.Errorf("runsCode(%q) is true", p)
		}
	}
	for _, p := range []string{"relative.md", `\\server\share\a.md`, filepath.Join(t.TempDir(), "missing.md"), exe + "::$DATA"} {
		if a.OpenPath(p) == nil {
			t.Errorf("OpenPath(%q) did not fail", p)
		}
	}
}

func TestSaveThemeKeepsTheFileInThemes(t *testing.T) {
	dir := t.TempDir()
	a := NewApp(dir)
	stem, e := a.SaveTheme(`..\..\evil: "x"`, core.Object{"background": "#000000"})
	if e != nil || stem != "evil x" {
		t.Fatalf("%q %v", stem, e)
	}
	if _, e := os.Stat(filepath.Join(dir, "themes", "evil x.json")); e != nil {
		t.Fatal(e)
	}
	if _, e := a.SaveTheme("..", core.Object{}); e == nil {
		t.Fatal("saved a theme with no usable name")
	}
}
