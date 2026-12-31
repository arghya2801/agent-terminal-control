package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestSecrets(t *testing.T) {
	a := NewApp(t.TempDir())
	const project, value = `C:\work\app`, "tok-123\nline two"
	if _, e := a.SecretGive(project, "TOKEN", "", false); e == nil {
		t.Fatal("gave a secret nobody entered")
	}
	if _, e := a.SecretGive(project, `..\TOKEN`, value, false); e == nil {
		t.Fatal("a name left the folder")
	}
	once, e := a.SecretGive(project, "TOKEN", value, false)
	if e != nil {
		t.Fatal(e)
	}
	if b, _ := os.ReadFile(once); string(b) != value {
		t.Fatalf("file holds %q", b)
	}
	if list, _ := a.SecretList(); len(list) != 0 {
		t.Fatal("kept without being asked to")
	}

	// Only this user is on the file's list, and nothing comes from the folders above.
	sd, e := windows.GetNamedSecurityInfo(once, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if e != nil {
		t.Fatal(e)
	}
	user, _ := windows.GetCurrentProcessToken().GetTokenUser()
	// SDDL writes some accounts as an alias, such as LA.
	want, _ := windows.SecurityDescriptorFromString("D:(A;;FA;;;" + user.User.Sid.String() + ")")
	_, who, _ := strings.Cut(want.String(), ";;;")
	if s := sd.String(); strings.Count(s, "(") != 1 || !strings.HasSuffix(s, ";"+who) {
		t.Fatalf("access: %s", s)
	}

	if _, e := a.SecretGive(project, "TOKEN", value, true); e != nil {
		t.Fatal(e)
	}
	if raw, _ := os.ReadFile(filepath.Join(a.config, "secrets.dat")); len(raw) == 0 || strings.Contains(string(raw), "tok-123") {
		t.Fatal("secrets.dat is missing or not encrypted")
	}
	if list, _ := a.SecretList(); len(list) != 1 || list[0].Value != "" || list[0].Name != "TOKEN" {
		t.Fatalf("list = %+v", list)
	}
	again, e := a.SecretGive(`c:\WORK\app`, "TOKEN", "", false)
	if b, _ := os.ReadFile(again); e != nil || string(b) != value {
		t.Fatalf("kept value: %q, %v", b, e)
	}
	if again != once {
		t.Fatal("the path changed")
	}
	if e := a.SecretSave(project, "TOKEN", "new"); e != nil {
		t.Fatal(e)
	}
	if b, _ := os.ReadFile(once); string(b) != "new" {
		t.Fatalf("the agent's file still holds %q", b)
	}
	fresh, e := a.SecretGive(project, "OTHER", value, false)
	if e != nil {
		t.Fatal(e)
	}
	if _, e := a.SecretGive(`C:\work\other`, "TOKEN", "", false); e == nil {
		t.Fatal("another project got the secret")
	}

	old := time.Now().Add(-secretLife - time.Minute)
	if e := os.Chtimes(once, old, old); e != nil {
		t.Fatal(e)
	}
	ctx, stop := context.WithCancel(context.Background())
	stop()
	a.ctx = ctx
	a.sweepSecrets()
	if _, e := os.Stat(once); !os.IsNotExist(e) {
		t.Fatal("an old file stayed")
	}
	if _, e := os.Stat(fresh); e != nil {
		t.Fatal("a new file went")
	}
	a.dropSecrets()
	if files, _ := os.ReadDir(a.secretDir()); len(files) != 0 {
		t.Fatalf("%d files left after quitting", len(files))
	}
	if e := a.SecretRemove(project, "TOKEN"); e != nil {
		t.Fatal(e)
	}
	if list, _ := a.SecretList(); len(list) != 0 {
		t.Fatal("not removed")
	}
}
