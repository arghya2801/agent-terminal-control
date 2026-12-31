package main

import (
	"context"
	"encoding/json"
	"log/slog"
	"os/exec"
	"path/filepath"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Machine is how busy this computer is, for the sidebar beside the chat (#361).
type Machine struct {
	// Percent since the last call; 0 on the first.
	CPU         float64 `json:"cpu"`
	MemoryUsed  uint64  `json:"memoryUsed"`
	MemoryTotal uint64  `json:"memoryTotal"`
	// The drive that holds the folder asked about.
	Drive     string `json:"drive"`
	DiskUsed  uint64 `json:"diskUsed"`
	DiskTotal uint64 `json:"diskTotal"`
}

var (
	kernel32             = windows.NewLazySystemDLL("kernel32.dll")
	getSystemTimes       = kernel32.NewProc("GetSystemTimes")
	globalMemoryStatusEx = kernel32.NewProc("GlobalMemoryStatusEx")

	cpuMu             sync.Mutex
	cpuIdle, cpuTotal uint64
)

// memoryStatus is Windows' MEMORYSTATUSEX. The page figures count RAM and the page file.
type memoryStatus struct {
	length, load                                                                            uint32
	totalPhys, availPhys, totalPage, availPage, totalVirtual, availVirtual, availExtVirtual uint64
}

func memoryNow() (memoryStatus, bool) {
	mem := memoryStatus{}
	mem.length = uint32(unsafe.Sizeof(mem))
	ok, _, _ := globalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&mem)))
	return mem, ok != 0
}

func (a *App) Machine(dir string) Machine {
	m := Machine{}
	var idle, kernel, user windows.Filetime
	if ok, _, _ := getSystemTimes.Call(uintptr(unsafe.Pointer(&idle)), uintptr(unsafe.Pointer(&kernel)), uintptr(unsafe.Pointer(&user))); ok != 0 {
		ticks := func(f windows.Filetime) uint64 { return uint64(f.HighDateTime)<<32 | uint64(f.LowDateTime) }
		// Kernel time includes idle time.
		i, total := ticks(idle), ticks(kernel)+ticks(user)
		cpuMu.Lock()
		if cpuTotal > 0 && total > cpuTotal {
			m.CPU = max(0, 100*(1-float64(i-cpuIdle)/float64(total-cpuTotal)))
		}
		cpuIdle, cpuTotal = i, total
		cpuMu.Unlock()
	}
	if mem, ok := memoryNow(); ok {
		m.MemoryTotal, m.MemoryUsed = mem.totalPhys, mem.totalPhys-mem.availPhys
	}
	if drive := filepath.VolumeName(dir); len(drive) == 2 {
		root, _ := windows.UTF16PtrFromString(drive + `\`)
		var free, total, allFree uint64
		if windows.GetDiskFreeSpaceEx(root, &free, &total, &allFree) == nil {
			m.Drive, m.DiskTotal, m.DiskUsed = drive, total, total-allFree
		}
	}
	return m
}

// PullRequest is the pull request of dir's branch, as the GitHub CLI reports it.
type PullRequest struct {
	Number  int    `json:"number"`
	Title   string `json:"title"`
	URL     string `json:"url"`
	State   string `json:"state"`
	IsDraft bool   `json:"isDraft"`
	Base    string `json:"baseRefName"`
	Passed  int    `json:"passed"`
	Failed  int    `json:"failed"`
	Pending int    `json:"pending"`
}

// PullRequest is null without the GitHub CLI, a GitHub repo, a login or a pull request:
// there is nothing to show for any of them.
func (a *App) PullRequest(dir string) *PullRequest {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "gh", "pr", "view", "--json", "number,title,url,state,isDraft,baseRefName,statusCheckRollup")
	cmd.Dir = dir
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	out, e := cmd.Output()
	if e != nil {
		if ctx.Err() != nil {
			slog.Warn("gh pr view gave no answer in 20 s", "dir", dir)
		}
		return nil
	}
	return readPullRequest(out)
}

func readPullRequest(out []byte) *PullRequest {
	v := struct {
		PullRequest
		Checks []struct{ Status, Conclusion, State string } `json:"statusCheckRollup"`
	}{}
	if json.Unmarshal(out, &v) != nil || v.Number == 0 || !validURL(v.URL) {
		return nil
	}
	for _, c := range v.Checks {
		// A check run has a status and a conclusion; a commit status only a state.
		result := c.Conclusion + c.State
		switch {
		case c.Status != "" && c.Status != "COMPLETED", result == "PENDING", result == "EXPECTED":
			v.Pending++
		case result == "SUCCESS", result == "NEUTRAL", result == "SKIPPED":
			v.Passed++
		default:
			v.Failed++
		}
	}
	return &v.PullRequest
}
