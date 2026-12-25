package server

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/internal/team"
)

func TestDeployOnce(t *testing.T) {
	o := deployOnce{runs: map[onceKey]onceRun{}}
	n := 0
	enqueue := func() (store.Deployment, error) { n++; return store.Deployment{Number: n}, nil }
	k := onceKey{"raj", "a", "deploy", "k"}

	if _, _, err := o.do(k, func() (store.Deployment, error) { return store.Deployment{}, errors.New("full") }); err == nil {
		t.Fatal("the error got lost")
	}
	var wg sync.WaitGroup
	for range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if d, _, err := o.do(k, enqueue); err != nil || d.Number != 1 {
				t.Errorf("got build %d, %v", d.Number, err)
			}
		}()
	}
	wg.Wait()
	if n != 1 {
		t.Fatalf("one key enqueued %d times", n)
	}

	for _, other := range []onceKey{{"raj", "b", "deploy", "k"}, {"raj", "a", "rollback", "k"}, {"sam", "a", "deploy", "k"}, {}, {}} {
		if _, repeat, _ := o.do(other, enqueue); repeat {
			t.Errorf("%+v counted as a repeat", other)
		}
	}

	o.runs[k] = onceRun{at: time.Now().Add(-onceTTL)}
	if _, repeat, _ := o.do(k, enqueue); repeat {
		t.Error("an expired key counted as a repeat")
	}
	o.runs[k] = onceRun{at: time.Now().Add(-time.Hour)}
	for i := range onceMax + 5 {
		_, _, _ = o.do(onceKey{key: strings.Repeat("x", i+1)}, enqueue)
	}
	if _, kept := o.runs[k]; kept || len(o.runs) != onceMax {
		t.Errorf("%d keys kept, oldest still there: %v", len(o.runs), kept)
	}
}

func TestRepeatedDeployRequests(t *testing.T) {
	s, users := withTeam(t)
	for _, id := range []string{"mine", "secretproj"} {
		// Without a server a compose build fails at once, without touching the network.
		if err := s.store.UpdateProject(id, func(p *store.Project) { p.Mode, p.WebhookKey, p.AutoDeploy = "compose", "hook", true }); err != nil {
			t.Fatal(err)
		}
	}
	wait := func() {
		for _, id := range []string{"mine", "secretproj"} {
			for _, d := range s.store.Deployments(id, 0) {
				for d.Status == "queued" || d.Status == "running" {
					time.Sleep(10 * time.Millisecond)
					d, _ = s.store.Deployment(d.ID)
				}
			}
		}
	}
	defer wait()

	push := func(project, delivery, secret string) *httptest.ResponseRecorder {
		body := `{"ref":"refs/heads/main","after":"abc"}`
		m := hmac.New(sha256.New, []byte(secret))
		m.Write([]byte(body))
		r := httptest.NewRequest("POST", "/hooks/github/"+project, strings.NewReader(body))
		r.Header.Set("X-Hub-Signature-256", "sha256="+hex.EncodeToString(m.Sum(nil)))
		r.Header.Set("X-GitHub-Event", "push")
		r.Header.Set("X-GitHub-Delivery", delivery)
		w := httptest.NewRecorder()
		s.h.ServeHTTP(w, r)
		return w
	}
	s.want(push("mine", "d1", "wrong"), 401, "bad signature")
	first := push("mine", "d1", "hook")
	s.want(first, 202, "deployment")
	s.want(push("mine", "d1", "hook"), 202, first.Body.String())
	for _, w := range []*httptest.ResponseRecorder{push("mine", "d2", "hook"), push("secretproj", "d1", "hook")} {
		if w.Code != 202 || w.Body.String() == first.Body.String() {
			t.Errorf("another delivery or project got %d %s", w.Code, w.Body)
		}
	}

	post := func(u team.User, action, key, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/api/projects/mine/"+action, strings.NewReader(body))
		r.Header.Set("X-Veronica", "1")
		r.Header.Set("Idempotency-Key", key)
		r.Header.Set("Cookie", sessionCookie+"="+s.as(u))
		w := httptest.NewRecorder()
		s.h.ServeHTTP(w, r)
		return w
	}
	deploy := func(u team.User, key, body string) *httptest.ResponseRecorder { return post(u, "deploy", key, body) }
	id := field(deploy(users["deployer"], "k1", ""), "id")
	s.want(deploy(users["deployer"], "k1", ""), 200, `"id":"`+id+`"`)
	for _, w := range []*httptest.ResponseRecorder{deploy(users["manager"], "k1", ""), deploy(users["deployer"], "k2", ""), deploy(users["deployer"], "", "")} {
		if w.Code != 200 || field(w, "id") == id {
			t.Errorf("another user, key or no key got %d %s", w.Code, w.Body)
		}
	}
	s.want(deploy(users["deployer"], "bad key", ""), 400, "Idempotency-Key")
	s.want(deploy(users["deployer"], strings.Repeat("k", 129), ""), 400, "Idempotency-Key")
	s.want(deploy(users["viewer"], "k1", ""), 403, "Needs Deploy")
	s.want(deploy(users["manager"], "k1", `{"commit":"nope"}`), 400, "commit must be")

	wait()
	s.want(deploy(users["deployer"], "k1", ""), 200, `"status":"failed"`)
	s.once.runs[onceKey{users["deployer"].ID, "mine", "deploy", "old"}] = onceRun{store.Deployment{ID: "trimmed"}, time.Now()}
	s.want(deploy(users["deployer"], "old", ""), 200, `"id":"trimmed"`)

	if err := s.store.AddDeployment(&store.Deployment{ID: "ok", ProjectID: "mine", Status: "success", Commit: "abcdef1"}); err != nil {
		t.Fatal(err)
	}
	back := field(post(users["deployer"], "rollback", "k1", `{"commit":"abcdef1"}`), "id")
	if back == id {
		t.Error("a rollback got the deploy made with the same key")
	}
	s.want(post(users["deployer"], "rollback", "k1", `{"commit":"abcdef1"}`), 200, `"id":"`+back+`"`)
}
