package main

import (
	"encoding/base64"
	"encoding/binary"
	"os/exec"
	"strings"
	"testing"
	"unicode/utf16"

	"atc/internal/core"
)

func TestPowerShellReadsAQuotedStringBack(t *testing.T) {
	var want []string
	script := "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n"
	for _, q := range []string{"'", "\u2018", "\u2019", "\u201a", "\u201b"} {
		s := "it" + q + "; $(1+1) " + q + q + " done" + q
		want = append(want, s)
		script += "[Console]::WriteLine(" + core.Quote(s) + ")\n"
	}
	var raw []byte
	for _, c := range utf16.Encode([]rune(script)) {
		raw = binary.LittleEndian.AppendUint16(raw, c)
	}
	out, e := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", base64.StdEncoding.EncodeToString(raw)).Output()
	if got := strings.ReplaceAll(strings.TrimSpace(string(out)), "\r\n", "\n"); e != nil || got != strings.Join(want, "\n") {
		t.Fatalf("%q %v", got, e)
	}
}

func TestAgentCommandQuotesTheTask(t *testing.T) {
	got, e := NewApp(t.TempDir()).AgentCommand("claude", "", false, "it\u2019s", true)
	if e != nil || !strings.HasSuffix(got, " 'it\u2019\u2019s'") {
		t.Fatal(got, e)
	}
}
