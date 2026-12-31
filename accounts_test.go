package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"atc/internal/core"
)

func TestAccounts(t *testing.T) {
	a := NewApp(t.TempDir())
	tok := "sk-ant-oat01-" + strings.Repeat("x", 40) + "tail"
	acc, err := a.AccountSave(core.Account{Label: "Work", Kind: "oauth", Secret: tok})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(acc.Secret, "xxxxxxxxxx") || !strings.HasSuffix(acc.Secret, "tail") {
		t.Fatalf("not masked: %q", acc.Secret)
	}
	raw, _ := os.ReadFile(filepath.Join(a.config, "accounts.dat"))
	if strings.Contains(string(raw), "Work") || strings.Contains(string(raw), tok) {
		t.Fatal("accounts.dat is not encrypted")
	}
	if got, _ := a.AccountSecret(acc.ID); got != tok {
		t.Fatalf("secret = %q", got)
	}
	if _, err := a.AccountSave(core.Account{ID: acc.ID, Label: "Work 2", Kind: "oauth"}); err != nil {
		t.Fatal(err)
	}
	if env := a.accountEnv(acc.ID); env["CLAUDE_CODE_OAUTH_TOKEN"] != tok || env["ANTHROPIC_API_KEY"] != "" {
		t.Fatalf("an edit without a secret lost it: %v", env)
	}
	if _, err := a.AccountSave(core.Account{Label: "Key", Kind: "oauth", Secret: "sk-ant-api03-abc"}); err == nil {
		t.Fatal("an API key saved as a subscription")
	}
	if err := a.AccountRemove(acc.ID); err != nil {
		t.Fatal(err)
	}
	if a.accountEnv(acc.ID) != nil || a.accountEnv("") != nil {
		t.Fatal("a removed or empty account still gives env")
	}
}

func TestAKeyCheckDoesNotHoldUpOtherSaves(t *testing.T) {
	asked, answer := make(chan struct{}), make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		close(asked)
		<-answer
	}))
	defer srv.Close()
	url := keyCheckURL
	keyCheckURL = srv.URL
	defer func() { keyCheckURL = url }()
	a := NewApp(t.TempDir())
	saved, noted := make(chan error, 1), make(chan error, 1)
	go func() {
		_, e := a.AccountSave(core.Account{Label: "Key", Kind: "apiKey", Secret: "sk-ant-api03-abc"})
		saved <- e
	}()
	<-asked
	go func() { noted <- a.NotesSet("x") }()
	select {
	case e := <-noted:
		if e != nil {
			t.Error(e)
		}
	case <-time.After(5 * time.Second):
		t.Error("NotesSet waited for the key check")
	}
	close(answer)
	if e := <-saved; e != nil {
		t.Fatal(e)
	}
}
