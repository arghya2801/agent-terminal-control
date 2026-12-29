package main

import "testing"

func TestMachineReadsThisComputer(t *testing.T) {
	a := &App{}
	a.Machine(`C:\`)
	m := a.Machine(`C:\Windows`)
	if m.MemoryUsed == 0 || m.MemoryUsed > m.MemoryTotal || m.Drive != "C:" || m.DiskUsed == 0 || m.DiskUsed > m.DiskTotal || m.CPU < 0 || m.CPU > 100 {
		t.Fatalf("%+v", m)
	}
	if m := a.Machine(""); m.Drive != "" || m.MemoryTotal == 0 {
		t.Fatalf("%+v", m)
	}
}

func TestReadPullRequestCountsChecks(t *testing.T) {
	p := readPullRequest([]byte(`{"number":7,"title":"t","url":"https://github.com/o/r/pull/7","state":"OPEN","baseRefName":"main","statusCheckRollup":[
		{"__typename":"CheckRun","status":"COMPLETED","conclusion":"SUCCESS"},{"status":"COMPLETED","conclusion":"SKIPPED"},
		{"status":"COMPLETED","conclusion":"FAILURE"},{"status":"IN_PROGRESS","conclusion":""},
		{"__typename":"StatusContext","state":"PENDING"},{"state":"SUCCESS"},{"state":"ERROR"}]}`))
	if p == nil || p.Passed != 3 || p.Failed != 2 || p.Pending != 2 || p.Base != "main" {
		t.Fatalf("%+v", p)
	}
	if readPullRequest([]byte(`{"number":7,"url":"file:///c:/x"}`)) != nil || readPullRequest(nil) != nil {
		t.Fatal("read something that is no pull request")
	}
}
