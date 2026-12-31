package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"atc/internal/core"
)

func storageApp(t *testing.T) (*App, func(string, int) string) {
	home := longPath(t.TempDir())
	t.Setenv("TEMP", filepath.Join(home, "temp"))
	t.Setenv("TMP", filepath.Join(home, "temp"))
	s := core.Defaults()
	core.Obj(s["projects"])["claudeProjectsDir"] = filepath.Join(home, "claude", "projects")
	core.Obj(s["codex"])["homeDir"] = filepath.Join(home, "codex")
	a := &App{config: filepath.Join(home, "atc"), settings: s}
	return a, func(rel string, size int) string {
		p := filepath.Join(home, rel)
		if e := os.MkdirAll(filepath.Dir(p), 0o700); e != nil {
			t.Fatal(e)
		}
		if e := os.WriteFile(p, make([]byte, size), 0o600); e != nil {
			t.Fatal(e)
		}
		return p
	}
}

func junction(t *testing.T, link, target string) {
	if out, e := exec.Command("cmd", "/c", "mklink", "/J", link, target).CombinedOutput(); e != nil {
		t.Fatal(e, string(out))
	}
}

func TestStorageListsSizesAndSuggestsOnlyWhatIsSafe(t *testing.T) {
	a, put := storageApp(t)
	put(`atc\cache\x.json`, 10)
	put(`atc\settings.json`, 500)
	put(`atc\scratch\mine.md`, 40)
	put(`claude\projects\p\1.jsonl`, 100)
	put(`claude\settings.json`, 5)
	put(`codex\.tmp\git-1\x`, 7)
	put(`codex\.tmp\marketplaces\x`, 7)
	put(`codex\sessions\2026\01\a.jsonl`, 9)
	put(`codex\packages\standalone\releases\1.0\codex.exe`, 20)
	put(`codex\packages\standalone\releases\2.0\codex.exe`, 30)
	junction(t, filepath.Join(a.storageRoots()[4].path, `packages\standalone\current`), filepath.Join(a.storageRoots()[4].path, `packages\standalone\releases\2.0`))
	put(`temp\atc-update-1\atc.msi`, 60)
	put(`temp\someone-else\x`, 60)
	put(`temp\claude\0123456789abcdef\new\x`, 3)
	old := put(`temp\claude\0123456789abcdef\old\x`, 4)
	week := time.Now().Add(-8 * 24 * time.Hour)
	if e := os.Chtimes(old, week, week); e != nil {
		t.Fatal(e)
	}

	list, e := a.StorageFolder(a.config)
	if e != nil || len(list) != 3 || list[0].Name != "settings.json" || list[0].Kind != "" || list[1].Size != 40 || !list[1].Dir || list[1].Files != 1 || list[2].Kind != "safe" {
		t.Fatalf("%+v %v", list, e)
	}
	got := []string{}
	for _, s := range a.StorageSuggested() {
		rel, _ := filepath.Rel(filepath.Dir(a.config), s.Path)
		got = append(got, rel)
	}
	slices.Sort(got)
	want := []string{`atc\cache`, `codex\.tmp\git-1`, `codex\packages\standalone\releases\1.0`, `temp\atc-update-1`, `temp\claude\0123456789abcdef\old`}
	if !slices.Equal(got, want) {
		t.Fatalf("suggested %q", got)
	}
	if list, _ := a.StorageFolder(filepath.Join(longPath(os.TempDir()), "claude")); len(list) != 2 || list[0].Name != "old" {
		t.Fatalf("%+v", list)
	}
	if list, _ := a.StorageFolder(longPath(os.TempDir())); len(list) != 1 || list[0].Name != "atc-update-1" {
		t.Fatalf("%+v", list)
	}
}

func TestStorageKeepsSizesFromOneScan(t *testing.T) {
	t.Setenv("TMP", t.TempDir())
	t.Setenv("CLAUDE_CONFIG_DIR", t.TempDir())
	t.Setenv("CODEX_HOME", t.TempDir())
	a := NewApp(t.TempDir())
	put := func(rel string, size int) {
		p := filepath.Join(a.config, rel)
		os.MkdirAll(filepath.Dir(p), 0700)
		os.WriteFile(p, make([]byte, size), 0600)
	}
	size := func(dir, name string) int64 {
		list, e := a.StorageFolder(filepath.Join(a.config, dir))
		if e != nil {
			t.Fatal(e)
		}
		for _, x := range list {
			if x.Name == name {
				return x.Size
			}
		}
		return -1
	}
	put(`cache\a\one`, 10)
	put(`cache\a\b\two`, 20)
	put(`cache\three`, 5)
	if n := size("", "cache"); n != 35 {
		t.Fatal("cache is", n)
	}
	if n := size("cache", "a"); n != 30 {
		t.Fatal(`cache\a is`, n)
	}
	put(`cache\new\four`, 7)
	if n := size("cache", "new"); n != 7 {
		t.Error("a folder made after the scan is", n)
	}
	if f := a.StorageDelete([]string{filepath.Join(a.config, `cache\a\b`)}, true); len(f) > 0 {
		t.Fatal(f)
	}
	if n, m := size("", "cache"), size("cache", "a"); n != 15 || m != 10 {
		t.Error("after a delete:", n, m)
	}
	a.StorageScan(true)
	if n := size("", "cache"); n != 22 {
		t.Error("after a new scan:", n)
	}
}

func TestStorageDeletesNothingItShouldNot(t *testing.T) {
	a, put := storageApp(t)
	outside := put(`outside\x`, 1)
	put(`claude\projects\p\1.jsonl`, 1)
	link := filepath.Join(a.config, "scratch", "link")
	put(`atc\scratch\folder\x`, 1)
	junction(t, link, filepath.Dir(outside))
	junction(t, filepath.Join(a.config, "scratch", "folder", "link"), filepath.Dir(outside))
	home := filepath.Dir(a.config)
	keep := []string{
		put(`atc\settings.json`, 1), put(`atc\accounts.dat`, 1), filepath.Join(a.config, "scratch"), a.config,
		put(`claude\projects\p\memory\MEMORY.md`, 1), filepath.Join(home, `claude\projects\p`), filepath.Join(home, `claude\projects\p\memory.`),
		filepath.Join(home, `claude\projects`), put(`claude\.credentials.json`, 1), put(`codex\auth.json`, 1), put(`codex\sessions\x`, 1) + `:stream`,
		put(`temp\someone-else\x`, 1), os.TempDir(), outside, filepath.Join(a.config, `cache\..\settings.json`), filepath.Join(link, "x"),
	}
	if failed := a.StorageDelete(keep, true); len(failed) != len(keep) {
		t.Fatalf("%+v", failed)
	}

	used := put(`atc\cache\used\x`, 1)
	f, e := os.Open(used)
	if e != nil {
		t.Fatal(e)
	}
	left := put(`atc\cache\used\y`, 1)
	if e := os.Chmod(left, 0o400); e != nil {
		t.Fatal(e)
	}
	if failed := a.StorageDelete([]string{filepath.Dir(used)}, true); len(failed) != 1 || failed[0].Error != "in use by a running program" {
		t.Fatalf("%+v", failed)
	}
	f.Close()
	if _, e := os.Stat(left); e != nil {
		t.Fatal("deleted part of a folder in use")
	}

	put(`claude\projects\q\2.jsonl`, 1)
	if e := os.Mkdir(filepath.Join(home, `claude\projects\q\memory`), 0o700); e != nil {
		t.Fatal(e)
	}
	gone := []string{link, filepath.Join(home, `claude\projects\q`), filepath.Join(a.config, `scratch\folder`), filepath.Join(home, `claude\projects\p\1.jsonl`), filepath.Dir(used), filepath.Join(a.config, `cache\missing`)}
	if failed := a.StorageDelete(gone, true); len(failed) != 0 {
		t.Fatalf("%+v", failed)
	}
	for _, p := range gone {
		if _, e := os.Lstat(p); e == nil {
			t.Fatal("still there: " + p)
		}
	}
	if _, e := os.Stat(outside); e != nil {
		t.Fatal("followed a link outside")
	}
}
