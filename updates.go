package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const releaseDownloads = "https://github.com/arghya2801/agent-terminal-control/releases/download/"

type release struct {
	Tag    string `json:"tag_name"`
	URL    string `json:"html_url"`
	Assets []struct {
		Name   string `json:"name"`
		URL    string `json:"browser_download_url"`
		Digest string `json:"digest"`
	} `json:"assets"`
}

func latestRelease() (release, error) {
	return fetchRelease("https://api.github.com/repos/arghya2801/agent-terminal-control/releases/latest")
}

// fetchRelease reads a GitHub "latest release" API URL into a release.
func fetchRelease(url string) (release, error) {
	var r release
	c := http.Client{Timeout: 15 * time.Second}
	res, e := c.Get(url)
	if e != nil {
		return r, e
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return r, fmt.Errorf("GitHub answered %s", res.Status)
	}
	return r, json.NewDecoder(res.Body).Decode(&r)
}

// installKind is how this copy was installed, from where its exe lives: "msi", "setup",
// "portable", or "" for a build that should not replace itself, such as atc-dev.
func installKind(exe string) string {
	dir := filepath.Dir(exe)
	switch {
	case strings.EqualFold(dir, filepath.Join(os.Getenv("ProgramFiles"), "ATC")):
		return "msi"
	case strings.EqualFold(dir, filepath.Join(os.Getenv("LOCALAPPDATA"), "ATC")):
		return "setup"
	case strings.EqualFold(filepath.Base(exe), "atc.exe"):
		return "portable"
	}
	return ""
}

// releaseAsset is the release file that updates an install of this kind, and its digest.
func releaseAsset(r release, kind string) (url, digest string) {
	for _, a := range r.Assets {
		ok := map[string]bool{"msi": strings.HasSuffix(a.Name, ".msi"), "setup": strings.HasSuffix(a.Name, "-setup.exe"), "portable": a.Name == "atc.exe"}[kind]
		if ok && strings.HasPrefix(a.URL, releaseDownloads) {
			return a.URL, a.Digest
		}
	}
	return "", ""
}

// download saves url as the file to and checks it against sum, a hex SHA-256. A file that
// does not arrive whole and matching is removed.
func download(url, to, sum string, progress func(got, total int64)) (err error) {
	client := http.Client{Timeout: 10 * time.Minute}
	res, e := client.Get(url)
	if e != nil {
		return e
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d", res.StatusCode)
	}
	f, e := os.Create(to)
	if e != nil {
		return e
	}
	defer func() {
		if err != nil {
			os.Remove(to)
		}
	}()
	h := sha256.New()
	_, e = io.Copy(io.MultiWriter(f, h, &counter{total: res.ContentLength, progress: progress}), res.Body)
	if ce := f.Close(); e == nil {
		e = ce
	}
	if e != nil {
		return e
	}
	if got := hex.EncodeToString(h.Sum(nil)); !strings.EqualFold(got, sum) {
		return fmt.Errorf("the file failed its checksum (got %s)", got)
	}
	return nil
}

// InstallUpdate downloads the latest release's file for this kind of install, starts it,
// and quits ATC. A portable exe is swapped in place and restarted.
func (a *App) InstallUpdate() error {
	exe, e := os.Executable()
	if e != nil {
		return e
	}
	kind := installKind(exe)
	slog.Info("update asked for", "kind", kind, "from", appVersion)
	if kind == "" {
		return fmt.Errorf("this build cannot update itself; download the release by hand")
	}
	r, e := latestRelease()
	if e != nil {
		return e
	}
	url, digest := releaseAsset(r, kind)
	if url == "" {
		return fmt.Errorf("release %s has no file for this install", r.Tag)
	}
	cmd, e := prepareUpdate(kind, exe, url, digest)
	if e != nil {
		return fmt.Errorf("update %s: %w", r.Tag, e)
	}
	if e := cmd.Start(); e != nil {
		return e
	}
	slog.Info("update started, so ATC quits", "to", r.Tag, "pid", cmd.Process.Pid)
	go a.wapp.Quit()
	return nil
}

// prepareUpdate downloads and checks the new version and returns the command that starts
// it. A portable exe has been swapped by then.
func prepareUpdate(kind, exe, url, digest string) (*exec.Cmd, error) {
	sum, ok := strings.CutPrefix(digest, "sha256:")
	if !ok {
		return nil, fmt.Errorf("the release has no SHA-256 for this file; download it by hand")
	}
	if kind == "portable" {
		// Beside the exe, so the swap is a rename on one volume.
		next, old := exe+".new", exe+".old"
		if e := download(url, next, sum, nil); e != nil {
			return nil, e
		}
		_ = os.Remove(old)
		if e := os.Rename(exe, old); e != nil {
			return nil, e
		}
		if e := os.Rename(next, exe); e != nil {
			_ = os.Rename(old, exe)
			return nil, e
		}
		return exec.Command(exe), nil
	}
	dir, e := os.MkdirTemp("", "atc-update-")
	if e != nil {
		return nil, e
	}
	file := filepath.Join(dir, filepath.Base(url))
	if e := download(url, file, sum, nil); e != nil {
		os.Remove(dir)
		return nil, e
	}
	if kind == "msi" {
		return exec.Command("msiexec", "/i", file), nil
	}
	return exec.Command(file), nil
}
