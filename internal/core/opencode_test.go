package core

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// writeDB makes a database the way OpenCode does, in WAL mode, and leaves it open.
func writeDB(t *testing.T, path, sql string) func(string) {
	t.Helper()
	_ = os.MkdirAll(filepath.Dir(path), 0700)
	name, _ := windows.BytePtrFromString(path)
	text, _ := windows.BytePtrFromString(sql)
	var db uintptr
	sqliteOpen.Call(uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(&db)), 6, 0)
	t.Cleanup(func() { sqliteClose.Call(db) })
	exec := func(text *byte) {
		if code, _, _ := sqlite.NewProc("sqlite3_exec").Call(db, uintptr(unsafe.Pointer(text)), 0, 0, 0); code != 0 {
			msg, _, _ := sqliteErrmsg.Call(db)
			t.Fatal(cString(msg))
		}
	}
	exec(text)
	return func(sql string) {
		text, _ := windows.BytePtrFromString(sql)
		exec(text)
	}
}

const openCodeFixture = `PRAGMA journal_mode = WAL;
CREATE TABLE session_v2 (id text, parent_id text, directory text, title text, time_created integer, time_updated integer, time_busy integer, time_idle integer, idle_outcome text, time_archived integer, model text, revert text);
CREATE TABLE session_message (id text, session_id text, type text, seq integer, time_created integer, data text);
CREATE TABLE session_part (message_id text, session_id text, ordinal integer, type text, time_created integer, data text);
INSERT INTO session_v2 VALUES ('ses_a', NULL, 'C:/work/app', 'Fix the parser', 1000, 5000, 2000, 3000, 'succeeded', NULL, '{"providerID":"zen","id":"big"}', NULL), ('ses_kid', 'ses_a', 'C:/work/app', 'look around', 2000, 3000, 2000, 2500, 'succeeded', NULL, NULL, NULL),
 ('ses_b', NULL, 'C:/work/app', NULL, 1000, 6000, NULL, NULL, NULL, NULL, NULL, NULL), ('ses_old', NULL, 'C:/work/app', 'Archived', 1, 2, NULL, NULL, NULL, 9, NULL, NULL);
INSERT INTO session_message VALUES ('m1', 'ses_a', 'user', 1, 1000, '{"text":"why does it fail on 100% of ünïcode"}'),
 ('m2', 'ses_a', 'assistant', 2, 1100, '{"model":{"providerID":"zen","id":"big"},"cost":0.5,"tokens":{"input":10,"output":5,"reasoning":1,"cache":{"read":3,"write":2}}}'),
 ('c1', 'ses_a', 'compaction', 3, 1200, '{"cost":0.5,"tokens":{"input":4,"output":1,"reasoning":0,"cache":{"read":0,"write":0}}}'),
 ('m0', 'ses_a', 'assistant', 0, 900, '{"model":{"providerID":"zen","id":"big"},"cost":9,"tokens":{"input":9,"output":9,"reasoning":0,"cache":{"read":0,"write":0}}}'),
 ('k1', 'ses_kid', 'assistant', 1, 2100, '{"model":{"providerID":"zen","id":"big"},"cost":0.25,"tokens":{"input":1,"output":1,"reasoning":0,"cache":{"read":0,"write":0}}}'),
 ('m3', 'ses_b', 'user', 1, 1000, '{"text":"second one"}');
INSERT INTO session_part VALUES ('m2', 'ses_a', 0, 'text', 1100, '{"type":"text","text":"It splits bytes."}'), ('m2', 'ses_a', 1, 'tool', 1100, '{"type":"tool","name":"read"}');`

func TestOpenCodeDatabase(t *testing.T) {
	data := t.TempDir()
	t.Setenv("XDG_DATA_HOME", data)
	t.Setenv("XDG_STATE_HOME", data)
	t.Setenv("OPENCODE_DB", "")
	if got, e := openCodeSessions(); got != nil || e != nil {
		t.Fatalf("without a database: %v", got)
	}
	write := writeDB(t, openCodeDB(), openCodeFixture)

	list, _ := openCodeSessions()
	if len(list) != 2 || list[0]["label"] != "Fix the parser" || list[0]["activity"] != "idle" || list[0]["cwd"] != `C:\work\app` || list[1]["label"] != "second one" {
		t.Fatalf("sessions: %v", list)
	}
	if id, ok := OpenCodeFile(Str(list[0]["file"])); !ok || id != "ses_a" {
		t.Fatalf("file: %v", list[0]["file"])
	}
	if _, ok := OpenCodeFile(openCodeDB() + "#x' OR 1"); ok {
		t.Fatal("took a bad id")
	}

	var turns []string
	if e := OpenCodeTurns("ses_a", 10, func(role, text string) { turns = append(turns, role+":"+text) }); e != nil {
		t.Fatal(e)
	}
	if got := strings.Join(turns, "|"); got != "user:why does it fail on 100% of ünïcode|assistant:It splits bytes.|tool:read" {
		t.Fatalf("turns: %s", got)
	}

	if hits := OpenCodeSearch("SPLITS"); len(hits) != 1 || hits[0].ID != "ses_a" || hits[0].Role != "assistant" {
		t.Fatalf("search: %v", hits)
	}
	if hits := OpenCodeSearch("100%"); len(hits) != 1 {
		t.Fatalf("search for a wildcard: %v", hits)
	}
	if hits := OpenCodeSearch("1_0%"); len(hits) != 0 {
		t.Fatalf("a wildcard matched: %v", hits)
	}

	// The subagent counts for its parent; the message a fork copied counts for nobody.
	rows := (&Costs{}).openCodeRows()
	if len(rows) != 1 {
		t.Fatalf("rows: %v", rows)
	}
	r := Obj(rows[0])
	if r["sessionId"] != "ses_a" || r["model"] != "zen/big" || number(r["input"]) != 15 || number(r["output"]) != 8 || number(r["totalTokens"]) != 28 || Num(r["costUsd"]) != 1.25 || r["hour"] != "1970-01-01T00" {
		t.Fatalf("row: %v", r)
	}

	write(`UPDATE session_v2 SET revert = '{"messageID":"m2"}' WHERE id = 'ses_a'`)
	turns = nil
	if _ = OpenCodeTurns("ses_a", 10, func(role, text string) { turns = append(turns, role) }); len(turns) != 1 || turns[0] != "user" {
		t.Fatalf("rewound turns: %v", turns)
	}

	stamp := OpenCodeStamp()
	if stamp != OpenCodeStamp() {
		t.Fatal("the stamp changes by itself")
	}
	write("UPDATE session_v2 SET title = 'Renamed' WHERE id = 'ses_a'")
	if list, _ = openCodeSessions(); stamp == OpenCodeStamp() || list[0]["label"] != "Renamed" {
		t.Fatal("missed a write")
	}

	// What a rewind took, a subagent's words and an archived chat's are not found.
	if hits := OpenCodeSearch("splits"); len(hits) != 0 {
		t.Fatalf("found a rewound message: %v", hits)
	}
	write(`INSERT INTO session_message VALUES ('k0', 'ses_kid', 'user', 0, 2000, '{"text":"unicode here"}'), ('o1', 'ses_old', 'user', 1, 1, '{"text":"unicode there"}'),
		('m4', 'ses_b', 'user', 2, 3000, '{"text":"unicode again"}'), ('m5', 'ses_b', 'user', 3, 2000, '{"text":"unicode, sent earlier"}')`)
	if hits := OpenCodeSearch("unicode"); len(hits) != 1 || hits[0].ID != "ses_b" || hits[0].Text != "unicode again" || hits[0].At.UnixMilli() != 3000 {
		t.Fatalf("search: %v", hits)
	}

	// The sidebar keeps the sessions it had while the database can't be read.
	idx, on := &Index{}, Object{"opencode": Object{"enabled": true}, "claude": Object{"homeDir": data}, "codex": Object{"homeDir": data}}
	before := ProjectionKey(idx.Scan(on, false))
	write("ALTER TABLE session_v2 RENAME TO gone")
	if after := ProjectionKey(idx.Scan(on, false)); after != before || idx.OpenCodeError() == nil || !strings.Contains(after, "Renamed") {
		t.Fatalf("lost the sessions: %v %s", idx.OpenCodeError(), after)
	}
}

func TestOpenCodeRunning(t *testing.T) {
	state := t.TempDir()
	t.Setenv("XDG_STATE_HOME", state)
	if OpenCodeRunning() != nil {
		t.Fatal("running without a file")
	}
	file := filepath.Join(state, "opencode", "service.json")
	_ = os.MkdirAll(filepath.Dir(file), 0700)
	_ = os.WriteFile(file, fmt.Appendf(nil, `{"url":"http://127.0.0.1:1","pid":%d}`, os.Getpid()), 0600)
	// Whatever the program is called.
	if s := OpenCodeRunning(); s == nil || s.PID != uint32(os.Getpid()) {
		t.Fatalf("missed it: %v", s)
	}
	old := time.Now().Add(-time.Hour)
	_ = os.Chtimes(file, old, old)
	if OpenCodeRunning() != nil {
		t.Fatal("took a program that got the server's old process id")
	}
}
