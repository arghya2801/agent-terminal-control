package core

import (
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// worktree reads the git worktree dir is in from its `.git` file: the worktree's folder, the
// repo it belongs to and its branch. All empty for a repo's own folder, a submodule (whose
// file points at .git/modules) or no repo.
func worktree(dir string) (root, repo, branch string) {
	for d := dir; ; d = filepath.Dir(d) {
		if st, e := os.Stat(filepath.Join(d, ".git")); e == nil {
			if st.IsDir() {
				return
			}
			b, _ := os.ReadFile(filepath.Join(d, ".git"))
			git, ok := strings.CutPrefix(strings.TrimSpace(string(b)), "gitdir:")
			if git = strings.TrimSpace(git); !ok || git == "" {
				return
			}
			if !filepath.IsAbs(git) {
				git = filepath.Join(d, git)
			}
			git = filepath.Clean(git)
			trees := filepath.Dir(git)
			if filepath.Base(trees) != "worktrees" || filepath.Base(filepath.Dir(trees)) != ".git" {
				return
			}
			head, _ := os.ReadFile(filepath.Join(git, "HEAD"))
			branch, _ = strings.CutPrefix(strings.TrimSpace(string(head)), "ref: refs/heads/")
			return d, filepath.Dir(filepath.Dir(trees)), branch
		}
		if filepath.Dir(d) == d {
			return
		}
	}
}

// WorktreeRepo is the repo that dir is a worktree of, or empty.
func WorktreeRepo(dir string) string {
	_, repo, _ := worktree(dir)
	return repo
}

// links remembers each worktree folder's repo in worktrees.json, so its sessions stay with
// the repo after the worktree is deleted.
var links struct {
	sync.Mutex
	file string
	repo map[string]string
}

// project is the folder dir's sessions are listed under: the repo when dir is in a worktree
// that is not pinned as a project of its own. `branch` is the worktree's, if it still exists.
func project(dir string, settings Object) (path, branch string) {
	dir = Resolve(dir)
	links.Lock()
	defer links.Unlock()
	if f := filepath.Join(ConfigDir(), "worktrees.json"); links.file != f {
		links.file, links.repo = f, map[string]string{}
		if b, e := os.ReadFile(f); e == nil {
			if e := json.Unmarshal(b, &links.repo); e != nil {
				slog.Warn("worktrees.json not read", "error", e)
			}
		}
		if links.repo == nil {
			links.repo = map[string]string{}
		}
	}
	root, repo, branch := worktree(dir)
	key := PathKey(dir)
	if repo != "" {
		repo = Resolve(repo)
		if links.repo[key] != repo {
			links.repo[key] = repo
			if e := Save(links.file, links.repo); e != nil {
				slog.Warn("worktrees.json not saved", "error", e)
			}
		}
	} else if !IsDir(dir) {
		repo, root = links.repo[key], dir
	}
	if repo == "" {
		return dir, ""
	}
	for _, v := range Arr(Obj(settings["projects"])["pinned"]) {
		if p := Str(Obj(v)["path"]); p != "" {
			if k := PathKey(Resolve(p)); k == key || k == PathKey(root) {
				return dir, branch
			}
		}
	}
	return repo, branch
}
