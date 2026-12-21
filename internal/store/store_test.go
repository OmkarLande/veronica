package store

import (
	"encoding/json"
	"errors"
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

// A notification channel a project sends to can't be removed, and the project's
// settings survive a restart.
func TestProjectNotifyChannelInUse(t *testing.T) {
	dir, keys := t.TempDir(), secure.NewKeys(make([]byte, 32))
	st, _ := Open(dir, keys)
	if err := st.AddAccount(Account{ID: "ch1", Kind: "notify", Name: "discord", Type: "discord"}); err != nil {
		t.Fatal(err)
	}
	p := Project{ID: "p1", Name: "lib", Notify: ProjectNotify{Channels: []string{"ch1"}, Events: map[string]bool{"deploy_ok": true}, Template: "{{title}}"}}
	if err := st.PutProject(p); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteAccount("ch1"); !errors.Is(err, ErrInUse) {
		t.Fatalf("DeleteAccount = %v, want ErrInUse", err)
	}
	again, _ := Open(dir, keys)
	got, err := again.Project("p1")
	if err != nil || got.Notify.Template != "{{title}}" || !got.Notify.Events["deploy_ok"] || len(got.Notify.Channels) != 1 {
		t.Fatalf("after reopen: %+v, %v", got.Notify, err)
	}
}
