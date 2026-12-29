package core

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWorktreeSessionsAreListedUnderTheirRepo(t *testing.T) {
	root := Resolve(t.TempDir())
	t.Setenv("ATC_CONFIG_DIR", filepath.Join(root, "config"))
	repo, tree, sub := filepath.Join(root, "app"), filepath.Join(root, "app-fix"), filepath.Join(root, "app", "lib")
	git := filepath.Join(repo, ".git", "worktrees", "app-fix")
	for _, d := range []string{git, filepath.Join(tree, "src"), sub, filepath.Join(repo, ".git", "modules", "lib")} {
		os.MkdirAll(d, 0700)
	}
	write(t, filepath.Join(git, "HEAD"), "ref: refs/heads/fix/one\n")
	write(t, filepath.Join(tree, ".git"), "gitdir: "+filepath.ToSlash(git)+"\n")
	write(t, filepath.Join(sub, ".git"), "gitdir: ../.git/modules/lib\n")
	all := []string{repo, tree, filepath.Join(tree, "src"), sub}
	scan := func(s Object) map[string][]Object {
		in := []Object{}
		for i, d := range all {
			in = append(in, sess(string(rune('a'+i)), d, int64(9-i)))
		}
		out := map[string][]Object{}
		for _, p := range projectsOf(BuildProjects(in, s)) {
			out[Str(p["path"])] = sessionsOf(p)
		}
		return out
	}

	got := scan(Defaults())
	if len(got) != 2 || len(got[repo]) != 3 || len(got[sub]) != 1 {
		t.Fatal(got)
	}
	if s := got[repo][1]; s["worktree"] != "fix/one" || s["cwd"] != tree {
		t.Fatal(s)
	}

	pinned := Defaults()
	Obj(pinned["projects"])["pinned"] = []any{Object{"path": tree}}
	if got := scan(pinned); len(got[repo]) != 1 || len(got[tree]) != 1 {
		t.Fatal("a pinned worktree did not stay a project", got)
	}

	// The worktree is gone, and ATC has restarted.
	os.RemoveAll(tree)
	links.file = ""
	if got := scan(Defaults()); len(got[repo]) != 3 {
		t.Fatal("sessions of a deleted worktree left the repo", got)
	}
}
