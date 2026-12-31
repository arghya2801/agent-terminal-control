package main

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"atc/internal/core"
)

func TestConnectedTo(t *testing.T) {
	l, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer l.Close()
	port := uint16(l.Addr().(*net.TCPAddr).Port)
	if on, e := connectedTo(port, 0); on || e != nil {
		t.Fatalf("no client: %v %v", on, e)
	}
	c, e := net.Dial("tcp4", l.Addr().String())
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()
	if on, _ := connectedTo(port, 0); !on {
		t.Fatal("missed the client")
	}
	if on, _ := connectedTo(port, uint32(os.Getpid())); on {
		t.Fatal("counted the server's own process")
	}
}

func TestOpenCodeUnused(t *testing.T) {
	db := filepath.Join(t.TempDir(), "opencode.db")
	t.Setenv("OPENCODE_DB", db)
	status, body := 200, ""
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}))
	defer srv.Close()
	s := &core.OpenCodeService{URL: srv.URL, PID: uint32(os.Getpid())}
	for _, c := range []struct {
		status int
		body   string
		unused bool
	}{
		{200, `{"data":{}}`, true},
		{200, `{"data":{"ses_a":{}}}`, false},
		{200, `{}`, false},
		{200, `oops`, false},
		{500, `{"data":{}}`, false},
	} {
		if status, body = c.status, c.body; openCodeUnused(s) != c.unused {
			t.Errorf("%d %s: want unused %v", c.status, c.body, c.unused)
		}
	}
	// A database that can't be read may hold an automation.
	status, body = 200, `{"data":{}}`
	if e := os.WriteFile(db, []byte("this is no database, only text that is long enough"), 0600); e != nil {
		t.Fatal(e)
	}
	if openCodeUnused(s) {
		t.Error("stopped with an unreadable database")
	}
}
