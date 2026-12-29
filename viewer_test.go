package main

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestViewFile(t *testing.T) {
	top := t.TempDir()
	dir := filepath.Join(top, "site")
	os.MkdirAll(filepath.Join(dir, "css"), 0700)
	write := func(name, text string) string {
		p := filepath.Join(top, name)
		os.WriteFile(p, []byte(text), 0600)
		return p
	}
	b64 := func(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }
	write("secret.js", "secret")
	write("site/a b.png", "png")
	write("site/css/main.css", "a{background:url('../a b.png')}")
	page := write("site/index.html", `<!doctype html><link rel=stylesheet href="/css/main.css"><img src='a%20b.png?v=2'>`+
		`<script src="../secret.js"></script><script src="https://x.test/y.js"></script><img src="gone.png"><a href="a b.png">x</a><style>b{background:url(a%20b.png)}</style>`)
	a := &App{}
	v, e := a.ViewFile(page, 0)
	if e != nil || v.Kind != "html" {
		t.Fatal(v, e)
	}
	png := "data:image/png;base64," + b64("png")
	for _, want := range []string{
		`href="data:text/css;base64,` + b64("a{background:url("+png+")}") + `"`, `<img src="` + png + `">`, `b{background:url(` + png + `)}`,
		`src="../secret.js"`, `src="https://x.test/y.js"`, `src="gone.png"`, `<a href="a b.png">`,
	} {
		if !strings.Contains(v.Text, want) {
			t.Errorf("missing %s in %s", want, v.Text)
		}
	}
	if again, e := a.ViewFile(page, v.Modified); e != nil || again.Text != "" || again.Modified != v.Modified {
		t.Error("an unchanged file should come back without its text", again, e)
	}
	if v, e := a.ViewFile(write("x.CSV", "caf\xe9,1"), 0); e != nil || v.Kind != "csv" || v.Text != "café,1" {
		t.Error(v, e)
	}
	if v, e := a.ViewFile(filepath.Join(dir, "a b.png"), 0); e != nil || v.Text != png {
		t.Error(v, e)
	}
	for _, bad := range []string{write("x.exe", "MZ"), "index.html", `\\host\share\x.html`, filepath.Join(top, "none.html"), dir} {
		if _, e := a.ViewFile(bad, 0); e == nil {
			t.Error("should refuse", bad)
		}
	}
}
