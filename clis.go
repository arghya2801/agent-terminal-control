package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"atc/internal/core"
	"atc/internal/pty"
	"golang.org/x/sys/cpu"
)

// A variable so tests can serve versions locally.
var npmRegistry = "https://registry.npmjs.org/"

var (
	versionText = regexp.MustCompile(`\d+\.\d+\.\d+[-.\w]*`)
	ansi        = regexp.MustCompile(`\x1b\[[0-9;?]*[A-Za-z]`)
)

// Cli is an agent CLI as found on this machine. Installed or Latest is "" when it could
// not be read; then the CLI is not called outdated.
type Cli struct {
	Provider  string `json:"provider"`
	Path      string `json:"path"`
	Installed string `json:"installed"`
	Latest    string `json:"latest"`
	Missing   bool   `json:"missing"`
	Outdated  bool   `json:"outdated"`
}

// CliVersions compares the agent CLIs with their latest releases on npm, which native
// installs share version numbers with.
func (a *App) CliVersions() []Cli {
	s := a.getSettings()
	clis := make([]Cli, len(core.Providers))
	var wg sync.WaitGroup
	for i, p := range core.Providers {
		clis[i].Provider = p
		wg.Go(func() { clis[i].check(core.Str(core.Obj(s[clis[i].Provider])["command"])) })
	}
	wg.Wait()
	return clis
}

func (c *Cli) check(command string) {
	path, e := exec.LookPath(command)
	if e != nil {
		c.Missing = true
		return
	}
	c.Path = path
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd, e := agentCmd(ctx, path, "--version")
	if e != nil {
		return
	}
	out, e := cmd.Output()
	if e != nil {
		slog.Warn("CLI version not read", "path", path, "error", e)
	}
	c.Installed = versionText.FindString(string(out))
	if c.Latest, e = latestCli(c.Provider); e != nil {
		slog.Warn("latest CLI version not read", "provider", c.Provider, "error", e)
	}
	c.Outdated = c.Installed != "" && c.Latest != "" && newer(c.Latest, c.Installed)
}

// CliUpdate runs the CLI's own `update`, which knows how it was installed, and returns the
// end of what it said. A standalone Codex gets its installer run directly instead (#398).
func (a *App) CliUpdate(provider string) (string, error) {
	if !slices.Contains(core.Providers, provider) {
		return "", fmt.Errorf("unknown agent %q", provider)
	}
	s := a.getSettings()
	ctx, cancel := context.WithTimeout(a.ctx, 10*time.Minute)
	defer cancel()
	command, args := core.Str(core.Obj(s[provider])["command"]), []string{"update"}
	_, home := core.Roots(s)
	if path, e := exec.LookPath(command); e == nil && provider == "codex" {
		if installed := standaloneHome(path); installed != "" {
			home = installed
			command, args = codexInstaller()
		}
	}
	if provider == "opencode" {
		if path, e := exec.LookPath(command); e == nil {
			if bin := opencodeBin(path); bin != "" {
				return updateOpenCode(ctx, bin)
			}
		}
	}
	cmd, e := agentCmd(ctx, command, args...)
	if e != nil {
		return "", e
	}
	if provider == "codex" {
		cmd.Env = append(os.Environ(), "CODEX_HOME="+home, "CODEX_NON_INTERACTIVE=1")
	}
	// An installer left running in the background must not hold the output open.
	cmd.WaitDelay = 5 * time.Second
	slog.Info("CLI update", "provider", provider, "exe", cmd.Path)
	out, e := cmd.CombinedOutput()
	slog.Info("CLI update ended", "provider", provider, "error", e)
	said := []rune(strings.TrimSpace(ansi.ReplaceAllString(string(out), "")))
	said = said[max(0, len(said)-400):]
	if e != nil {
		return "", fmt.Errorf("%s update failed (%w): %s", provider, e, string(said))
	}
	return string(said), nil
}

// codexInstaller is what `codex update` runs for a standalone install, but in PowerShell 7
// when there is one, and without the profile. `codex update` always starts Windows
// PowerShell, which breaks when it inherits PowerShell 7's PSModulePath.
func codexInstaller() (string, []string) {
	shell := "powershell.exe"
	if all := pty.Shells(); len(all) > 0 {
		shell = all[len(all)-1]
	}
	return shell, []string{"-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
		"$ErrorActionPreference = 'Stop'; irm https://chatgpt.com/codex/install.ps1 | iex"}
}

// standaloneHome is the CODEX_HOME that a standalone codex.exe is installed in, or "" for
// one from npm or bun. The folder on PATH is a junction into it.
func standaloneHome(path string) string {
	dir := filepath.Dir(path)
	if to, e := os.Readlink(dir); e == nil {
		dir = to
	}
	home, _, ok := strings.Cut(dir, `\packages\standalone\`)
	if !ok {
		return ""
	}
	return home
}

// OpenCode's GitHub releases carry a Windows build and its SHA-256 for each CPU. A variable
// so tests can serve a release locally.
var opencodeReleases = "https://api.github.com/repos/anomalyco/opencode/releases/latest"

// Stubbed in tests, where the downloaded exe can't run.
var verifyOpenCode = func(ctx context.Context, exe string) (string, error) { return versionOf(ctx, exe) }

// opencodeBin is the ~/.opencode/bin that holds a native opencode.exe, or "" for an npm or
// bun install, which `opencode update` handles. The native install updates itself with
// curl, which fails behind a proxy that blocks revocation checks (#494), so ATC does it.
func opencodeBin(path string) string {
	dir := filepath.Dir(path)
	if to, e := os.Readlink(dir); e == nil {
		dir = to
	}
	if strings.EqualFold(dir, filepath.Join(core.Home(), ".opencode", "bin")) {
		return dir
	}
	return ""
}

// opencodeAsset is the release zip for this CPU, the build OpenCode's own installer picks.
func opencodeAsset() string {
	switch runtime.GOARCH {
	case "arm64":
		return "opencode-windows-arm64.zip"
	case "amd64":
		if cpu.X86.HasAVX2 {
			return "opencode-windows-x64.zip"
		}
		return "opencode-windows-x64-baseline.zip"
	}
	return ""
}

func assetByName(r release, name string) (url, digest string) {
	for _, a := range r.Assets {
		if a.Name == name {
			return a.URL, a.Digest
		}
	}
	return "", ""
}

// versionOf runs exe --version and returns the version it prints.
func versionOf(ctx context.Context, exe string) (string, error) {
	cmd, e := agentCmd(ctx, exe, "--version")
	if e != nil {
		return "", e
	}
	out, e := cmd.Output()
	if e != nil {
		return "", e
	}
	v := versionText.FindString(string(out))
	if v == "" {
		return "", fmt.Errorf("no version in %q", strings.TrimSpace(string(out)))
	}
	return v, nil
}

// updateOpenCode replaces a native ~/.opencode/bin/opencode.exe from the GitHub release.
// The new exe is renamed into place, never written over: OpenCode keeps a hard link to the
// old one in ~/.cache/opencode (#494).
func updateOpenCode(ctx context.Context, bin string) (string, error) {
	asset := opencodeAsset()
	if asset == "" {
		return "", fmt.Errorf("no OpenCode build for %s/%s", runtime.GOOS, runtime.GOARCH)
	}
	r, e := fetchRelease(opencodeReleases)
	if e != nil {
		return "", e
	}
	url, digest := assetByName(r, asset)
	if url == "" {
		return "", fmt.Errorf("OpenCode release %s has no %s", r.Tag, asset)
	}
	sum, ok := strings.CutPrefix(digest, "sha256:")
	if !ok {
		return "", fmt.Errorf("OpenCode release %s has no checksum for %s", r.Tag, asset)
	}
	dir, e := os.MkdirTemp("", "opencode-update-")
	if e != nil {
		return "", e
	}
	defer os.RemoveAll(dir)
	archive := filepath.Join(dir, asset)
	if e := download(url, archive, sum, nil); e != nil {
		return "", e
	}
	exe := filepath.Join(bin, "opencode.exe")
	next := exe + ".new"
	if e := unzipOne(archive, "opencode.exe", next); e != nil {
		return "", e
	}
	v, e := verifyOpenCode(ctx, next)
	if e != nil {
		os.Remove(next)
		return "", fmt.Errorf("the downloaded OpenCode didn't run: %w", e)
	}
	// Rename, never overwrite: a running server keeps the old inode, and ~/.cache keeps a
	// hard link to it. A leftover .old from last time is in use only if that still runs.
	old := exe + ".old"
	_ = os.Remove(old)
	if e := os.Rename(exe, old); e != nil {
		os.Remove(next)
		return "", e
	}
	if e := os.Rename(next, exe); e != nil {
		_ = os.Rename(old, exe)
		return "", e
	}
	_ = os.Remove(old)
	return "Updated OpenCode to " + v + ". Restart any open OpenCode tab to use it.", nil
}

// latestCli is the newest release on the channel the CLI updates from.
func latestCli(provider string) (string, error) {
	pkg := map[string]string{"claude": "@anthropic-ai/claude-code/", "codex": "@openai/codex/", "opencode": "@opencode/cli/"}[provider]
	if provider == "claude" {
		pkg += claudeChannel()
	} else {
		pkg += "latest"
	}
	client := http.Client{Timeout: 15 * time.Second}
	res, e := client.Get(npmRegistry + pkg)
	if e != nil {
		return "", e
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("npm answered %s", res.Status)
	}
	var v struct{ Version string }
	e = json.NewDecoder(res.Body).Decode(&v)
	return v.Version, e
}

// claudeChannel is "stable" when Claude Code's own settings ask for it, else "latest".
func claudeChannel() string {
	var s struct{ AutoUpdatesChannel string }
	b, _ := os.ReadFile(filepath.Join(core.ClaudeDir(), "settings.json"))
	if json.Unmarshal(b, &s); s.AutoUpdatesChannel == "stable" {
		return "stable"
	}
	return "latest"
}
