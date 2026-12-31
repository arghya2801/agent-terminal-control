package main

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	adminCommandMax = 8000 // characters; encoded, it must fit a command line of 32767
	adminOutputMax  = 30000
	adminWait       = 10 * time.Minute
)

// adminScript runs one command and sends what it prints down a pipe. The window shows the
// output too. Modules come from the folders only administrators can write.
const adminScript = `$ProgressPreference = 'SilentlyContinue'
$Host.UI.RawUI.WindowTitle = 'ATC: administrator command'
$env:PSModulePath = "$PSHOME\Modules;$env:ProgramFiles\WindowsPowerShell\Modules"
$pipe = [IO.Pipes.NamedPipeClientStream]::new('.', '%s', 'Out')
$pipe.Connect(10000)
$out = [IO.StreamWriter]::new($pipe, [Text.UTF8Encoding]::new($false))
$out.AutoFlush = $true
$global:LASTEXITCODE = 0
$code = 0
try {
  Set-Location -LiteralPath '%s' -ErrorAction Stop
  & ([scriptblock]::Create('%s')) 2>&1 | Out-String -Stream -Width 200 | ForEach-Object { $out.WriteLine($_); [Console]::WriteLine($_) }
  $code = $global:LASTEXITCODE
} catch { $out.WriteLine(($_ | Out-String)); $code = 1 }
exit $code
`

// RunAsAdmin runs one PowerShell command as administrator after Windows' own prompt and
// returns what it printed. ATC itself stays as it is. The page has asked the user first.
func (a *App) RunAsAdmin(command, cwd string) (string, error) {
	slog.Info("administrator command asked for", "characters", len(command), "cwd", cwd)
	start := time.Now()
	out, e := runElevated("runas", command, cwd, adminWait)
	result, _, _ := strings.Cut(out, "\n")
	slog.Info("administrator command ended", "took", time.Since(start).Round(time.Millisecond), "result", result, "error", e)
	return out, e
}

// runElevated passes the command on the command line and reads the output from a pipe: a
// script or output file could be swapped by any program of this user before Windows asks.
func runElevated(verb, command, cwd string, wait time.Duration) (string, error) {
	if n := len(utf16.Encode([]rune(command))); n == 0 || n > adminCommandMax {
		return "", fmt.Errorf("the command must have 1 to %d characters", adminCommandMax)
	}
	quote := func(s string) string {
		// PowerShell takes the curly single quotes as quotes too.
		return strings.NewReplacer("'", "''", "‘", "‘‘", "’", "’’", "‚", "‚‚", "‛", "‛‛").Replace(s)
	}
	name := "atc-admin-" + rand.Text()
	system, e := windows.GetSystemDirectory()
	if e != nil {
		return "", e
	}
	path := `\\.\pipe\` + name
	pipe, e := windows.CreateNamedPipe(windows.StringToUTF16Ptr(path),
		windows.PIPE_ACCESS_INBOUND|windows.FILE_FLAG_FIRST_PIPE_INSTANCE,
		windows.PIPE_TYPE_BYTE|windows.PIPE_REJECT_REMOTE_CLIENTS, 1, 0, 1<<16, 0, nil)
	if e != nil {
		return "", e
	}
	script := utf16.Encode([]rune(fmt.Sprintf(adminScript, name, quote(cwd), quote(command))))
	raw := make([]byte, 0, len(script)*2)
	for _, c := range script {
		raw = binary.LittleEndian.AppendUint16(raw, c)
	}
	process, e := shellExecute(verb, filepath.Join(system, `WindowsPowerShell\v1.0\powershell.exe`),
		"-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand "+base64.StdEncoding.EncodeToString(raw))
	if e != nil {
		windows.CloseHandle(pipe)
		if errors.Is(e, windows.ERROR_CANCELLED) {
			return "", errors.New("the Windows administrator prompt was cancelled, so the command did not run")
		}
		return "", e
	}
	defer windows.CloseHandle(process)

	read := make(chan []byte, 1)
	go func() {
		f := os.NewFile(uintptr(pipe), path)
		defer f.Close()
		if e := windows.ConnectNamedPipe(pipe, nil); e != nil && !errors.Is(e, windows.ERROR_PIPE_CONNECTED) {
			read <- nil
			return
		}
		var tail bytes.Buffer
		cut := false
		buf := make([]byte, 32<<10)
		for {
			n, e := f.Read(buf)
			tail.Write(buf[:n])
			if extra := tail.Len() - adminOutputMax; extra > 0 {
				tail.Next(extra)
				cut = true
			}
			if e != nil {
				break
			}
		}
		out := bytes.ToValidUTF8(tail.Bytes(), nil)
		if cut {
			out = append([]byte("[start of the output left out]\n"), out...)
		}
		read <- out
	}()
	if state, _ := windows.WaitForSingleObject(process, uint32(wait.Milliseconds())); state != windows.WAIT_OBJECT_0 {
		return "", fmt.Errorf("still running after %v. ATC cannot stop an administrator command; the user can close its window", wait)
	}
	// It ended before it opened the pipe, and the reader still waits for someone to.
	if f, e := os.OpenFile(path, os.O_WRONLY, 0); e == nil {
		f.Close()
	}
	out := <-read
	var code uint32
	if e := windows.GetExitCodeProcess(process, &code); e != nil {
		return "", e
	}
	text := strings.TrimSpace(strings.ReplaceAll(string(out), "\r\n", "\n"))
	if text == "" {
		text = "(no output)"
	}
	return fmt.Sprintf("Exit code %d\n%s", code, text), nil
}

var shellExecuteEx = windows.NewLazySystemDLL("shell32.dll").NewProc("ShellExecuteExW")

// shellExecute starts exe in a minimised window and returns its process. With the verb
// runas it waits for the user to answer the Windows prompt.
func shellExecute(verb, exe, args string) (windows.Handle, error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if e := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED|windows.COINIT_DISABLE_OLE1DDE); e == nil || e == windows.Errno(windows.S_FALSE) {
		defer windows.CoUninitialize()
	}
	const noCloseProcess, noAsync, noUI, minimised = 0x40, 0x100, 0x400, 7
	info := struct {
		size          uint32
		mask          uint32
		hwnd          windows.HWND
		verb          *uint16
		file          *uint16
		args          *uint16
		dir           *uint16
		show          int32
		app           windows.Handle
		idList        uintptr
		class         *uint16
		key           windows.Handle
		hotKey        uint32
		iconOrMonitor windows.Handle
		process       windows.Handle
	}{
		mask: noCloseProcess | noAsync | noUI, hwnd: windows.GetForegroundWindow(),
		verb: windows.StringToUTF16Ptr(verb), file: windows.StringToUTF16Ptr(exe), args: windows.StringToUTF16Ptr(args), show: minimised,
	}
	info.size = uint32(unsafe.Sizeof(info))
	if ok, _, e := shellExecuteEx.Call(uintptr(unsafe.Pointer(&info))); ok == 0 {
		return 0, e
	}
	if info.process == 0 {
		return 0, errors.New("Windows started no process")
	}
	return info.process, nil
}
