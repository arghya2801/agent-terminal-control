package core

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func oneRow() []any { return []any{Object{"provider": "claude", "sessionId": "new"}} }

func TestAMissingUsageHistoryStartsEmpty(t *testing.T) {
	config := t.TempDir()
	c := &Costs{}
	if rows := c.remember(config, oneRow()); len(rows) != 1 || c.HistoryError() != "" {
		t.Fatal(rows, c.HistoryError())
	}
	if _, e := os.Stat(filepath.Join(config, "usage-history.json")); e != nil {
		t.Fatal(e)
	}
}

func TestATruncatedUsageHistoryIsCopiedBeforeItIsReplaced(t *testing.T) {
	config := t.TempDir()
	path := filepath.Join(config, "usage-history.json")
	original := `[{"provider":"claude","sessionId":"old"},{"prov`
	os.WriteFile(path, []byte(original), 0600)
	c := &Costs{}
	c.remember(config, oneRow())
	copies, _ := filepath.Glob(path + ".bad-*")
	if len(copies) != 1 || c.HistoryError() == "" {
		t.Fatal(copies, c.HistoryError())
	}
	if b, _ := os.ReadFile(copies[0]); string(b) != original {
		t.Fatal(string(b))
	}
}

func TestAnUnreadableUsageHistoryIsLeftAloneAndReadAgain(t *testing.T) {
	config := t.TempDir()
	path := filepath.Join(config, "usage-history.json")
	original := `[{"provider":"claude","sessionId":"old"}]`
	os.WriteFile(path, []byte(original), 0600)
	name, _ := syscall.UTF16PtrFromString(path)
	// No sharing, as when another program has the file locked.
	lock, e := syscall.CreateFile(name, syscall.GENERIC_READ, 0, nil, syscall.OPEN_EXISTING, 0, 0)
	if e != nil {
		t.Fatal(e)
	}
	c := &Costs{}
	rows := c.remember(config, oneRow())
	syscall.CloseHandle(lock)
	if b, _ := os.ReadFile(path); len(rows) != 1 || c.HistoryError() == "" || string(b) != original {
		t.Fatal(rows, c.HistoryError(), string(b))
	}
	if rows := c.remember(config, oneRow()); len(rows) != 2 || c.HistoryError() != "" {
		t.Fatal(rows, c.HistoryError())
	}
}
