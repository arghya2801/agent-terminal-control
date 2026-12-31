package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"atc/internal/core"

	"golang.org/x/sys/cpu"
)

func fakeCli(t *testing.T, name, says string) string {
	path := filepath.Join(t.TempDir(), name+".cmd")
	if e := os.WriteFile(path, []byte("@echo "+says+"\r\n"), 0700); e != nil {
		t.Fatal(e)
	}
	return path
}

func TestCliUpdate(t *testing.T) {
	a := NewApp(t.TempDir())
	a.ctx = t.Context()
	a.settings = core.Defaults()
	core.Obj(a.settings["claude"])["command"] = fakeCli(t, "claude", "ran %1")
	if said, e := a.CliUpdate("claude"); e != nil || said != "ran update" {
		t.Fatal(said, e)
	}
	core.Obj(a.settings["codex"])["command"] = fakeCli(t, "codex", "file is locked& exit /b 3")
	if _, e := a.CliUpdate("codex"); e == nil || !strings.Contains(e.Error(), "file is locked") {
		t.Fatal(e)
	}
	if _, e := a.CliUpdate("calc"); e == nil {
		t.Fatal("ran something that is not an agent")
	}
}

func TestOpencodeAsset(t *testing.T) {
	want := "opencode-windows-x64-baseline.zip"
	if runtime.GOARCH == "arm64" {
		want = "opencode-windows-arm64.zip"
	} else if cpu.X86.HasAVX2 {
		want = "opencode-windows-x64.zip"
	}
	if got := opencodeAsset(); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestOpencodeBin(t *testing.T) {
	home := t.TempDir()
	t.Setenv("USERPROFILE", home)
	bin := filepath.Join(home, ".opencode", "bin")
	if e := os.MkdirAll(bin, 0700); e != nil {
		t.Fatal(e)
	}
	for path, want := range map[string]string{
		filepath.Join(bin, "opencode.exe"):          bin,
		filepath.Join(home, "npm", "opencode.cmd"):  "",
		filepath.Join(home, ".opencode", "bin.exe"): "",
	} {
		if got := opencodeBin(path); got != want {
			t.Errorf("%s: got %q, want %q", path, got, want)
		}
	}
}

func TestUpdateOpenCode(t *testing.T) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, _ := zw.Create("opencode.exe")
	w.Write([]byte("NEW-OPENCODE"))
	if e := zw.Close(); e != nil {
		t.Fatal(e)
	}
	zipped := buf.Bytes()
	sum := fmt.Sprintf("%x", sha256.Sum256(zipped))

	var digest string
	mux := http.NewServeMux()
	mux.HandleFunc("/zip", func(w http.ResponseWriter, r *http.Request) { w.Write(zipped) })
	srv := httptest.NewServer(mux)
	defer srv.Close()
	rel := func() string {
		names := []string{"opencode-windows-x64.zip", "opencode-windows-x64-baseline.zip", "opencode-windows-arm64.zip"}
		var a []string
		for _, n := range names {
			a = append(a, fmt.Sprintf(`{"name":%q,"browser_download_url":%q,"digest":%q}`, n, srv.URL+"/zip", digest))
		}
		return fmt.Sprintf(`{"tag_name":"v9.9.9","assets":[%s]}`, strings.Join(a, ","))
	}
	mux.HandleFunc("/release", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, rel()) })

	was := opencodeReleases
	opencodeReleases = srv.URL + "/release"
	defer func() { opencodeReleases = was }()
	wasV := verifyOpenCode
	verifyOpenCode = func(ctx context.Context, exe string) (string, error) { return "9.9.9", nil }
	defer func() { verifyOpenCode = wasV }()

	bin := t.TempDir()
	exe := filepath.Join(bin, "opencode.exe")
	write := func() { os.WriteFile(exe, []byte("OLD"), 0700) }

	// A wrong checksum leaves the old exe in place.
	write()
	digest = "sha256:" + strings.Repeat("0", 64)
	if _, e := updateOpenCode(t.Context(), bin); e == nil || !strings.Contains(e.Error(), "checksum") {
		t.Fatalf("bad checksum not refused: %v", e)
	}
	if b, _ := os.ReadFile(exe); string(b) != "OLD" {
		t.Fatalf("exe touched after a bad checksum: %q", b)
	}

	// A good one is swapped in.
	digest = "sha256:" + sum
	said, e := updateOpenCode(t.Context(), bin)
	if e != nil {
		t.Fatal(e)
	}
	if !strings.Contains(said, "9.9.9") {
		t.Errorf("message: %q", said)
	}
	if b, _ := os.ReadFile(exe); string(b) != "NEW-OPENCODE" {
		t.Errorf("exe not swapped: %q", b)
	}
}

func TestStandaloneHome(t *testing.T) {
	home := t.TempDir()
	bin := filepath.Join(home, "packages", "standalone", "current", "bin")
	if e := os.MkdirAll(bin, 0700); e != nil {
		t.Fatal(e)
	}
	link := filepath.Join(t.TempDir(), "bin")
	if out, e := exec.Command("cmd", "/c", "mklink", "/J", link, bin).CombinedOutput(); e != nil {
		t.Fatal(e, string(out))
	}
	for path, want := range map[string]string{
		filepath.Join(link, "codex.exe"):               home,
		filepath.Join(bin, "codex.exe"):                home,
		filepath.Join(t.TempDir(), "npm", "codex.cmd"): "",
	} {
		if got := standaloneHome(path); got != want {
			t.Errorf("%s: got %q, want %q", path, got, want)
		}
	}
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
