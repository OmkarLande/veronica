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
