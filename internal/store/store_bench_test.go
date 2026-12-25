package store

import (
	"fmt"
	"testing"
	"time"

	"github.com/OmkarLande/veronica/internal/secure"
)

// busyStore is a panel in real use: 10 projects with 25 env vars and a full deploy history each.
func busyStore(tb testing.TB) *Store {
	tb.Helper()
	st, err := Open(tb.TempDir(), secure.NewKeys(make([]byte, 32)))
	if err != nil {
		tb.Fatal(err)
	}
	now := time.Now().UTC()
	st.settings.GitToken = "github_pat_0123456789"
	for p := range 10 {
		pid, env := fmt.Sprintf("p%d", p), map[string]string{}
		for v := range 25 {
			env[fmt.Sprintf("SOME_VARIABLE_%d", v)] = fmt.Sprintf("a-secret-value-of-typical-length-%d-%d", p, v)
		}
		st.projects[pid] = &Project{ID: pid, Name: "project-" + pid, RepoURL: "https://github.com/acme/" + pid, Branch: "main", GitToken: "ghp_" + pid, WebhookKey: "hook-" + pid, Env: env, CreatedAt: now}
		for n := range maxDeploymentsPerProject {
			d := &Deployment{ID: fmt.Sprintf("%s-%d", pid, n), ProjectID: pid, Number: n, Branch: "main", Status: "success", Trigger: "webhook", By: "github",
				Commit: "4bc4305e5fe6f92a6bab04bc4305e5fe6f92a6ba", Message: "Let parents set all spacing", CreatedAt: now, FinishedAt: now}
			for _, s := range []string{"Checkout", "Test", "Build", "Deploy", "Health", "Cleanup"} {
				d.Stages = append(d.Stages, Stage{Name: s, Kind: "deploy", Status: "success", Started: now, Finished: now, From: 1000, To: 2000})
			}
			st.deployments = append(st.deployments, d)
		}
		st.dbconns[pid] = &DBConn{ID: pid, Name: "db-" + pid, Kind: "postgres", Host: "db", Password: "pw-" + pid, CreatedAt: now}
	}
	for n := range 200 {
		st.backups = append(st.backups, &Backup{ID: fmt.Sprint(n), ConnID: "p1", Trigger: "schedule", Location: "s3", Key: fmt.Sprintf("backups/db-p1/%d.sql.gz", n), Status: "success", CreatedAt: now})
	}
	if err := st.save(); err != nil {
		tb.Fatal(err)
	}
	return st
}

// What the pipeline does at the start and end of every stage.
func BenchmarkUpdateDeployment(b *testing.B) {
	st := busyStore(b)
	b.ReportAllocs()
	for b.Loop() {
		if err := st.UpdateDeployment("p9-49", func(d *Deployment) { d.Stages[2].To++ }); err != nil {
			b.Fatal(err)
		}
	}
}

// What every project page and permission check does.
func BenchmarkProject(b *testing.B) {
	st := busyStore(b)
	b.ReportAllocs()
	for b.Loop() {
		if _, err := st.Project("p3"); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkDeployments(b *testing.B) {
	st := busyStore(b)
	b.ReportAllocs()
	for b.Loop() {
		if len(st.Deployments("p0", 25)) != 25 {
			b.Fatal("missing deployments")
		}
	}
}
