package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sync"
	"time"

	"atc/internal/core"
)

// A variable so tests can serve versions locally.
var npmRegistry = "https://registry.npmjs.org/"

var versionText = regexp.MustCompile(`\d+\.\d+\.\d+[-.\w]*`)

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

// CliVersions compares the Claude and Codex CLIs with their latest releases on npm, which
// native installs share version numbers with.
func (a *App) CliVersions() []Cli {
	s := a.getSettings()
	clis := []Cli{{Provider: "claude"}, {Provider: "codex"}}
	var wg sync.WaitGroup
	for i := range clis {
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
	out, _ := cmd.Output()
	c.Installed = versionText.FindString(string(out))
	c.Latest, _ = latestCli(c.Provider)
	c.Outdated = c.Installed != "" && c.Latest != "" && newer(c.Latest, c.Installed)
}

// latestCli is the newest release on the channel the CLI updates from.
func latestCli(provider string) (string, error) {
	pkg := "@openai/codex/latest"
	if provider == "claude" {
		pkg = "@anthropic-ai/claude-code/" + claudeChannel()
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
	dir := os.Getenv("CLAUDE_CONFIG_DIR")
	if dir == "" {
		dir = filepath.Join(core.Home(), ".claude")
	}
	var s struct{ AutoUpdatesChannel string }
	b, _ := os.ReadFile(filepath.Join(dir, "settings.json"))
	if json.Unmarshal(b, &s); s.AutoUpdatesChannel == "stable" {
		return "stable"
	}
	return "latest"
}
