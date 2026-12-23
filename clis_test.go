package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"atc/internal/core"
)

func fakeCli(t *testing.T, name, says string) string {
	path := filepath.Join(t.TempDir(), name+".cmd")
	if e := os.WriteFile(path, []byte("@echo "+says+"\r\n"), 0700); e != nil {
		t.Fatal(e)
	}
	return path
}

func TestCliVersions(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(map[string]string{
			"/@anthropic-ai/claude-code/latest": `{"version":"2.1.10"}`,
			"/@anthropic-ai/claude-code/stable": `{"version":"2.1.9"}`,
		}[r.URL.Path]))
	}))
	defer srv.Close()
	was := npmRegistry
	npmRegistry = srv.URL + "/"
	defer func() { npmRegistry = was }()
	home := t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", home)
	a := NewApp(t.TempDir())
	a.settings = core.Defaults()
	core.Obj(a.settings["claude"])["command"] = fakeCli(t, "claude", "2.1.9 (Claude Code)")
	core.Obj(a.settings["codex"])["command"] = filepath.Join(home, "no-codex.exe")

	got := a.CliVersions()
	if c := got[0]; c.Installed != "2.1.9" || c.Latest != "2.1.10" || !c.Outdated || c.Missing {
		t.Fatalf("claude: %+v", c)
	}
	if c := got[1]; !c.Missing || c.Outdated {
		t.Fatalf("missing codex: %+v", c)
	}

	// The stable channel is behind latest, and up to date by its own measure.
	os.WriteFile(filepath.Join(home, "settings.json"), []byte(`{"autoUpdatesChannel":"stable"}`), 0600)
	// The registry has nothing for Codex, as when offline: no claim either way.
	core.Obj(a.settings["codex"])["command"] = fakeCli(t, "codex", "codex-cli 0.172.0")
	got = a.CliVersions()
	if c := got[0]; c.Latest != "2.1.9" || c.Outdated {
		t.Fatalf("stable claude: %+v", c)
	}
	if c := got[1]; c.Installed != "0.172.0" || c.Latest != "" || c.Outdated || c.Missing {
		t.Fatalf("offline codex: %+v", c)
	}
}
