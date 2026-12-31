package core

import (
	"errors"
	"fmt"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Windows' own SQLite, so reading a database adds nothing to the build.
var (
	sqlite         = windows.NewLazySystemDLL("winsqlite3.dll")
	sqliteOpen     = sqlite.NewProc("sqlite3_open_v2")
	sqliteClose    = sqlite.NewProc("sqlite3_close_v2")
	sqliteTimeout  = sqlite.NewProc("sqlite3_busy_timeout")
	sqliteErrmsg   = sqlite.NewProc("sqlite3_errmsg")
	sqlitePrepare  = sqlite.NewProc("sqlite3_prepare_v2")
	sqliteBind     = sqlite.NewProc("sqlite3_bind_text")
	sqliteStep     = sqlite.NewProc("sqlite3_step")
	sqliteColumns  = sqlite.NewProc("sqlite3_column_count")
	sqliteText     = sqlite.NewProc("sqlite3_column_text")
	sqliteBytes    = sqlite.NewProc("sqlite3_column_bytes")
	sqliteFinalize = sqlite.NewProc("sqlite3_finalize")
)

// readDB runs a query on a database it opens read-only, and hands each row to row as text;
// NULL is "". The program that owns the database may be writing to it.
func readDB(path, sql string, args []string, row func([]string)) error {
	if e := sqlite.Load(); e != nil {
		return e
	}
	name, e := windows.BytePtrFromString(path)
	if e != nil {
		return e
	}
	text, e := windows.BytePtrFromString(sql)
	if e != nil {
		return e
	}
	const readOnly, rowReady, done = 1, 100, 101
	var db, stmt uintptr
	fail := func(code uintptr) error {
		msg, _, _ := sqliteErrmsg.Call(db)
		return fmt.Errorf("sqlite %d: %s", int32(code), cString(msg))
	}
	code, _, _ := sqliteOpen.Call(uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(&db)), readOnly, 0)
	defer func() { sqliteClose.Call(db) }()
	if code != 0 {
		return fail(code)
	}
	sqliteTimeout.Call(db, 1000)
	if code, _, _ = sqlitePrepare.Call(db, uintptr(unsafe.Pointer(text)), ^uintptr(0), uintptr(unsafe.Pointer(&stmt)), 0); code != 0 {
		return fail(code)
	}
	defer func() { sqliteFinalize.Call(stmt) }()
	for i, a := range args {
		b, e := windows.BytePtrFromString(a)
		if e != nil {
			return errors.New("the text holds a null character")
		}
		// The last argument has SQLite keep its own copy.
		if code, _, _ = sqliteBind.Call(stmt, uintptr(i+1), uintptr(unsafe.Pointer(b)), uintptr(len(a)), ^uintptr(0)); code != 0 {
			return fail(code)
		}
	}
	n, _, _ := sqliteColumns.Call(stmt)
	for {
		switch code, _, _ = sqliteStep.Call(stmt); code {
		case rowReady:
			cells := make([]string, n)
			for i := range cells {
				p, _, _ := sqliteText.Call(stmt, uintptr(i))
				size, _, _ := sqliteBytes.Call(stmt, uintptr(i))
				if p != 0 && size > 0 {
					cells[i] = string(unsafe.Slice(pointer(p), size))
				}
			}
			row(cells)
		case done:
			return nil
		default:
			return fail(code)
		}
	}
}

// pointer is an address SQLite returned. Its memory is not Go's, so the collector never moves it.
func pointer(p uintptr) *byte { return *(**byte)(unsafe.Pointer(&p)) }

func cString(p uintptr) string {
	if p == 0 {
		return ""
	}
	return windows.BytePtrToString(pointer(p))
}
