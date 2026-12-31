package main

import (
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"atc/internal/core"
	"golang.org/x/sys/windows"
)

// secretLife is how long a file handed to an agent stays.
const secretLife = 24 * time.Hour

var secretName = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$`)

func (a *App) secretDir() string { return filepath.Join(a.config, "secrets") }

func isSecret(project, name string) func(core.Secret) bool {
	return func(s core.Secret) bool { return strings.EqualFold(s.Project, project) && s.Name == name }
}

// SecretList returns the kept secrets without their values, which never go to the page.
func (a *App) SecretList() ([]core.Secret, error) {
	list, e := core.LoadSecrets(a.config)
	for i := range list {
		list[i].Value = ""
	}
	return list, e
}

// SecretSave keeps a secret for a project, encrypted for this Windows user.
func (a *App) SecretSave(project, name, value string) error {
	if !secretName.MatchString(name) || project == "" || value == "" {
		return fmt.Errorf("a secret needs a project, a value and a name of letters, digits, _ . and -")
	}
	if e := a.changeSecrets(project, name, &core.Secret{Project: project, Name: name, Value: value}); e != nil {
		return e
	}
	// An agent that has the file reads the new value from it.
	_, e := a.rewriteSecret(project, name, value)
	return e
}

func (a *App) SecretRemove(project, name string) error { return a.changeSecrets(project, name, nil) }

func (a *App) changeSecrets(project, name string, to *core.Secret) error {
	a.diskMu.Lock()
	defer a.diskMu.Unlock()
	slog.Info("kept secret changed", "name", name, "project", project, "removed", to == nil)
	list, e := core.LoadSecrets(a.config)
	if e != nil {
		return e
	}
	list = slices.DeleteFunc(list, isSecret(project, name))
	if to != nil {
		list = append(list, *to)
	}
	return core.SaveSecrets(a.config, list)
}

func secretKey(project, name string) string { return strings.ToLower(project) + "\n" + name }

// rewriteSecret puts value in the file this run already handed out, or returns "" without one.
func (a *App) rewriteSecret(project, name, value string) (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	path := a.secretFiles[secretKey(project, name)]
	if _, e := os.Stat(path); e != nil {
		return "", nil
	}
	return path, os.WriteFile(path, []byte(value), 0600)
}

// SecretGive writes a secret to a file only this Windows user can read and returns its path,
// the same one each time. An empty value takes the one kept for the project.
func (a *App) SecretGive(project, name, value string, keep bool) (string, error) {
	if !secretName.MatchString(name) {
		return "", fmt.Errorf("not a secret's name: %q", name)
	}
	if value == "" {
		list, e := core.LoadSecrets(a.config)
		if e != nil {
			return "", e
		}
		i := slices.IndexFunc(list, isSecret(project, name))
		if i < 0 {
			return "", fmt.Errorf("no value is kept for %s", name)
		}
		value = list[i].Value
	} else if keep {
		if e := a.SecretSave(project, name, value); e != nil {
			return "", e
		}
	}
	if path, e := a.rewriteSecret(project, name, value); path != "" {
		return path, e
	}
	dir := a.secretDir()
	if e := privateDir(dir); e != nil {
		return "", e
	}
	f, e := os.CreateTemp(dir, name+"-*.txt")
	if e != nil {
		return "", e
	}
	a.mu.Lock()
	if a.secretFiles == nil {
		a.secretFiles = map[string]string{}
	}
	a.secretFiles[secretKey(project, name)] = f.Name()
	a.mu.Unlock()
	slog.Info("secret handed to an agent", "name", name, "project", project)
	_, e = f.WriteString(value)
	if c := f.Close(); e == nil {
		e = c
	}
	return f.Name(), e
}

// privateDir makes dir readable by this Windows user alone; files in it inherit that.
func privateDir(dir string) error {
	if e := os.MkdirAll(dir, 0700); e != nil {
		return e
	}
	user, e := windows.GetCurrentProcessToken().GetTokenUser()
	if e != nil {
		return e
	}
	sd, e := windows.SecurityDescriptorFromString("D:P(A;OICI;FA;;;" + user.User.Sid.String() + ")")
	if e != nil {
		return e
	}
	acl, _, e := sd.DACL()
	if e != nil {
		return e
	}
	return windows.SetNamedSecurityInfo(dir, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, acl, nil)
}

// sweepSecrets deletes files past their day, now and every hour. A crash can leave some,
// and another copy of ATC may still use the newer ones.
func (a *App) sweepSecrets() {
	for {
		files, _ := os.ReadDir(a.secretDir())
		for _, f := range files {
			if info, e := f.Info(); e == nil && time.Since(info.ModTime()) > secretLife {
				if e := os.Remove(filepath.Join(a.secretDir(), f.Name())); e != nil {
					slog.Error("old secret file not deleted", "file", f.Name(), "error", e)
				}
			}
		}
		select {
		case <-a.ctx.Done():
			return
		case <-time.After(time.Hour):
		}
	}
}

// dropSecrets deletes the files this run handed out.
func (a *App) dropSecrets() {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, f := range a.secretFiles {
		if e := os.Remove(f); e != nil && !os.IsNotExist(e) {
			slog.Error("secret file not deleted", "file", filepath.Base(f), "error", e)
		}
	}
	a.secretFiles = nil
}
