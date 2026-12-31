package main

import (
	"log/slog"
	"runtime"
	"sync"

	"atc/internal/pty"
	"golang.org/x/sys/windows"
)

const (
	esSystemRequired = 0x00000001
	esContinuous     = 0x80000000
)

var setExecutionState = windows.NewLazySystemDLL("kernel32.dll").NewProc("SetThreadExecutionState")

// awake sets the state from one goroutine on one OS thread, which the flag belongs to. Each
// call answers with the state before it.
var awake = sync.OnceValue(func() func(on bool) uint32 {
	var mu sync.Mutex
	in, out := make(chan uint32), make(chan uint32)
	go func() {
		runtime.LockOSThread()
		for state := range in {
			was, _, _ := setExecutionState.Call(uintptr(state))
			out <- uint32(was)
		}
	}()
	return func(on bool) uint32 {
		mu.Lock()
		defer mu.Unlock()
		state := uint32(esContinuous)
		if on {
			state |= esSystemRequired
		}
		in <- state
		return <-out
	}
})

// KeepAwake stops Windows going to sleep by itself, until it is called with false or ATC
// exits. The screen may still turn off.
func (a *App) KeepAwake(on bool) {
	// The state before is 0 when Windows refused.
	slog.Info("keep Windows awake", "on", on, "before", awake()(on))
}

// ServesPort reports whether a program that process pid started listens on a port.
func (a *App) ServesPort(pid int) bool { return pid > 0 && pty.Serves(uint32(pid)) }
