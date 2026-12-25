package pipeline

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/store"
)

// blockingRemote holds every run at its first command until the test releases it
// (the build then fails, which ends it) or the run is cancelled.
type blockingRemote struct{ release chan struct{} }

func (b blockingRemote) Run(ctx context.Context, _, _ string, _ io.Writer) error {
	select {
	case <-b.release:
	case <-ctx.Done():
	}
	return errors.New("stopped")
}

type queueTest struct {
	*testing.T
	e      *Engine
	remote blockingRemote
}

// newQueueTest makes projects a, b and c, each in its own directory on server s1.
func newQueueTest(t *testing.T, maxBuilds int) queueTest {
	dir := t.TempDir()
	st, err := store.Open(dir, secure.NewKeys(make([]byte, 32)))
	must(t, err)
	must(t, st.PutServer(store.Server{ID: "s1", Name: "one", Host: "10.0.0.1"}, ""))
	qt := queueTest{t, New(st, dir, "veronica", maxBuilds, nil), blockingRemote{make(chan struct{})}}
	qt.e.Remote = qt.remote
	for _, id := range []string{"a", "b", "c"} {
		qt.project(id, "s1", "/srv/"+id)
	}
	return qt
}

func (t queueTest) project(id, server, dir string) {
	t.Helper()
	must(t.T, t.e.store.AddProject(store.Project{ID: id, Name: id, Mode: "compose", Branch: "main", ServerID: server, RemoteDir: dir}, ""))
}

func (t queueTest) enqueue(projectID string) string {
	t.Helper()
	d, err := t.e.Enqueue(projectID, EnqueueOpts{Trigger: "manual"})
	must(t.T, err)
	return d.ID
}

// running checks exactly which jobs hold a slot. Jobs start under the engine's lock,
// so this needs no waiting.
func (t queueTest) running(want ...string) {
	t.Helper()
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	for _, id := range want {
		if _, ok := t.e.running[id]; !ok {
			t.Errorf("%s is not running", id)
		}
	}
	if len(t.e.running) != len(want) {
		t.Errorf("%d jobs running, want %d", len(t.e.running), len(want))
	}
}

// ended waits until a job has left the engine and returns its record.
func (t queueTest) ended(id string) store.Deployment {
	t.Helper()
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(time.Millisecond) {
		t.e.mu.Lock()
		_, busy := t.e.running[id]
		t.e.mu.Unlock()
		if !busy {
			d, err := t.e.store.Deployment(id)
			must(t.T, err)
			return d
		}
	}
	t.Fatalf("%s did not end", id)
	return store.Deployment{}
}

// stopAll cancels the given jobs, so no log file is open when the temp dir goes.
func (t queueTest) stopAll(ids ...string) {
	t.Helper()
	for _, id := range slices.Backward(ids) {
		t.e.Cancel(id)
		t.ended(id)
	}
}

func TestProjectsOverlapUpToTheLimit(t *testing.T) {
	qt := newQueueTest(t, 2)
	a, b, c := qt.enqueue("a"), qt.enqueue("b"), qt.enqueue("c")
	qt.running(a, b)
	qt.e.Cancel(a)
	qt.ended(a)
	qt.running(b, c)
	qt.stopAll(b, c)
}

func TestOneProjectRunsInOrder(t *testing.T) {
	qt := newQueueTest(t, 3)
	a1, a2, a3 := qt.enqueue("a"), qt.enqueue("a"), qt.enqueue("a")
	b := qt.enqueue("b") // the waiting jobs of a take no slot
	qt.running(a1, b)
	qt.stopAll(b)
	for i, id := range []string{a1, a2, a3} {
		qt.running(id)
		qt.remote.release <- struct{}{}
		if d := qt.ended(id); d.Status != "failed" || d.Number != i+1 {
			t.Errorf("build %d ended as #%d %s", i+1, d.Number, d.Status)
		}
	}
	qt.running()
}

func TestSharedDirectoryIsExclusive(t *testing.T) {
	qt := newQueueTest(t, 9)
	must(t, qt.e.store.PutServer(store.Server{ID: "s2", Name: "same machine", Host: "10.0.0.1"}, ""))
	must(t, qt.e.store.PutServer(store.Server{ID: "s3", Name: "other", Host: "10.0.0.3"}, ""))
	qt.project("same", "s2", "/srv/a/")
	qt.project("nested", "s1", "/srv/a/web")
	qt.project("prefix", "s1", "/srv/ab")
	qt.project("elsewhere", "s3", "/srv/a")
	a, same, nested := qt.enqueue("a"), qt.enqueue("same"), qt.enqueue("nested")
	prefix, elsewhere := qt.enqueue("prefix"), qt.enqueue("elsewhere")
	qt.running(a, prefix, elsewhere)
	qt.stopAll(a, same, nested, prefix, elsewhere)
}

func TestCancel(t *testing.T) {
	qt := newQueueTest(t, 1)
	qt.e.OnFailed = func(d store.Deployment, err error) { t.Errorf("a cancelled build was reported as failed: %v", err) }
	run, queued, next := qt.enqueue("a"), qt.enqueue("a"), qt.enqueue("b")

	check := func(id string) {
		t.Helper()
		if !qt.e.Cancel(id) {
			t.Fatal("Cancel did not find the job")
		}
		d := qt.ended(id)
		if d.Status != "cancelled" || d.Error != "" || d.FinishedAt.IsZero() {
			t.Errorf("status %q, error %q, finished %v", d.Status, d.Error, d.FinishedAt)
		}
		for _, s := range d.Stages {
			if s.Status == "pending" || s.Status == "running" {
				t.Errorf("stage %s left %s", s.Name, s.Status)
			}
		}
		b, err := os.ReadFile(qt.e.LogPath(id))
		must(t, err)
		if !strings.Contains(strings.ToLower(string(b)), "cancelled") {
			t.Errorf("the log does not say cancelled: %q", b)
		}
		if qt.e.Cancel(id) {
			t.Error("cancelled twice")
		}
	}
	check(queued)
	qt.running(run)
	check(run)
	qt.running(next)
	check(next)
}

func TestQueueFull(t *testing.T) {
	qt := newQueueTest(t, 1)
	a := qt.enqueue("a")
	qt.e.mu.Lock()
	qt.e.queue = make([]job, maxQueue)
	qt.e.mu.Unlock()
	d, err := qt.e.Enqueue("b", EnqueueOpts{})
	if err == nil {
		t.Fatal("a full queue took another job")
	}
	if d, _ = qt.e.store.Deployment(d.ID); d.Status != "failed" || d.FinishedAt.IsZero() {
		t.Errorf("status %q, finished %v", d.Status, d.FinishedAt)
	}
	qt.stopAll(a)
}

// panicOnce moves a checkout from one commit to another, then panics in the first
// build step once the test releases it. Later build steps fail; the rest works.
type panicOnce struct {
	release   chan struct{}
	done      atomic.Bool
	onRestore func()
}

func (r *panicOnce) Run(_ context.Context, _, script string, w io.Writer) error {
	switch {
	case strings.Contains(script, "VERONICA_PREV="):
		fmt.Fprintf(w, "VERONICA_PREV=%s\nVERONICA_COMMIT=%s\n", strings.Repeat("a", 40), strings.Repeat("b", 40))
	case strings.Contains(script, "git reset --hard"):
		r.onRestore()
	case strings.Contains(script, " build") && !r.done.Swap(true):
		<-r.release
		panic("s3cret")
	case strings.Contains(script, " build"):
		return errors.New("no")
	}
	return nil
}

func TestPanicFailsOneBuild(t *testing.T) {
	qt := newQueueTest(t, 1)
	remote := &panicOnce{release: make(chan struct{})}
	qt.e.Remote = remote
	qt.e.OnFailed = func(store.Deployment, error) { panic("in a notification") }
	a, b := qt.enqueue("a"), qt.enqueue("b")
	remote.onRestore = func() { qt.e.Cancel(a) } // must not hide the panic
	qt.running(a)
	close(remote.release)

	d := qt.ended(a)
	if d.Status != "failed" || !strings.Contains(d.Error, "internal error") || !strings.Contains(d.Error, "restored") || d.FinishedAt.IsZero() {
		t.Errorf("status %q, error %q, finished %v", d.Status, d.Error, d.FinishedAt)
	}
	for _, s := range d.Stages {
		if s.Status == "pending" || s.Status == "running" {
			t.Errorf("stage %s left %s", s.Name, s.Status)
		}
	}
	l, err := os.ReadFile(qt.e.LogPath(a))
	must(t, err)
	if !strings.Contains(string(l), "internal error") || strings.Contains(string(l)+fmt.Sprint(d), "s3cret") {
		t.Errorf("wrong log: %s", l)
	}
	if d := qt.ended(b); d.Status != "failed" || !strings.Contains(d.Error, "docker compose build failed") {
		t.Errorf("the next build ended %s: %s", d.Status, d.Error)
	}
}

func TestFailUnfinished(t *testing.T) {
	qt := newQueueTest(t, 1)
	must(t, qt.e.store.AddDeployment(&store.Deployment{ID: "d", ProjectID: "a", Status: "running",
		Stages: []store.Stage{{Status: "success"}, {Status: "running"}, {Status: "pending"}}}))
	qt.e.failUnfinished("d")
	d, err := qt.e.store.Deployment("d")
	must(t, err)
	if d.Status != "failed" || d.Error == "" || d.FinishedAt.IsZero() ||
		d.Stages[0].Status != "success" || d.Stages[1].Status != "failed" || d.Stages[1].Finished.IsZero() || d.Stages[2].Status != "skipped" {
		t.Errorf("got %+v", d)
	}

	must(t, qt.e.store.AddDeployment(&store.Deployment{ID: "ok", ProjectID: "a", Status: "success"}))
	qt.e.failUnfinished("ok")
	if d, _ := qt.e.store.Deployment("ok"); d.Status != "success" || d.Error != "" {
		t.Errorf("a final status was overwritten: %+v", d)
	}
}
