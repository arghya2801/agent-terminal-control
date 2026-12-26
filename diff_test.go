package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestGitDiffIncludesNewFilesAndRunsNothingTheRepoNames(t *testing.T) {
	dir := t.TempDir()
	a := &App{}
	if d, e := a.GitDiff(dir); d != nil || e != nil {
		t.Fatal("a plain folder has a diff", d, e)
	}
	git := func(args ...string) {
		if out, e := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=t", "-c", "user.email=t@t"}, args...)...).CombinedOutput(); e != nil {
			t.Fatal(string(out))
		}
	}
	write := func(name, text string) {
		os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0700)
		os.WriteFile(filepath.Join(dir, name), []byte(text), 0600)
	}
	git("init", "-q")
	write("a.txt", "one\n")
	d, e := a.GitDiff(dir)
	if e != nil || !strings.Contains(d.Text, "+++ b/a.txt\n@@ -0,0 +1,1 @@\n+one\n") {
		t.Fatal("no commits yet:", d, e)
	}
	git("add", ".")
	if d, e = a.GitDiff(dir); e != nil || !strings.Contains(d.Text, "+one") {
		t.Fatal("staged, no commits yet:", d, e)
	}
	git("commit", "-qm", "first")
	marker := filepath.Join(dir, "ran")
	git("config", "diff.external", "sh -c 'touch ran'")
	git("config", "diff.noprefix", "true")
	write("a.txt", "two\n")
	write("sub/né w.txt", "x\ny")
	write("pic.bin", "\x00\x01")
	// From a folder inside the repo it is still the whole repo.
	d, e = a.GitDiff(filepath.Join(dir, "sub"))
	if e != nil || d.Truncated {
		t.Fatal(d, e)
	}
	for _, want := range []string{"--- a/a.txt\n+++ b/a.txt", "-one\n+two\n", "+++ b/sub/né w.txt\n@@ -0,0 +1,2 @@\n+x\n+y\n\\ No newline", "Binary files /dev/null and b/pic.bin differ"} {
		if !strings.Contains(d.Text, want) {
			t.Fatalf("missing %q in\n%s", want, d.Text)
		}
	}
	if _, e := os.Stat(marker); e == nil {
		t.Fatal("ran the repo's external diff")
	}
	write("big.txt", strings.Repeat("0123456789\n", maxDiff/10))
	git("add", "big.txt")
	d, e = a.GitDiff(dir)
	if e != nil || !d.Truncated || !strings.Contains(d.Text, "+two") || strings.Contains(d.Text, "b/big.txt") {
		t.Fatal("cut in the middle of a file", e, len(d.Text))
	}
}
