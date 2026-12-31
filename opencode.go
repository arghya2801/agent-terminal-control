package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/url"
	"os/exec"
	"strconv"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"atc/internal/core"
	"atc/internal/pty"
	"golang.org/x/sys/windows"
)

// openCode ends OpenCode's background server, which would stay up on its own at about 160 MB,
// once ATC has used it and no program is connected to it any more.
type openCode struct {
	mu       sync.Mutex // held while the server stops, so a tab that opens then waits for it
	watching bool
	used     time.Time
	chats    sync.Map // the ids of open chats, which join the server again when they wake
}

const (
	openCodeCheck = 5 * time.Second
	openCodeIdle  = 3                // checks in a row without a connection
	openCodeGrace = 30 * time.Second // a tab just opened may still be starting it
)

// use notes that a tab is about to need the server.
func (o *openCode) use(a *App) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.used = time.Now()
	if !o.watching && a.ctx != nil {
		o.watching = true
		go o.watch(a)
	}
}

func (o *openCode) watch(a *App) {
	for idle, more := 0, true; more; {
		select {
		case <-a.ctx.Done():
			return
		case <-time.After(openCodeCheck):
		}
		idle, more = o.check(a, idle)
	}
}

// check counts the checks without a connection, and reports whether to go on.
func (o *openCode) check(a *App, idle int) (int, bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	fresh := time.Since(o.used) < openCodeGrace
	s := core.OpenCodeRunning()
	if s == nil {
		// Open chats join the server again when it is back.
		o.chats.Range(func(_, _ any) bool { fresh = true; return false })
		o.watching = fresh
		return 0, fresh
	}
	if fresh || !openCodeUnused(s) {
		return 0, true
	}
	if idle+1 < openCodeIdle {
		return idle + 1, true
	}
	// Tabs wait for the lock, so a stop that hangs must not hold it.
	ctx, cancel := context.WithTimeout(a.ctx, 10*time.Second)
	defer cancel()
	if cmd := openCodeStop(ctx, a); cmd != nil {
		_ = cmd.Run()
	}
	return 0, true
}

// quit stops the server as ATC closes, without making it wait. The tabs' own connections
// have just been closed.
func (o *openCode) quit(a *App) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if !o.watching {
		return
	}
	for range 10 {
		s := core.OpenCodeRunning()
		if s == nil {
			return
		}
		if openCodeUnused(s) {
			if cmd := openCodeStop(context.Background(), a); cmd != nil {
				_ = cmd.Start()
			}
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// openCodeUnused reports whether nothing needs the server: no program is connected to it, it
// serves this computer only, no automation waits to run in it, and no turn runs: one can go on
// after the program that started it has closed.
func openCodeUnused(s *core.OpenCodeService) bool {
	u, e := url.Parse(s.URL)
	if e != nil || u.Hostname() != "127.0.0.1" {
		return false
	}
	port, _ := strconv.Atoi(u.Port())
	connected, e := connectedTo(uint16(port), s.PID)
	return e == nil && !connected && !core.OpenCodeScheduled() && !openCodeActive(s)
}

// openCodeActive reports whether a turn runs in the server, also when it can't tell.
func openCodeActive(s *core.OpenCodeService) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	r, e := http.NewRequestWithContext(ctx, "GET", s.URL+"/api/session/active", nil)
	if e != nil {
		return true
	}
	r.Close = true
	r.SetBasicAuth("opencode", s.Password)
	res, e := http.DefaultClient.Do(r)
	if e != nil {
		return true
	}
	defer res.Body.Close()
	var active struct{ Data map[string]any }
	return res.StatusCode != http.StatusOK || json.NewDecoder(res.Body).Decode(&active) != nil || active.Data == nil || len(active.Data) > 0
}

// openCodeStop is the command that stops the server.
func openCodeStop(ctx context.Context, a *App) *exec.Cmd {
	exe, e := agentExe("opencode", core.Str(core.Obj(a.getSettings()["opencode"])["command"]))
	if e != nil {
		return nil
	}
	cmd := exec.CommandContext(ctx, exe, "service", "stop")
	cmd.Env = pty.ChildEnv()
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	return cmd
}

var tcpTable = windows.NewLazySystemDLL("iphlpapi.dll").NewProc("GetExtendedTcpTable")

// connectedTo reports whether a process other than owner has a connection to a local port.
func connectedTo(port uint16, owner uint32) (bool, error) {
	const ownerPID, established, row = 5, 5, 24
	size := uint32(64 << 10)
	for {
		buf := make([]byte, size)
		code, _, _ := tcpTable.Call(uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)), 0, windows.AF_INET, ownerPID, 0)
		if windows.Errno(code) == windows.ERROR_INSUFFICIENT_BUFFER {
			continue
		}
		if code != 0 {
			return false, windows.Errno(code)
		}
		for i := range int(binary.LittleEndian.Uint32(buf)) {
			r := buf[4+i*row:]
			if binary.LittleEndian.Uint32(r) == established && r[12] == 127 && binary.BigEndian.Uint16(r[16:]) == port && binary.LittleEndian.Uint32(r[20:]) != owner {
				return true, nil
			}
		}
		return false, nil
	}
}
