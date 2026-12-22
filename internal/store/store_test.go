package store

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/OmkarLande/veronica/internal/secure"
)

// The global git token must survive a restart and never be written in clear.
func TestGitTokenPersistsEncrypted(t *testing.T) {
	dir, keys := t.TempDir(), secure.NewKeys(make([]byte, 32))
	st, err := Open(dir, keys)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.UpdateSettings(func(s *Settings) { s.GitToken = "github_pat_secret123" }); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "github_pat_secret123") {
		t.Fatal("global git token written in clear text")
	}
	again, err := Open(dir, keys)
	if err != nil {
		t.Fatal(err)
	}
	if got := again.Settings().GitToken; got != "github_pat_secret123" {
		t.Fatalf("token after reopen = %q", got)
	}
}

// The dashboard calls .length / .some on this list, so an empty store must
// serialize it as [] and never null.
func TestDeploymentsEmptyIsNotNull(t *testing.T) {
	st, err := Open(t.TempDir(), secure.NewKeys(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(st.Deployments("some-project", 25))
	if string(b) != "[]" {
		t.Fatalf("Deployments = %s, want []", b)
	}
}

// A deployment cut off by a restart must come back closed, stage included, and stay closed.
func TestInterruptedDeploymentIsClosedOnOpen(t *testing.T) {
	dir, keys := t.TempDir(), secure.NewKeys(make([]byte, 32))
	st, _ := Open(dir, keys)
	_ = st.AddDeployment(&Deployment{ID: "a", ProjectID: "p", Status: "running", Stages: []Stage{{Name: "build", Status: "running"}}})
	_ = st.AddDeployment(&Deployment{ID: "b", ProjectID: "p", Status: "failed", Stages: []Stage{{Name: "build", Status: "running"}}}) // left by an older version
	st, _ = Open(dir, keys)
	for _, id := range []string{"a", "b"} {
		d, _ := st.Deployment(id)
		if d.Status != "failed" || d.FinishedAt.IsZero() || d.Stages[0].Status != "failed" || d.Stages[0].Finished.IsZero() {
			t.Fatalf("%s not closed: %+v", id, d)
		}
	}
}

// A project's own notification channels are deleted with it, global ones stay, and the
// project's notification settings survive a restart.
func TestProjectOwnedChannels(t *testing.T) {
	dir, keys := t.TempDir(), secure.NewKeys(make([]byte, 32))
	st, _ := Open(dir, keys)
	_ = st.AddAccount(Account{ID: "g1", Kind: "notify", Name: "ops", Type: "discord"}, "u_1")
	_ = st.AddAccount(Account{ID: "p1c", Kind: "notify", Name: "libs", Type: "discord", Project: "p1"}, "u_1")
	p := Project{ID: "p1", Name: "lib", Notify: ProjectNotify{Events: map[string]bool{"deploy_ok": true}, Template: "{{title}}"}}
	if err := st.AddProject(p, "u_1"); err != nil {
		t.Fatal(err)
	}
	again, _ := Open(dir, keys)
	got, err := again.Project("p1")
	if err != nil || got.Notify.Template != "{{title}}" || !got.Notify.Events["deploy_ok"] {
		t.Fatalf("after reopen: %+v, %v", got.Notify, err)
	}
	if err := again.DeleteProject("p1"); err != nil {
		t.Fatal(err)
	}
	var left []string
	for _, a := range again.Accounts("notify") {
		left = append(left, a.ID)
	}
	if len(left) != 1 || left[0] != "g1" {
		t.Fatalf("channels after project delete = %v, want [g1]", left)
	}
}
