package main

import (
	"cmp"
	"errors"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"atc/internal/core"

	"golang.org/x/sys/windows"
)

// StorageEntry is a file or folder in Settings > Storage (#436).
type StorageEntry struct {
	Name     string `json:"name"`
	Path     string `json:"path"`
	Dir      bool   `json:"dir"`
	Size     int64  `json:"size"`
	Files    int    `json:"files"`
	Modified int64  `json:"modified"`
	// safe: made again when needed. temp: an agent's temporary files. chats and yours:
	// gone for good. Empty: the app needs it, so it cannot be deleted.
	Kind string `json:"kind"`
	Note string `json:"note"`
}

// StorageFailure is what StorageDelete could not delete.
type StorageFailure struct {
	Path  string `json:"path"`
	Error string `json:"error"`
}

type storageRoot struct{ id, name, path string }

const tempUnused = 7 * 24 * time.Hour

// storageSlots keeps the disk usable while several folders are measured.
var storageSlots = make(chan struct{}, min(8, runtime.NumCPU()))

// longPath turns C:\Users\SOMEON~1, as %TEMP% often has it, into the full path.
func longPath(path string) string {
	from, e := windows.UTF16PtrFromString(path)
	buf := make([]uint16, windows.MAX_LONG_PATH)
	if e != nil {
		return path
	}
	if n, e := windows.GetLongPathName(from, &buf[0], uint32(len(buf))); e != nil || int(n) >= len(buf) {
		return path
	}
	return windows.UTF16ToString(buf)
}

func (a *App) storageRoots() []storageRoot {
	projects, codex := core.Roots(a.getSettings())
	temp := longPath(os.TempDir())
	roots := []storageRoot{
		{"atc", "ATC", a.config},
		{"temp", "Claude's temporary files", filepath.Join(temp, "claude")},
		{"updates", "ATC's old installers", temp},
	}
	// The setting can name any folder; its parent is Claude's only when it is called projects.
	if claude := filepath.Dir(projects); strings.EqualFold(filepath.Base(projects), "projects") && filepath.Dir(claude) != claude {
		roots = append(roots, storageRoot{"claude", "Claude Code", claude})
	}
	return append(roots, storageRoot{"codex", "Codex", codex}, storageRoot{"opencode", "OpenCode", core.OpenCodeData()})
}

// storageKind says what deleting rel, a path inside a root, would lose. What it does not
// know is needed, so a file a new CLI version adds is never offered.
func storageKind(root storageRoot, rel string) (kind, note string) {
	parts := strings.Split(strings.ToLower(rel), `\`)
	top, deep := parts[0], len(parts) > 1
	match := func(patterns ...string) bool {
		return slices.ContainsFunc(patterns, func(p string) bool { ok, _ := filepath.Match(p, top); return ok })
	}
	switch root.id {
	case "atc":
		switch {
		case match("cache", "prices-*.json", "sidecar.old.log", "atc.log", "atc.old.log", "crash.old.log"):
			return "safe", ""
		case match("scratch", "chats") && deep:
			return "yours", "Files made in the scratch folder"
		case top == "limits-history.jsonl":
			return "yours", "The history of your plan limits"
		}
	case "temp":
		return "temp", ""
	case "updates":
		if match("atc-update-*") {
			return "safe", ""
		}
	case "claude":
		switch {
		case match("cache", "debug", "logs", "statsig", "telemetry"):
			return "safe", ""
		case top == "shell-snapshots":
			return "temp", ""
		case top == "file-history":
			return "yours", "Rewinding files in old chats needs it"
		case top == "paste-cache":
			return "yours", "Text pasted into old prompts"
		case top == "backups" && deep:
			return "yours", "Backups"
		case top == "projects" && deep:
			if len(parts) > 2 && parts[2] == "memory" {
				return "", "Claude's memory of the project"
			}
			if len(parts) == 2 {
				if memory, _ := os.ReadDir(filepath.Join(root.path, rel, "memory")); len(memory) > 0 {
					return "", "Holds the project's memory; open it to pick chats"
				}
			}
			return "chats", ""
		}
	case "opencode":
		switch {
		case top == "log" && deep:
			return "temp", ""
		case top == "tool-output" && deep:
			return "yours", "Long command output in old chats"
		}
	case "codex":
		switch {
		case match("cache", "log", "logs", "sandbox.*.log"):
			return "safe", ""
		case top == ".tmp" && deep:
			// Its other folders are the marketplaces config.toml points to.
			if strings.HasPrefix(parts[1], "git-") || strings.HasPrefix(parts[1], "plugins-backup-") {
				return "safe", ""
			}
		case match("sessions", "archived_sessions") && deep:
			return "chats", ""
		case top == "packages" && len(parts) == 4 && parts[2] == "releases":
			raw := strings.Split(rel, `\`)
			current, e := os.Readlink(filepath.Join(root.path, raw[0], raw[1], "current"))
			if e != nil || strings.EqualFold(filepath.Base(current), raw[3]) {
				return "", "The version in use"
			}
			return "safe", "An older version of Codex"
		}
	}
	return "", ""
}

// storageFind gives the root that holds path and the path inside it. Every folder on the
// way must be a real one, so a link cannot lead outside.
func (a *App) storageFind(path string) (storageRoot, string, error) {
	path = filepath.Clean(path)
	bad := errors.New("not a folder ATC can clean up")
	for _, root := range a.storageRoots() {
		rel, e := filepath.Rel(root.path, path)
		if e != nil || !filepath.IsLocal(rel) {
			continue
		}
		if rel == "." {
			return root, "", nil
		}
		if kind, _ := storageKind(root, rel); root.id == "updates" && kind == "" {
			continue
		}
		at := root.path
		parts := strings.Split(rel, `\`)
		for i, part := range parts {
			// Windows drops these, so "memory." would name the memory folder.
			if strings.TrimRight(part, ". ") != part || strings.Contains(part, ":") {
				return root, "", bad
			}
			at = filepath.Join(at, part)
			if s, e := os.Lstat(at); e != nil {
				return root, "", e
			} else if i < len(parts)-1 && !s.IsDir() {
				return root, "", bad
			}
		}
		return root, rel, nil
	}
	return storageRoot{}, "", bad
}

// storageEntry measures a path. Links count as themselves, not as what they point to.
func storageEntry(root storageRoot, rel string) StorageEntry {
	path := filepath.Join(root.path, rel)
	out := StorageEntry{Name: filepath.Base(path), Path: path}
	var own int64
	_ = filepath.WalkDir(path, func(p string, d fs.DirEntry, e error) error {
		if e != nil {
			return nil
		}
		if p == path {
			out.Dir = d.IsDir()
		}
		if d.IsDir() && p != path {
			return nil
		}
		s, e := d.Info()
		if e != nil {
			return nil
		}
		if d.IsDir() {
			own = s.ModTime().UnixMilli()
			return nil
		}
		out.Files++
		out.Size += s.Size()
		out.Modified = max(out.Modified, s.ModTime().UnixMilli())
		return nil
	})
	if out.Files == 0 {
		out.Modified = own
	}
	out.Kind, out.Note = storageKind(root, rel)
	return out
}

func storageMeasure(root storageRoot, rels []string) []StorageEntry {
	out := make([]StorageEntry, len(rels))
	var wg sync.WaitGroup
	for i, rel := range rels {
		wg.Go(func() {
			storageSlots <- struct{}{}
			out[i] = storageEntry(root, rel)
			<-storageSlots
		})
	}
	wg.Wait()
	slices.SortFunc(out, func(x, y StorageEntry) int { return cmp.Compare(y.Size, x.Size) })
	return out
}

// StorageRoots lists the folders ATC and the agents fill, without their sizes.
func (a *App) StorageRoots() []StorageEntry {
	out := []StorageEntry{}
	for _, r := range a.storageRoots() {
		if s, e := os.Stat(r.path); e == nil && s.IsDir() {
			out = append(out, StorageEntry{Name: r.name, Path: r.path, Dir: true, Note: r.id})
		}
	}
	return out
}

var tempHash = regexp.MustCompile(`^[0-9a-f]{16}$`)

func storageChildren(root storageRoot, rel string) ([]string, error) {
	// ReadDir on a root follows it when the folder itself is a link, as some move ~/.claude.
	list, e := os.ReadDir(filepath.Join(root.path, rel))
	out := []string{}
	for _, d := range list {
		child := filepath.Join(rel, d.Name())
		if kind, _ := storageKind(root, child); root.id == "updates" && kind == "" {
			continue
		}
		// Claude keeps its temporary files in <hash of the folder>\<session>. The sessions say
		// more than the hash.
		if root.id == "temp" && rel == "" && d.IsDir() && tempHash.MatchString(d.Name()) {
			sessions, _ := storageChildren(root, child)
			out = append(out, sessions...)
			continue
		}
		out = append(out, child)
	}
	return out, e
}

// StorageFolder lists what is in a folder, largest first.
func (a *App) StorageFolder(path string) ([]StorageEntry, error) {
	root, rel, e := a.storageFind(path)
	if e != nil {
		return nil, e
	}
	children, e := storageChildren(root, rel)
	if e != nil {
		return nil, e
	}
	return storageMeasure(root, children), nil
}

// StorageSuggested lists files made again when needed, and temporary ones unchanged for
// a week.
func (a *App) StorageSuggested() []StorageEntry {
	defer timed("storage scan", 10*time.Second)()
	out := []StorageEntry{}
	for _, root := range a.storageRoots() {
		rels := []string{}
		var find func(rel string, depth int)
		find = func(rel string, depth int) {
			children, _ := storageChildren(root, rel)
			for _, c := range children {
				s, e := os.Lstat(filepath.Join(root.path, c))
				if e != nil {
					continue
				}
				kind, _ := storageKind(root, c)
				if kind == "safe" || kind == "temp" {
					rels = append(rels, c)
				} else if top := strings.ToLower(strings.Split(c, `\`)[0]); s.IsDir() && depth < 3 && root.id == "codex" && (top == ".tmp" || top == "packages") {
					find(c, depth+1)
				}
			}
		}
		find("", 0)
		unused := time.Now().Add(-tempUnused).UnixMilli()
		for _, entry := range storageMeasure(root, rels) {
			if entry.Size > 0 && (entry.Kind == "safe" || entry.Modified < unused) {
				out = append(out, entry)
			}
		}
	}
	return out
}

// StorageDelete deletes files and folders from the lists above, or moves them to the
// Recycle Bin. It goes on past what it cannot delete and reports it.
func (a *App) StorageDelete(paths []string, forGood bool) []StorageFailure {
	failed := []StorageFailure{}
	for _, path := range paths {
		e := a.storageDelete(path, forGood)
		slog.Info("storage delete", "path", path, "forGood", forGood, "error", e)
		if e != nil && !errors.Is(e, fs.ErrNotExist) {
			failed = append(failed, StorageFailure{path, e.Error()})
		}
	}
	return failed
}

func (a *App) storageDelete(path string, forGood bool) error {
	root, rel, e := a.storageFind(path)
	if e != nil {
		return e
	}
	if kind, _ := storageKind(root, rel); rel == "" || kind == "" {
		return errors.New("still needed, so ATC does not delete it")
	}
	path = filepath.Join(root.path, rel)
	// Windows renames nothing that is open, so a folder in use fails here, whole.
	probe := path + ".atc-delete"
	if e := os.Rename(path, probe); e != nil {
		if errors.Is(e, windows.ERROR_SHARING_VIOLATION) || errors.Is(e, windows.ERROR_ACCESS_DENIED) {
			return errors.New("in use by a running program")
		}
		return e
	}
	if e := os.Rename(probe, path); e != nil {
		return e
	}
	if !forGood {
		return recycle(path)
	}
	return os.RemoveAll(path)
}

var shFileOperation = windows.NewLazySystemDLL("shell32.dll").NewProc("SHFileOperationW")

func recycle(path string) error {
	from, e := syscall.UTF16FromString(path)
	if e != nil {
		return e
	}
	from = append(from, 0)
	const (
		del           = 3
		silent        = 0x4
		noConfirm     = 0x10
		allowUndo     = 0x40
		noErrorUI     = 0x400
		warnIfForGood = 0x4000
	)
	op := struct {
		hwnd     uintptr
		fn       uint32
		from, to *uint16
		flags    uint16
		aborted  int32
		maps     uintptr
		title    *uint16
	}{fn: del, from: &from[0], flags: silent | noConfirm | allowUndo | noErrorUI | warnIfForGood}
	r, _, _ := shFileOperation.Call(uintptr(unsafe.Pointer(&op)))
	if r != 0 || op.aborted != 0 {
		return errors.New("Windows could not move it to the Recycle Bin; delete it for good instead")
	}
	return nil
}
