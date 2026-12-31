package main

import (
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/sys/windows"
)

const (
	logTime = "2006-01-02 15:04:05.000"
	logKeep = 48 * time.Hour
	logMax  = 5 << 20
	logLine = 4000
)

// logFile is atc.log in the config folder. It opens the file for each line, so Settings >
// Storage can delete it while ATC runs. Never log a prompt, a command or a secret's value.
type logFile struct {
	dir    string
	mu     sync.Mutex
	pruned bool
}

// Write adds one timestamped line. The first drops lines more than two days old; past 5 MB
// the file becomes atc.old.log.
func (l *logFile) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	path, now := filepath.Join(l.dir, "atc.log"), time.Now()
	if !l.pruned {
		l.pruned = true
		l.prune(path, now)
	}
	if st, e := os.Stat(path); e == nil && st.Size() > logMax {
		_ = os.Rename(path, filepath.Join(l.dir, "atc.old.log"))
	}
	f, e := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
	if e != nil {
		return 0, e
	}
	defer f.Close()
	line := clip(strings.ReplaceAll(strings.TrimSpace(string(p)), "\n", " "), logLine)
	if _, e = f.WriteString(now.Format(logTime) + " " + line + "\n"); e != nil {
		return 0, e
	}
	return len(p), nil
}

func (l *logFile) prune(path string, now time.Time) {
	old, e := os.ReadFile(path)
	if e != nil {
		return
	}
	keep := []byte{}
	for line := range strings.SplitAfterSeq(string(old), "\n") {
		if t, e := time.ParseInLocation(logTime, line[:min(len(line), len(logTime))], time.Local); e == nil && now.Sub(t) < logKeep {
			keep = append(keep, line...)
		}
	}
	if len(keep) < len(old) {
		_ = os.WriteFile(path, keep, 0600)
	}
}

// useLog sends slog and the log package to atc.log.
func (a *App) useLog() { slog.SetDefault(a.logger(slog.LevelInfo)) }

// logger writes to atc.log. Wails gets one from Warn up: its info lines name every file it
// serves, and its debug lines hold every call's arguments, secrets included.
func (a *App) logger(level slog.Level) *slog.Logger {
	return slog.New(slog.NewTextHandler(&a.log, &slog.HandlerOptions{
		Level: level,
		ReplaceAttr: func(groups []string, at slog.Attr) slog.Attr {
			if len(groups) == 0 && at.Key == slog.TimeKey {
				return slog.Attr{}
			}
			return at
		},
	}))
}

// watchCrashes keeps what a crash of this process prints, which a window app has nowhere to
// print, in crash.log, and reports how the last run ended.
func (a *App) watchCrashes() {
	_ = os.MkdirAll(a.config, 0700)
	a.reportLastRun()
	path := filepath.Join(a.config, "crash.log")
	f, e := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
	if e == nil {
		debug.SetTraceback("all")
		e = debug.SetCrashOutput(f, debug.CrashOptions{})
		a.crash = f
	}
	if e != nil {
		slog.Error("crashes are not recorded", "error", e)
	}
	exe, _ := os.Executable()
	slog.Info("ATC started", "version", appVersion, "pid", os.Getpid(), "exe", exe, "windows", windowsVersion(), "config", a.config)
	a.beat()
	go a.heartbeat()
}

func windowsVersion() string {
	v := windows.RtlGetVersion()
	return fmt.Sprintf("%d.%d.%d", v.MajorVersion, v.MinorVersion, v.BuildNumber)
}

// reportLastRun logs the crash output an earlier run left and each run that never quit.
func (a *App) reportLastRun() {
	path := filepath.Join(a.config, "crash.log")
	if b, e := os.ReadFile(path); e == nil && len(b) > 0 {
		// Fails while another copy of ATC has it open; that one is not the crash then.
		if os.Rename(path, filepath.Join(a.config, "crash.old.log")) == nil {
			lines := strings.Split(string(b), "\n")
			slog.Error("the last crash, in full in crash.old.log", "output", strings.Join(lines[:min(len(lines), 25)], " | "))
		}
	}
	marks, _ := filepath.Glob(filepath.Join(a.config, "running-*.txt"))
	for _, mark := range marks {
		name := strings.TrimSuffix(strings.TrimPrefix(filepath.Base(mark), "running-"), ".txt")
		pid, e := strconv.ParseUint(name, 10, 32)
		if e != nil || int(pid) != os.Getpid() && alive(uint32(pid)) {
			continue
		}
		state, _ := os.ReadFile(mark)
		attrs := []any{"pid", pid, "state", string(state)}
		if st, e := os.Stat(mark); e == nil {
			attrs = append(attrs, "lastAlive", st.ModTime().Format(logTime))
		}
		slog.Error("an earlier ATC ended without quitting: a crash, a kill, or Windows shutting down", attrs...)
		_ = os.Remove(mark)
	}
}

func alive(pid uint32) bool {
	h, e := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, pid)
	if e != nil {
		return false
	}
	defer windows.CloseHandle(h)
	state, e := windows.WaitForSingleObject(h, 0)
	return e == nil && state == uint32(windows.WAIT_TIMEOUT)
}

func (a *App) runMark() string {
	return filepath.Join(a.config, fmt.Sprintf("running-%d.txt", os.Getpid()))
}

// beat records that this run is alive, and how it is doing.
func (a *App) beat() []any {
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	a.mu.Lock()
	terminals := len(a.ptys)
	a.mu.Unlock()
	a.agents.mu.Lock()
	chats := len(a.agents.channels)
	a.agents.mu.Unlock()
	attrs := []any{"goroutines", runtime.NumGoroutine(), "heapMB", mem.HeapAlloc >> 20, "goMB", mem.Sys >> 20, "terminals", terminals, "chats", chats}
	if m, ok := memoryNow(); ok {
		attrs = append(attrs, "freeRamMB", m.availPhys>>20, "freeCommitMB", m.availPage>>20)
	}
	text := strings.TrimSpace(fmt.Sprintln(attrs...))
	if e := os.WriteFile(a.runMark(), []byte(text), 0600); e != nil {
		slog.Warn("run mark not written", "error", e)
	}
	return attrs
}

func (a *App) heartbeat() {
	for n := 1; ; n++ {
		time.Sleep(time.Minute)
		if a.quitting.Load() {
			return
		}
		attrs := a.beat()
		if n%5 == 0 {
			slog.Info("health", attrs...)
		}
	}
}

// quit ends the run's record: whatever happens after it is not a crash.
func (a *App) quit() {
	a.quitting.Store(true)
	_ = os.Remove(a.runMark())
	slog.Info("ATC quit")
}

// onPanic records a panic Wails caught in a method the page called or an event handler, then
// exits, as Wails does by itself.
func (a *App) onPanic(p *application.PanicDetails) {
	if a.crash != nil {
		fmt.Fprintf(a.crash, "%s panic: %v\n\n%s\n", p.Time.Format(logTime), p.Error, p.FullStackTrace)
	}
	slog.Error("panic, so ATC exits", "error", p.Error)
	os.Exit(1)
}

// timed logs what took longer than limit: `defer timed("search", time.Second)()`.
func timed(what string, limit time.Duration, attrs ...any) func() {
	start := time.Now()
	return func() {
		if took := time.Since(start); took > limit {
			slog.Warn("slow: "+what, append(attrs, "took", took.Round(time.Millisecond))...)
		}
	}
}
