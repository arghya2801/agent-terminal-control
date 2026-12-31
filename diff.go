package main

import (
	"bytes"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/windows"
)

const (
	maxDiff      = 4 << 20
	maxUntracked = 256 << 10
	// Git's own id for a tree with nothing in it: what a repo without commits is compared to.
	emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
)

// Diff is a working tree's uncommitted changes, new files included, as one git patch (#414).
type Diff struct {
	Text string `json:"text"`
	// Files past the size limit were left out.
	Truncated bool `json:"truncated"`
}

// GitDiff is null when dir is not in a git working tree. It runs nothing the repo names: no
// external diff, no text converter and no fsmonitor.
func (a *App) GitDiff(dir string) (*Diff, error) {
	defer timed("git diff", 3*time.Second, "dir", dir)()
	run := func(dir string, limit int64, args ...string) ([]byte, bool, error) {
		cmd := exec.Command("git", append([]string{"-c", "core.fsmonitor=false", "-c", "core.quotePath=false", "-C", dir}, args...)...)
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
		var stderr strings.Builder
		cmd.Stderr = &stderr
		pipe, e := cmd.StdoutPipe()
		if e != nil {
			return nil, false, e
		}
		if e = cmd.Start(); e != nil {
			return nil, false, e
		}
		out, _ := io.ReadAll(io.LimitReader(pipe, limit+1))
		if int64(len(out)) > limit {
			cmd.Process.Kill()
			// git may be a wrapper; closing the pipe ends the real one.
			pipe.Close()
			cmd.Wait()
			return out[:limit], true, nil
		}
		if e = cmd.Wait(); e != nil {
			e = fmt.Errorf("git %s: %w: %s", args[0], e, strings.TrimSpace(stderr.String()))
		}
		return out, false, e
	}
	root, _, e := run(dir, 1<<16, "rev-parse", "--show-toplevel")
	if e != nil {
		if strings.Contains(e.Error(), "not a git repository") || strings.Contains(e.Error(), "must be run in a work tree") {
			return nil, nil
		}
		return nil, e
	}
	top := filepath.FromSlash(strings.TrimSpace(string(root)))
	base := "HEAD"
	if _, _, e := run(top, 1<<16, "rev-parse", "--verify", "-q", "HEAD"); e != nil {
		base = emptyTree
	}
	out, cut, e := run(top, maxDiff, "diff", base, "--no-color", "--no-ext-diff", "--no-textconv", "-M", "--src-prefix=a/", "--dst-prefix=b/")
	if e != nil {
		return nil, e
	}
	d := &Diff{Truncated: cut}
	defer func() {
		if d.Truncated {
			slog.Warn("changes cut at the size limit", "dir", top, "bytes", len(d.Text))
		}
	}()
	if cut {
		// Only whole files.
		out = out[:max(0, bytes.LastIndex(out, []byte("\ndiff --git "))+1)]
	}
	names, more, e := run(top, 1<<20, "ls-files", "--others", "--exclude-standard", "-z")
	if e != nil {
		return nil, e
	}
	d.Truncated = d.Truncated || more
	text := bytes.NewBuffer(out)
	for _, name := range strings.Split(string(names), "\x00") {
		if name == "" || strings.HasSuffix(name, "/") {
			continue
		}
		if text.Len() > maxDiff {
			d.Truncated = true
			break
		}
		addedFile(text, top, name)
	}
	d.Text = strings.ToValidUTF8(text.String(), "\uFFFD")
	return d, nil
}

// addedFile writes a file git does not track yet as the patch that adds it.
func addedFile(w *bytes.Buffer, top, name string) {
	path := filepath.Join(top, filepath.FromSlash(name))
	st, e := os.Lstat(path)
	if e != nil {
		return
	}
	fmt.Fprintf(w, "diff --git a/%s b/%s\nnew file mode 100644\n", name, name)
	var body []byte
	if st.Mode().IsRegular() && st.Size() <= maxUntracked {
		body, e = os.ReadFile(path)
	}
	if e != nil || !st.Mode().IsRegular() || st.Size() > maxUntracked || bytes.IndexByte(body, 0) >= 0 {
		fmt.Fprintf(w, "Binary files /dev/null and b/%s differ\n", name)
		return
	}
	if len(body) == 0 {
		return
	}
	ended := bytes.HasSuffix(body, []byte("\n"))
	lines := strings.Split(strings.TrimSuffix(string(body), "\n"), "\n")
	fmt.Fprintf(w, "--- /dev/null\n+++ b/%s\n@@ -0,0 +1,%d @@\n", name, len(lines))
	for _, l := range lines {
		w.WriteString("+" + l + "\n")
	}
	if !ended {
		w.WriteString("\\ No newline at end of file\n")
	}
}
