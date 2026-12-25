package server

import (
	"net/http"
	"regexp"
	"sync"
	"time"

	"github.com/OmkarLande/veronica/internal/pipeline"
	"github.com/OmkarLande/veronica/internal/store"
)

const (
	onceTTL = 24 * time.Hour
	onceMax = 1000 // keys kept; the oldest goes first
)

var onceKeyRe = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)

// onceKey names one request to deploy. A repeat of it gets the first deployment back.
type onceKey struct{ user, project, action, key string }

type onceRun struct {
	d  store.Deployment
	at time.Time
}

// deployOnce remembers which deployment each key started. It lives in memory, so a
// restart forgets the keys and a repeat after it deploys again.
type deployOnce struct {
	mu   sync.Mutex
	runs map[onceKey]onceRun
}

// do calls enqueue unless k already started a deployment; repeat tells which it was.
// The lock is held during enqueue, so of two requests at the same time only one enqueues.
// A failed enqueue isn't remembered. An empty key always enqueues.
func (o *deployOnce) do(k onceKey, enqueue func() (store.Deployment, error)) (d store.Deployment, repeat bool, err error) {
	if k.key == "" {
		d, err = enqueue()
		return d, false, err
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	now := time.Now()
	if r, ok := o.runs[k]; ok && now.Sub(r.at) < onceTTL {
		return r.d, true, nil
	}
	if d, err = enqueue(); err != nil {
		return d, false, err
	}
	var oldest onceKey
	for old, r := range o.runs {
		if now.Sub(r.at) >= onceTTL {
			delete(o.runs, old)
		} else if oldest.key == "" || r.at.Before(o.runs[oldest].at) {
			oldest = old
		}
	}
	if len(o.runs) >= onceMax {
		delete(o.runs, oldest)
	}
	o.runs[k] = onceRun{d, now}
	return d, false, nil
}

// enqueueOnce starts a deployment, or returns the one k started before as it is now.
func (s *Server) enqueueOnce(k onceKey, o pipeline.EnqueueOpts) (d store.Deployment, repeat bool, err error) {
	d, repeat, err = s.once.do(k, func() (store.Deployment, error) { return s.pipeline.Enqueue(k.project, o) })
	if repeat {
		if now, err := s.store.Deployment(d.ID); err == nil { // else trimmed from the history
			d = now
		}
	}
	return d, repeat, err
}

// onceKeyOf reads the optional Idempotency-Key header. ok is false when it was invalid
// and the request has been answered.
func onceKeyOf(w http.ResponseWriter, r *http.Request, projectID, action string) (k onceKey, ok bool) {
	v := r.Header.Get("Idempotency-Key")
	if v != "" && !onceKeyRe.MatchString(v) {
		writeErr(w, http.StatusBadRequest, "Idempotency-Key must be 1–128 letters, digits or . _ : -")
		return onceKey{}, false
	}
	return onceKey{actorOf(r).User.ID, projectID, action, v}, true
}
