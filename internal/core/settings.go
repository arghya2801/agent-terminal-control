package core

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"
)

type Object = map[string]any

func Str(v any) string { s, _ := v.(string); return s }
func Obj(v any) Object {
	m, _ := v.(map[string]any)
	if m == nil {
		return Object{}
	}
	return m
}
func Arr(v any) []any   { a, _ := v.([]any); return a }
func Num(v any) float64 { n, _ := v.(float64); return n }
func Bool(v any) bool   { b, _ := v.(bool); return b }
func Clone(v any) any   { b, _ := json.Marshal(v); var out any; _ = json.Unmarshal(b, &out); return out }
func Home() string      { h, _ := os.UserHomeDir(); return h }
func ConfigDir() string {
	if d := os.Getenv("ATC_CONFIG_DIR"); d != "" {
		a, _ := filepath.Abs(d)
		return a
	}
	d := os.Getenv("APPDATA")
	if d == "" {
		d = os.TempDir()
	}
	return filepath.Join(d, "Agent Terminal Control")
}
func Defaults() Object {
	return Object{
		"version":  1,
		"projects": Object{"claudeProjectsDir": nil, "pinned": []any{}, "names": Object{}, "sessionNames": Object{}, "sessionAccounts": Object{}, "archived": []any{}, "pinnedSessions": []any{}, "snoozed": Object{}},
		"ui": Object{"sidebarWidth": 260, "viewerWidth": 300, "sidebarOpen": true, "sessionsPerProject": 15, "zoom": 1.0, "notifications": true, "restoreTabs": true, "theme": "ATC Dark", "groupSubfolders": false, "groupByBranch": false, "sidebarView": "open", "machineView": "tiles", "animations": "system", "animationSpeed": 1.0,
			"usageResetTime": true, "showTabBar": false, "outputGraph": true, "taskAgent": "claude", "taskProject": "", "newTabIn": "home", "confirmClose": true, "agentView": "chat", "confirmSwitch": true,
			"toasts": true, "toastSeconds": 6, "limitsRefreshSec": 300, "codexRefreshSec": 300, "renameModel": "haiku",
			"chatFontSize": 13, "chatFontFamily": "", "accent": "", "backdrop": "mica", "stateShapes": false,
			"notifyFinished": true, "notifyAsking": true, "toastCorner": "bottom-right", "stopAtWeeklyReset": false,
			"hideToolCalls":    false,
			"warmAtReset":      false,
			"keepAwake":        true,
			"blockedDetection": true, "checkUpdates": true, "updateHours": 24, "checkClis": true, "setupSeen": false, "rowProject": true, "rowState": true, "rowContext": true, "keys": Object{},
			"idleWarn": true, "idleWarnMinutes": 50, "idleWarnColor": "",
			"slashFocus": true, "showModeKeyHint": true, "slashRecentFirst": true, "defaultSidebarView": "open", "showScratchGroup": true, "autoName": true, "describeThreads": true, "openGroup": "state", "sidebarDensity": "comfortable",
			"fontFamily": "", "fontSize": 13, "corners": "default", "hide": []any{}, "tabClose": "hover", "sidebarSide": "left", "tabBarPosition": "top",
			"chatWidth": 680, "chatLineHeight": 1.6, "chatSpacing": "comfortable", "userBubble": "right", "userBubbleWidth": 85,
			"codeWrap": false, "codeFontFamily": "", "toolsOpen": false, "thinkingOpen": false, "projectThemes": Object{}, "profiles": Object{}},
		"agent":  Object{"alwaysAllowProject": true, "showSubagents": true, "suggestions": true, "atcTools": true, "resumeAtReset": false, "idleStopMinutes": 10, "runtime": "auto"},
		"prices": Object{"litellm": true},
		"terminal": Object{"fontFamily": "\"FiraCode Nerd Font Mono\", \"Cascadia Mono\", Consolas, monospace", "fontSize": 13, "scrollback": 10000,
			"cursorStyle": "bar", "cursorBlink": true, "lineHeight": 1.0, "shell": "auto", "loadProfile": true, "gpuTabs": 4},
		"cost": Object{"switchHint": true, "newSessionAbove": 100000, "longCache": true, "compactHint": true, "compactAbove": 150000, "subagentModel": "inherit"},
		// chatArgs start a chat. Claude gets no built-in tools and no MCP servers; `--tools=`
		// rather than `--tools ""`, which Windows PowerShell drops. Codex has no switch for
		// its tools or MCP servers, so it gets a read-only sandbox for commands.
		"config": Object{"extraFiles": []any{}},
		"claude": Object{"enabled": true, "command": "claude", "args": []any{}, "chatArgs": []any{"--tools=", "--strict-mcp-config"}, "resumeArgs": []any{"--resume", "{session}"}, "scratchDir": nil, "atcLabel": true, "account": "", "defaultEffort": "medium"},
		"codex":  Object{"enabled": true, "command": "codex", "args": []any{}, "chatArgs": []any{"--sandbox", "read-only"}, "resumeArgs": []any{"resume", "{session}"}, "homeDir": nil, "defaultEffort": "medium"},
		// Off until asked for. Its terminal resumes a session, or starts one.
		"opencode": Object{"enabled": false, "command": "opencode", "args": []any{}, "resumeArgs": []any{"--session", "{session}"}, "defaultEffort": ""},
	}
}

// Providers are the agents ATC runs, in the order it lists them.
var Providers = []string{"claude", "codex", "opencode"}

// Merge lays src over dst. Keys dst lacks are kept: a newer ATC sharing the file wrote them.
func Merge(dst, src Object) {
	for k, v := range src {
		if m, ok := v.(map[string]any); ok {
			if d, ok := dst[k].(map[string]any); ok {
				if k == "names" || k == "sessionNames" || k == "sessionAccounts" || k == "keys" || k == "projectThemes" || k == "profiles" || k == "snoozed" {
					dst[k] = m
				} else {
					Merge(d, m)
				}
				continue
			}
		}
		dst[k] = v
	}
}
func LoadSettings(path string) (Object, error) {
	s := Defaults()
	b, e := os.ReadFile(path)
	if os.IsNotExist(e) {
		return s, nil
	}
	if e != nil {
		return s, e
	}
	parsed, e := ParseSettings(b)
	if e != nil {
		return s, e
	}
	return parsed, nil
}
func Save(path string, v any) error {
	b, e := json.MarshalIndent(v, "", "  ")
	if e != nil {
		return e
	}
	return WriteFile(path, b)
}

// KeepBad copies a file that does not load to path.bad-<time>, before anything writes over it.
func KeepBad(path string, b []byte) (string, error) {
	bad := path + ".bad-" + time.Now().Format("20060102-150405.000")
	return bad, WriteFile(bad, b)
}

// WriteFile replaces path atomically.
func WriteFile(path string, b []byte) error {
	if e := os.MkdirAll(filepath.Dir(path), 0700); e != nil {
		return e
	}
	f, e := os.CreateTemp(filepath.Dir(path), ".atc-*.tmp")
	if e != nil {
		return e
	}
	tmp := f.Name()
	defer os.Remove(tmp)
	if _, e = f.Write(b); e != nil {
		f.Close()
		return e
	}
	if e = f.Sync(); e != nil {
		f.Close()
		return e
	}
	if e = f.Close(); e != nil {
		return e
	}
	// Windows readers and antivirus scanners can briefly deny replacement.
	// Retry sharing/access conflicts while retaining the original atomic rename.
	for attempt := 0; ; attempt++ {
		err := os.Rename(tmp, path)
		if err == nil {
			return nil
		}
		if attempt >= 20 || !(errors.Is(err, syscall.Errno(5)) || errors.Is(err, syscall.Errno(32)) || errors.Is(err, syscall.Errno(33))) {
			return err
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// LegacyNotes renders the retired tasks (tasks.json, else tasks left in settings.json) as a
// markdown checklist for notes.md, each task's notes indented under it (#132).
func LegacyNotes(config string) string {
	var tasks []any
	if b, e := os.ReadFile(filepath.Join(config, "tasks.json")); e == nil {
		_ = json.Unmarshal(b, &tasks)
	} else if b, e := os.ReadFile(filepath.Join(config, "settings.json")); e == nil {
		var s Object
		if json.Unmarshal(b, &s) == nil {
			tasks = Arr(s["tasks"])
		}
	}
	var out strings.Builder
	for _, item := range tasks {
		t := Obj(item)
		box, title := " ", strings.Join(strings.Fields(Str(t["title"])), " ")
		if Str(t["state"]) == "done" {
			box = "x"
		}
		if title == "" {
			title = "Untitled"
		}
		fmt.Fprintf(&out, "- [%s] %s\n", box, title)
		for _, line := range strings.Split(Str(t["notes"]), "\n") {
			if strings.TrimSpace(line) != "" {
				out.WriteString("  " + strings.TrimRight(line, "\r") + "\n")
			}
		}
	}
	return out.String()
}

// MigrateSettings copies settings.json from a pre-rename config folder. A copy, never a
// move, and never over existing settings.
func MigrateSettings(legacy, current string) bool {
	target := filepath.Join(current, "settings.json")
	if _, e := os.Stat(target); !os.IsNotExist(e) {
		return false
	}
	b, e := os.ReadFile(filepath.Join(legacy, "settings.json"))
	if e != nil || os.MkdirAll(current, 0700) != nil {
		return false
	}
	return os.WriteFile(target, b, 0600) == nil
}

// ProjectionChanged reports whether a settings save changes which sessions the sidebar
// shows or where they are read from. Font, zoom and view changes must not rescan (#87).
func ProjectionChanged(prev, next Object, config string) bool {
	same := func(k string) bool {
		a, _ := json.Marshal(prev[k])
		b, _ := json.Marshal(next[k])
		return string(a) == string(b)
	}
	return !same("projects") || !same("codex") || !same("opencode") || Scratch(prev, config) != Scratch(next, config)
}

// ClaudeDir is where Claude Code keeps its files.
func ClaudeDir() string {
	if d := os.Getenv("CLAUDE_CONFIG_DIR"); d != "" {
		return d
	}
	return filepath.Join(Home(), ".claude")
}
func Roots(s Object) (string, string) {
	c := Str(Obj(s["projects"])["claudeProjectsDir"])
	if strings.TrimSpace(c) == "" {
		c = filepath.Join(ClaudeDir(), "projects")
	}
	x := Str(Obj(s["codex"])["homeDir"])
	if strings.TrimSpace(x) == "" {
		x = os.Getenv("CODEX_HOME")
	}
	if x == "" {
		x = filepath.Join(Home(), ".codex")
	}
	return c, x
}
func Scratch(s Object, config string) string {
	if p := Str(Obj(s["claude"])["scratchDir"]); strings.TrimSpace(p) != "" {
		return p
	}
	return filepath.Join(config, "scratch")
}

// Chats is where ATC started chat sessions before they moved into the scratch directory.
// Still indexed, so those older chats stay in the Scratch view.
func Chats(config string) string { return filepath.Join(config, "chats") }

// PowerShell takes the curly single quotes as quotes too.
var quotes = strings.NewReplacer("'", "''", "\u2018", "\u2018\u2018", "\u2019", "\u2019\u2019", "\u201a", "\u201a\u201a", "\u201b", "\u201b\u201b")

// Quote makes s one literal PowerShell string.
func Quote(s string) string { return "'" + quotes.Replace(s) + "'" }
func Argument(s string) string {
	if s == "" {
		return Quote(s)
	}
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || strings.ContainsRune("_-./\\:", r)) {
			return Quote(s)
		}
	}
	return s
}

// Codex always runs with --no-daemon: its background server often fails to start under ATC (#133).
// AgentCommand is the PowerShell line that starts an agent: the launch arguments, then
// with chat the chat arguments, then the resume arguments for a session.
func AgentCommand(s Object, provider, session string, chat bool) string {
	cfg := Obj(s[provider])
	exe := Str(cfg["command"])
	if !slices.Contains(Providers, exe) {
		exe = "& " + Quote(exe)
	}
	parts := []string{exe}
	if provider == "codex" {
		parts = append(parts, "--no-daemon")
	}
	// Before the args, so an effort given there still wins. OpenCode's terminal takes none.
	if e := Str(cfg["defaultEffort"]); e != "" && provider == "codex" {
		parts = append(parts, "-c", Argument("model_reasoning_effort="+e))
	} else if e != "" && provider == "claude" {
		parts = append(parts, "--effort", Argument(e))
	}
	add := func(key string) {
		for _, a := range Arr(cfg[key]) {
			parts = append(parts, Argument(strings.ReplaceAll(Str(a), "{session}", session)))
		}
	}
	add("args")
	if chat {
		add("chatArgs")
	}
	if session != "" {
		add("resumeArgs")
	}
	cmd := strings.Join(parts, " ")
	if provider == "codex" && strings.TrimSpace(Str(cfg["homeDir"])) != "" {
		_, h := Roots(s)
		cmd = "$env:CODEX_HOME = " + Quote(h) + "; " + cmd
	}
	// OpenCode's terminal would start its shared server as its own child, and closing the
	// tab would stop it for every other session.
	if provider == "opencode" && !slices.ContainsFunc(Arr(cfg["args"]), func(a any) bool {
		return strings.HasPrefix(Str(a), "--standalone") || strings.HasPrefix(Str(a), "--server")
	}) {
		cmd = exe + " service start | Out-Null; " + cmd
	}
	return cmd
}
