package main

import (
	"net"
	"os"
	"testing"
)

func TestKeepAwakeSetsAndClears(t *testing.T) {
	awake()(true)
	if was := awake()(false); was&esSystemRequired == 0 {
		t.Errorf("state while on = %#x, want the system required", was)
	}
	if was := awake()(false); was&esSystemRequired != 0 {
		t.Errorf("state after off = %#x, want it cleared", was)
	}
}

func TestServesPort(t *testing.T) {
	l, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer l.Close()
	a := &App{}
	// This process listens, so the one that started it runs a server; this one started none.
	if !a.ServesPort(os.Getppid()) {
		t.Error("the parent of a listening process should count as serving")
	}
	if a.ServesPort(os.Getpid()) {
		t.Error("a process's own port is not something it started")
	}
}
