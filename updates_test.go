package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestUpdatePicksTheFileForEachInstall(t *testing.T) {
	t.Setenv("ProgramFiles", `C:\Program Files`)
	t.Setenv("LOCALAPPDATA", `C:\Users\u\AppData\Local`)
	for exe, want := range map[string]string{
		`C:\Program Files\ATC\atc.exe`:         "msi",
		`C:\Users\u\AppData\Local\ATC\atc.exe`: "setup",
		`D:\tools\atc.exe`:                     "portable",
		`D:\code\atc\build\bin\atc-dev.exe`:    "",
	} {
		if got := installKind(filepath.Clean(exe)); got != want {
			t.Errorf("%s: got %q, want %q", exe, got, want)
		}
	}
	var r release
	json.Unmarshal([]byte(`{"assets":[
		{"name":"ATC_0.8.0_x64_en-US.msi","browser_download_url":"`+releaseDownloads+`v0.8.0/ATC_0.8.0_x64_en-US.msi"},
		{"name":"ATC_0.8.0_x64-setup.exe","browser_download_url":"`+releaseDownloads+`v0.8.0/ATC_0.8.0_x64-setup.exe"},
		{"name":"atc.exe","browser_download_url":"https://example.com/atc.exe"}]}`), &r)
	if got, _ := releaseAsset(r, "msi"); got != releaseDownloads+"v0.8.0/ATC_0.8.0_x64_en-US.msi" {
		t.Error(got)
	}
	if got, _ := releaseAsset(r, "setup"); got != releaseDownloads+"v0.8.0/ATC_0.8.0_x64-setup.exe" {
		t.Error(got)
	}
	if got, _ := releaseAsset(r, "portable"); got != "" {
		t.Errorf("a file from outside the repository's releases: %s", got)
	}
}

func TestAnUpdateIsRunOnlyWhenItMatchesItsDigest(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, "new") }))
	defer srv.Close()
	t.Setenv("TEMP", t.TempDir())
	t.Setenv("TMP", os.Getenv("TEMP"))
	good := fmt.Sprintf("sha256:%x", sha256.Sum256([]byte("new")))
	for _, kind := range []string{"portable", "setup", "msi"} {
		for _, bad := range []string{"", "sha1:abc", fmt.Sprintf("sha256:%064d", 0)} {
			exe := filepath.Join(t.TempDir(), "atc.exe")
			os.WriteFile(exe, []byte("old"), 0700)
			if cmd, e := prepareUpdate(kind, exe, srv.URL+"/atc.exe", bad); e == nil || cmd != nil {
				t.Fatal(kind, bad, cmd, e)
			}
			left, _ := filepath.Glob(filepath.Join(filepath.Dir(exe), "*"))
			temp, _ := filepath.Glob(filepath.Join(os.Getenv("TEMP"), "atc-update-*"))
			if b, _ := os.ReadFile(exe); string(b) != "old" || len(left) != 1 || len(temp) != 0 {
				t.Fatal(kind, bad, string(b), left, temp)
			}
		}
	}
	exe := filepath.Join(t.TempDir(), "atc.exe")
	os.WriteFile(exe, []byte("old"), 0700)
	cmd, e := prepareUpdate("portable", exe, srv.URL+"/atc.exe", good)
	if b, _ := os.ReadFile(exe); e != nil || cmd == nil || string(b) != "new" {
		t.Fatal(e, string(b))
	}
}
