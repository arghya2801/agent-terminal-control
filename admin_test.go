package main

import (
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Without the Windows prompt, which needs a person: the rest is the same.
func TestRunElevated(t *testing.T) {
	dir := t.TempDir()
	for _, c := range []struct{ name, command, want string }{
		{"output and folder", `"it's ‘here’: $(Split-Path (Get-Location) | Split-Path -Leaf)"`, "Exit code 0\nit's ‘here’: " + filepath.Base(filepath.Dir(dir))},
		{"several lines and an error", "'one'\nGet-Item C:\\no-such-file\n'three é'", "Cannot find path"},
		{"exit code", "cmd /c 'echo out& echo err 1>&2& exit 3'", "Exit code 3\nout"},
		{"its own exit", "'before'; exit 4", "Exit code 4\nbefore"},
		{"does not parse", "if (", "Exit code 1\n"},
		{"nothing to say", "$null", "Exit code 0\n(no output)"},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			out, e := runElevated("open", c.command, dir, time.Minute)
			if e != nil || !strings.Contains(out, c.want) {
				t.Fatalf("got %q, %v; want %q", out, e, c.want)
			}
			if c.name == "several lines and an error" && (!strings.Contains(out, "one\n") || !strings.HasSuffix(out, "three é")) {
				t.Fatalf("lines lost: %q", out)
			}
		})
	}
	t.Run("long output keeps its end", func(t *testing.T) {
		t.Parallel()
		out, e := runElevated("open", "1..9000 | ForEach-Object { \"line $_\" }", dir, time.Minute)
		if e != nil || len(out) > adminOutputMax+100 || !strings.HasSuffix(out, "line 9000") || !strings.Contains(out, "left out") {
			t.Fatalf("%d bytes, %v", len(out), e)
		}
	})
	t.Run("too slow", func(t *testing.T) {
		t.Parallel()
		if _, e := runElevated("open", "Start-Sleep 5", `C:/`, time.Second); e == nil || !strings.Contains(e.Error(), "still running") {
			t.Fatalf("got %v", e)
		}
	})
	if _, e := runElevated("open", strings.Repeat("x", adminCommandMax+1), dir, time.Minute); e == nil {
		t.Fatal("took a command too long to pass on")
	}
}
