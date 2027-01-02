package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"atc/internal/core"
	"atc/internal/pty"
)

// Agent sessions run in one Node process, the sidecar in sidecar/agent.ts, which drives
// Claude through the Agent SDK, Codex through `codex app-server` and OpenCode through its
// background server. Go starts it with the first session, gives each session the CLI and
// arguments from settings, and routes the sidecar's lines to that session's channel.
type sidecar struct {
	mu       sync.Mutex
	wmu      sync.Mutex // orders writes to stdin
	cmd      *exec.Cmd
	job      *pty.Job // the sidecar and every CLI it starts
	stdin    io.WriteCloser
	channels map[string]string        // session id -> its event channel
	closing  map[string]chan struct{} // sessions AgentClose is waiting on, closed at their exit
}

var nextAgent atomic.Uint64

// AgentOpen starts an agent session in cwd, resuming session when it is set, and
// streams its events on channel. chat adds the chat arguments; model and effort, when set,
// choose them for the session; account is the Claude account it runs as.
func (a *App) AgentOpen(provider, cwd, session string, chat bool, model, effort, account, channel string) (string, error) {
	op, e := a.launch(provider, cwd, chat, account)
	if e != nil {
		return "", e
	}
	if provider == "opencode" {
		a.openCode.use(a)
	}
	op["op"], op["resume"], op["model"], op["effort"] = "open", session, model, effort
	agent := core.Obj(a.getSettings()["agent"])
	op["subagents"], op["suggestions"] = agent["showSubagents"] != false, agent["suggestions"] != false
	// A chat start asks for an agent without tools.
	op["tools"], op["chat"] = agent["atcTools"] != false && !chat, chat
	id, e := a.agents.send(a, op, channel)
	if e == nil && provider == "opencode" {
		a.openCode.chats.Store(id, true)
	}
	slog.Info("chat opened", "id", id, "provider", provider, "session", session, "cwd", op["cwd"], "exe", op["exe"], "model", model, "effort", effort, "error", e)
	return id, e
}

// AgentCatalog lists a provider's models on channel, then exits, without starting a
// session. The sidecar asks each CLI once.
func (a *App) AgentCatalog(provider, channel string) error {
	op, e := a.launch(provider, core.Home(), false, a.defaultAccount())
	if e != nil {
		return e
	}
	op["op"] = "catalog"
	_, e = a.agents.send(a, op, channel)
	return e
}

// launch is what starting provider in cwd takes: the CLI from settings, its arguments,
// and Codex's home.
func (a *App) launch(provider, cwd string, chat bool, account string) (core.Object, error) {
	if !slices.Contains(core.Providers, provider) {
		return nil, fmt.Errorf("unknown provider: %s", provider)
	}
	s := a.getSettings()
	cfg := core.Obj(s[provider])
	exe, e := agentExe(provider, core.Str(cfg["command"]))
	if e != nil {
		return nil, e
	}
	args := []string{}
	for _, k := range []string{"args", "chatArgs"} {
		if k == "args" || chat {
			for _, v := range core.Arr(cfg[k]) {
				args = append(args, core.Str(v))
			}
		}
	}
	env := map[string]string{}
	if _, home := core.Roots(s); provider == "codex" && strings.TrimSpace(core.Str(cfg["homeDir"])) != "" {
		env["CODEX_HOME"] = home
	}
	if provider == "claude" && cfg["atcLabel"] != false {
		env["CLAUDE_CODE_ENTRYPOINT"] = "atc"
	}
	if provider == "claude" {
		for k, v := range a.accountEnv(account) {
			env[k] = v
		}
		cost := core.Obj(s["cost"])
		if acc, ok := a.account(account); ok && acc.Kind == "apiKey" && cost["longCache"] != false {
			env["ENABLE_PROMPT_CACHING_1H"] = "1"
		}
		if m := core.Str(cost["subagentModel"]); m != "" && m != "inherit" {
			env["CLAUDE_CODE_SUBAGENT_MODEL"] = m
		}
	}
	if !core.IsDir(cwd) {
		cwd = core.Home()
	}
	return core.Object{"provider": provider, "cwd": cwd, "exe": exe, "args": args, "env": env}, nil
}

// send gives op a fresh id whose events go to channel, and writes it.
func (s *sidecar) send(a *App, op core.Object, channel string) (string, error) {
	if e := s.start(a); e != nil {
		return "", e
	}
	id := fmt.Sprintf("agent-%d", nextAgent.Add(1))
	s.mu.Lock()
	s.channels[id] = channel
	s.mu.Unlock()
	op["id"] = id
	if e := s.write(op); e != nil {
		s.mu.Lock()
		delete(s.channels, id)
		s.mu.Unlock()
		return "", e
	}
	return id, nil
}

// AgentSend passes one operation to a session: send, interrupt, answer, mode, model or
// effort.
func (a *App) AgentSend(id string, op core.Object) error {
	switch core.Str(op["op"]) {
	case "send", "interrupt", "stopTask", "btw", "answer", "mode", "model", "effort", "window", "rewind", "files", "agents", "agentChat", "wake", "sleep", "rename", "callResult", "shell", "redo", "ask":
	default:
		return fmt.Errorf("unknown agent operation: %v", op["op"])
	}
	a.agents.mu.Lock()
	_, live := a.agents.channels[id]
	a.agents.mu.Unlock()
	if !live {
		return fmt.Errorf("this session has ended; Resume it to keep going")
	}
	if _, ok := a.openCode.chats.Load(id); ok && op["op"] != "sleep" {
		a.openCode.use(a)
	}
	op["id"] = id
	e := a.agents.write(op)
	if e != nil {
		slog.Error("chat operation not sent", "id", id, "op", op["op"], "error", e)
	}
	return e
}

// AgentClose ends a session and returns once its CLI has exited, or after 5 seconds: a
// terminal resuming the session next must not find it still held (#227). The session
// stays on disk to resume.
func (a *App) AgentClose(id string) error {
	a.openCode.chats.Delete(id)
	s, done := &a.agents, make(chan struct{})
	s.mu.Lock()
	// A session whose CLI already exited has had its exit; none follows to wait for.
	_, live := s.channels[id]
	delete(s.channels, id)
	if live {
		if s.closing == nil {
			s.closing = map[string]chan struct{}{}
		}
		s.closing[id] = done
	}
	s.mu.Unlock()
	slog.Info("chat closing", "id", id, "live", live)
	e := s.write(core.Object{"op": "close", "id": id})
	if e == nil && live {
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			slog.Warn("chat not closed after 5 s", "id", id)
		}
	}
	s.mu.Lock()
	delete(s.closing, id)
	s.mu.Unlock()
	return e
}

// agentExe is the CLI a session runs. npm installs them as .cmd shims: the SDK cannot start
// Claude's, and cmd.exe would reparse Codex's arguments, so each gets what its shim runs.
func agentExe(provider, command string) (string, error) {
	path, e := exec.LookPath(command)
	if e != nil {
		return "", fmt.Errorf("`%s` not found. Set its path in Settings > Agents", command)
	}
	script := map[string]string{"claude": "@anthropic-ai/claude-code/cli.js", "codex": "@openai/codex/bin/codex.js", "opencode": "@opencode/cli/bin/opencode.exe"}[provider]
	if strings.EqualFold(filepath.Ext(path), ".cmd") {
		if js := filepath.Join(filepath.Dir(path), "node_modules", filepath.FromSlash(script)); func() bool { _, e := os.Stat(js); return e == nil }() {
			return js, nil
		}
	}
	return path, nil
}

func (s *sidecar) start(a *App) error {
	s.mu.Lock()
	running := s.cmd != nil
	s.mu.Unlock()
	if running {
		return nil
	}
	// Outside the lock: the first chat may download Bun, and other agent calls must not wait on it.
	runtime, e := a.agentRuntime()
	if e != nil {
		return e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cmd != nil {
		return nil
	}
	script := os.Getenv("ATC_SIDECAR")
	if script == "" {
		if script, e = extractSidecar(a.config); e != nil {
			return e
		}
	}
	cmd := exec.Command(runtime, script)
	cmd.Env = pty.ChildEnv()
	cmd.SysProcAttr = pty.Hidden()
	// The last run's log says why it stopped; the next chat or Resume starts a new one.
	logPath := filepath.Join(a.config, "sidecar.log")
	_ = os.Rename(logPath, filepath.Join(a.config, "sidecar.old.log"))
	logFile, e := os.Create(logPath)
	if e != nil {
		slog.Warn("no sidecar.log", "error", e)
		cmd.Stderr = io.Discard
	} else {
		// The child has its own handle once started; holding ours keeps the next rename from working.
		cmd.Stderr = logFile
		defer logFile.Close()
	}
	stdin, e := cmd.StdinPipe()
	if e != nil {
		return e
	}
	stdout, e := cmd.StdoutPipe()
	if e != nil {
		return e
	}
	if e = cmd.Start(); e != nil {
		return fmt.Errorf("starting the agent sidecar: %w", e)
	}
	slog.Info("sidecar started", "pid", cmd.Process.Pid, "runtime", runtime, "script", script)
	job := pty.Contain(cmd.Process)
	s.cmd, s.job, s.stdin = cmd, job, stdin
	if s.channels == nil {
		s.channels = map[string]string{}
	}
	go s.read(a, cmd, job, stdout)
	return nil
}

// read routes each `{id, ev}` line to its session's channel. When the sidecar dies, every
// session hears about it and the next session starts a new one.
func (s *sidecar) read(a *App, cmd *exec.Cmd, job *pty.Job, stdout io.Reader) {
	started := time.Now()
	r := bufio.NewReader(stdout)
	for {
		line, e := r.ReadBytes('\n')
		var m struct {
			ID string          `json:"id"`
			Ev json.RawMessage `json:"ev"`
		}
		var ev struct {
			T string `json:"t"`
		}
		if json.Unmarshal(line, &m) == nil {
			s.mu.Lock()
			channel := s.channels[m.ID]
			// A session's last event: nothing more goes to its channel. Only a line naming
			// "exit" is worth a second parse.
			if bytes.Contains(m.Ev, []byte(`"exit"`)) && json.Unmarshal(m.Ev, &ev) == nil && ev.T == "exit" {
				delete(s.channels, m.ID)
				if done, ok := s.closing[m.ID]; ok {
					close(done)
					delete(s.closing, m.ID)
				}
			}
			s.mu.Unlock()
			if channel != "" {
				a.emit(channel, m.Ev)
			}
		}
		if e != nil {
			if e != io.EOF {
				slog.Warn("sidecar output", "error", e)
			}
			break
		}
	}
	e := cmd.Wait()
	s.mu.Lock()
	// After stop, a newer sidecar may own the state; this one's end must not wipe it (#226).
	var gone map[string]string
	crashed := s.cmd == cmd
	if crashed {
		gone = s.channels
		s.cmd, s.job, s.stdin, s.channels = nil, nil, nil, map[string]string{}
		s.releaseClosing()
	}
	s.mu.Unlock()
	end := []any{"pid", cmd.Process.Pid, "after", time.Since(started).Round(time.Second), "exit", cmd.ProcessState, "error", e}
	if crashed {
		slog.Error("sidecar stopped by itself", append(end, "chats", len(gone), "log", logTail(filepath.Join(a.config, "sidecar.log")))...)
	} else {
		slog.Info("sidecar ended", end...)
	}
	// Codex app-servers the dead sidecar started are still in its job.
	if crashed {
		job.Kill()
	}
	for _, channel := range gone {
		a.emit(channel, core.Object{"t": "exit", "message": "The agent sidecar stopped. sidecar.log in the config folder says why."})
	}
}

// logTail is the last lines of a log, on one line.
func logTail(path string) string {
	b, e := os.ReadFile(path)
	if e != nil {
		return e.Error()
	}
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	lines = lines[max(0, len(lines)-10):]
	for i := range lines {
		lines[i] = clip(lines[i], 300)
	}
	return strings.Join(lines, " | ")
}

func (s *sidecar) write(v any) error {
	b, e := json.Marshal(v)
	if e != nil {
		return e
	}
	s.mu.Lock()
	stdin := s.stdin
	s.mu.Unlock()
	if stdin == nil {
		return fmt.Errorf("the agent sidecar is not running")
	}
	// Not under mu: a full stdin pipe would block read, which needs mu for every line.
	s.wmu.Lock()
	defer s.wmu.Unlock()
	_, e = stdin.Write(append(b, '\n'))
	return e
}

// stop ends every session: closing stdin lets the sidecar close them, then whatever is
// left of its process tree goes.
func (s *sidecar) stop() {
	s.mu.Lock()
	cmd, job, stdin := s.cmd, s.job, s.stdin
	// Cleared now, not when read sees the exit: an AgentOpen meanwhile starts a new sidecar
	// instead of writing to this one's closed pipe (#226).
	s.cmd, s.job, s.stdin, s.channels = nil, nil, nil, map[string]string{}
	s.releaseClosing()
	s.mu.Unlock()
	if cmd == nil {
		return
	}
	stdin.Close()
	done := make(chan struct{})
	go func() { cmd.Process.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		slog.Warn("sidecar still running after 2 s, so it is killed", "pid", cmd.Process.Pid)
	}
	// A CLI that outlived Node is still in its job. KillTree can't be used here: the
	// sidecar has usually exited, and Windows may have given its id to another program.
	job.Kill()
}

// releaseClosing lets every waiting AgentClose return. Call with mu held.
func (s *sidecar) releaseClosing() {
	for _, done := range s.closing {
		close(done)
	}
	s.closing = nil
}

// extractSidecar writes the embedded sidecar into the config folder, where Node can run
// it, unless the copy there is already current.
func extractSidecar(config string) (string, error) {
	b, e := fs.ReadFile(assets, "dist/sidecar/agent.mjs")
	if e != nil {
		return "", fmt.Errorf("this build has no agent sidecar; build it with bun run build")
	}
	path := filepath.Join(config, "sidecar", "agent.mjs")
	if old, e := os.ReadFile(path); e == nil && bytes.Equal(old, b) {
		return path, nil
	}
	if e = os.MkdirAll(filepath.Dir(path), 0700); e != nil {
		return "", e
	}
	return path, core.WriteFile(path, b)
}
