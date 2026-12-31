package main

import (
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"atc/internal/core"
)

func readLog(t *testing.T, a *App, name string) string {
	t.Helper()
	b, e := os.ReadFile(filepath.Join(a.config, name))
	if e != nil {
		t.Fatal(e)
	}
	return string(b)
}

func logTo(t *testing.T, a *App) {
	t.Helper()
	was := slog.Default()
	a.useLog()
	t.Cleanup(func() { slog.SetDefault(was) })
}

func TestALargeLogMovesAside(t *testing.T) {
	a := NewApp(t.TempDir())
	line := time.Now().Format(logTime) + " " + strings.Repeat("x", 1000) + "\n"
	os.WriteFile(filepath.Join(a.config, "atc.log"), []byte(strings.Repeat(line, logMax/1000)), 0o600)
	if e := a.AppendLog("next"); e != nil {
		t.Fatal(e)
	}
	if got := readLog(t, a, "atc.log"); strings.Count(got, "\n") != 1 || !strings.Contains(got, "next") {
		t.Fatal(len(got))
	}
	if len(readLog(t, a, "atc.old.log")) <= logMax {
		t.Fatal("the old lines are gone")
	}
}

func TestARunThatNeverQuitIsReportedOnce(t *testing.T) {
	a := NewApp(t.TempDir())
	logTo(t, a)
	done := exec.Command("cmd", "/c", "exit")
	if e := done.Run(); e != nil {
		t.Fatal(e)
	}
	a.reportLastRun()
	mark := filepath.Join(a.config, "running-4294967292.txt")
	os.WriteFile(mark, []byte("chats 3"), 0o600)
	live := exec.Command("cmd", "/c", "pause")
	in, _ := live.StdinPipe()
	if e := live.Start(); e != nil {
		t.Fatal(e)
	}
	defer func() { in.Close(); live.Wait() }()
	other := filepath.Join(a.config, "running-"+strconv.Itoa(live.Process.Pid)+".txt")
	os.WriteFile(other, nil, 0o600)
	a.reportLastRun()
	a.reportLastRun()
	if got := readLog(t, a, "atc.log"); strings.Count(got, "ended without quitting") != 1 || !strings.Contains(got, "chats 3") {
		t.Fatal(got)
	}
	if _, e := os.Stat(other); e != nil {
		t.Fatal("the mark of a running ATC is gone")
	}
}

func TestQuittingLeavesNoMark(t *testing.T) {
	a := NewApp(t.TempDir())
	logTo(t, a)
	a.beat()
	if _, e := os.Stat(a.runMark()); e != nil {
		t.Fatal(e)
	}
	a.quit()
	if _, e := os.Stat(a.runMark()); !os.IsNotExist(e) {
		t.Fatal(e)
	}
}

// The child crashes as ATC would, on another goroutine, where nothing can recover it.
func TestACrashIsKeptAndReported(t *testing.T) {
	if dir := os.Getenv("ATC_TEST_CRASH"); dir != "" {
		a := NewApp(dir)
		a.useLog()
		a.watchCrashes()
		go func() { panic("test crash") }()
		time.Sleep(10 * time.Second)
		return
	}
	a := NewApp(t.TempDir())
	cmd := exec.Command(os.Args[0], "-test.run=^TestACrashIsKeptAndReported$")
	cmd.Env = append(os.Environ(), "ATC_TEST_CRASH="+a.config)
	if e := cmd.Run(); e == nil {
		t.Fatal("the child did not crash")
	}
	logTo(t, a)
	a.reportLastRun()
	if got := readLog(t, a, "crash.old.log"); !strings.Contains(got, "test crash") || !strings.Contains(got, "log_test.go") {
		t.Fatal(got)
	}
	got := readLog(t, a, "atc.log")
	if !strings.Contains(got, "the last crash") || !strings.Contains(got, "ended without quitting") {
		t.Fatal(got)
	}
}

func TestASidecarThatStopsLogsWhy(t *testing.T) {
	script := filepath.Join(t.TempDir(), "sidecar.cjs")
	os.WriteFile(script, []byte(`process.stdin.once('data', () => { console.error('out of luck'); process.exit(3); });`), 0o600)
	t.Setenv("ATC_SIDECAR", script)
	a := NewApp(t.TempDir())
	logTo(t, a)
	defer a.agents.stop()
	if _, e := a.agents.send(a, core.Object{"op": "open"}, "channel"); e != nil {
		t.Fatal(e)
	}
	got := ""
	for end := time.Now().Add(15 * time.Second); time.Now().Before(end) && !strings.Contains(got, "stopped by itself"); time.Sleep(50 * time.Millisecond) {
		got = readLog(t, a, "atc.log")
	}
	for _, want := range []string{"stopped by itself", "exit status 3", "chats=1", "out of luck"} {
		if !strings.Contains(got, want) {
			t.Fatalf("no %q in %s", want, got)
		}
	}
}
