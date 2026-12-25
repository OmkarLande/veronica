package pipeline

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path"
	"runtime/debug"
	"slices"
	"strings"
	"time"

	"github.com/OmkarLande/veronica/internal/store"
)

// maxQueue bounds the waiting jobs, so a flood of webhooks can't pile up without end.
const maxQueue = 100

type activeRun struct {
	cancel context.CancelFunc
	target target
}

// target is what a run changes. Runs whose targets overlap never run together.
type target struct {
	projectID string
	host, dir string // compose mode: the checkout on the server
}

func (e *Engine) targetOf(p store.Project) target {
	t := target{projectID: p.ID}
	if p.Mode == "compose" {
		t.host = p.ServerID
		if sv, err := e.store.Server(p.ServerID); err == nil {
			t.host = strings.ToLower(sv.Host) // one machine can be added as two servers
		}
		t.dir = strings.TrimSuffix(path.Clean(p.RemoteDir), "/") + "/"
	}
	return t
}

// overlaps also catches nested directories: a git reset in the outer one can change the inner one.
func (t target) overlaps(o target) bool {
	if t.projectID == o.projectID {
		return true
	}
	return t.dir != "" && o.dir != "" && t.host == o.host &&
		(strings.HasPrefix(t.dir, o.dir) || strings.HasPrefix(o.dir, t.dir))
}

// dispatch starts every waiting job that may run now, oldest first. A job also waits
// for older waiting jobs with an overlapping target, which keeps them in order.
// The caller holds e.mu.
func (e *Engine) dispatch() {
	if e.draining {
		e.saveQueue()
		return
	}
	var busy []target
	for _, r := range e.running {
		busy = append(busy, r.target)
	}
	var waiting []job
	for _, j := range e.queue {
		p, err := e.store.Project(j.ProjectID)
		if err != nil {
			continue // deleted while the job waited, and its deployments with it
		}
		t := e.targetOf(p)
		blocked := slices.ContainsFunc(busy, t.overlaps)
		busy = append(busy, t)
		if blocked || len(e.running) >= e.maxBuilds {
			waiting = append(waiting, j)
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), jobTimeout)
		e.running[j.DeployID] = activeRun{cancel, t}
		go func() {
			defer func() {
				// run handles a panic in the stages; this one is from around them,
				// such as a notification.
				if recover() != nil {
					log.Printf("build %s: internal error\n%s", j.DeployID, debug.Stack())
					e.failUnfinished(j.DeployID)
				}
				cancel()
				e.mu.Lock()
				defer e.mu.Unlock()
				delete(e.running, j.DeployID)
				e.dispatch()
			}()
			e.run(ctx, j, p)
		}()
	}
	e.queue = waiting
}

// Drain stops starting jobs and waits for the running ones, until ctx ends. Waiting jobs
// are saved right away, for Resume after the restart. It returns how many still run.
func (e *Engine) Drain(ctx context.Context) int {
	e.mu.Lock()
	e.draining = true
	e.saveQueue()
	e.mu.Unlock()
	for {
		e.mu.Lock()
		n := len(e.running)
		e.mu.Unlock()
		if n == 0 {
			return 0
		}
		select {
		case <-ctx.Done():
			return n
		case <-time.After(200 * time.Millisecond):
		}
	}
}

// saveQueue is called with e.mu held.
func (e *Engine) saveQueue() {
	saved := make([]store.QueuedJob, len(e.queue))
	for i, j := range e.queue {
		data, _ := json.Marshal(j)
		saved[i] = store.QueuedJob{DeployID: j.DeployID, Data: string(data)}
	}
	if err := e.store.SaveQueue(saved); err != nil {
		log.Printf("could not save the build queue: %v", err)
	}
}

// Resume queues the jobs that waited when Veronica stopped. An unreadable one fails
// without holding up the rest.
func (e *Engine) Resume() error {
	saved, errs := e.store.TakeQueue()
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, q := range saved {
		if d, _ := e.store.Deployment(q.DeployID); d.Status != "queued" {
			continue // cancelled just before Veronica was killed
		}
		var j job
		if err := json.Unmarshal([]byte(q.Data), &j); err != nil {
			errs = errors.Join(errs, err)
			e.failUnfinished(q.DeployID)
			continue
		}
		e.queue = append(e.queue, j)
	}
	e.dispatch()
	return errs
}

// failUnfinished ends a deployment whose run panicked before it saved a final status.
func (e *Engine) failUnfinished(deployID string) {
	_ = e.store.UpdateDeployment(deployID, func(d *store.Deployment) {
		if d.Status != "queued" && d.Status != "running" {
			return
		}
		d.Status, d.Error, d.FinishedAt = "failed", "internal error, see Veronica's own log", time.Now().UTC()
		d.Stages = slices.Clone(d.Stages) // copies handed out by the store share the old slice
		for i := range d.Stages {
			if s := &d.Stages[i]; s.Status == "running" {
				s.Status, s.Error, s.Finished = "failed", d.Error, d.FinishedAt
			}
		}
		skipPending(d.Stages)
	})
}

// Cancel stops a running job or drops a waiting one. It reports whether it found the job.
func (e *Engine) Cancel(deployID string) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	if r, ok := e.running[deployID]; ok {
		r.cancel()
		return true
	}
	i := slices.IndexFunc(e.queue, func(j job) bool { return j.DeployID == deployID })
	if i < 0 {
		return false
	}
	e.queue = slices.Delete(e.queue, i, i+1)
	_ = os.WriteFile(e.LogPath(deployID), []byte("✖ Cancelled while waiting in the queue\n"), 0o600)
	_ = e.store.UpdateDeployment(deployID, func(d *store.Deployment) {
		d.Stages = slices.Clone(d.Stages) // copies handed out by the store share the old slice
		skipPending(d.Stages)
	})
	e.finish(deployID, errCancelled)
	e.dispatch() // jobs may have waited behind this one
	return true
}
