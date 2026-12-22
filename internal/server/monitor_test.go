package server

import (
	"errors"
	"github.com/OmkarLande/veronica/internal/store"
	"testing"
	"time"

	"github.com/OmkarLande/veronica/internal/notify"
)

func TestMonitorDownAfterThreeFailsThenRecovers(t *testing.T) {
	m := &monitor{checks: map[string]*Check{}}
	var sent []string
	send := func(ev notify.Event) { sent = append(sent, ev.Title) }
	p := probe{key: "k", kind: "url", name: "app"}

	m.record(p, nil, send)
	for i := 0; i < 5; i++ {
		m.record(p, errors.New("boom"), send)
	}
	if len(sent) != 1 || m.checks["k"].Status != "down" {
		t.Fatalf("want one down alert after repeated failures, got %v (%s)", sent, m.checks["k"].Status)
	}
	m.record(p, nil, send)
	if len(sent) != 2 || m.checks["k"].Status != "ok" {
		t.Fatalf("want a recovery alert, got %v", sent)
	}
}

func TestSendWithRetry(t *testing.T) {
	calls := 0
	err := sendWithRetry([]time.Duration{0, 0, 0}, func() error {
		calls++
		if calls < 3 {
			return errors.New("flaky")
		}
		return nil
	})
	if err != nil || calls != 3 {
		t.Fatalf("want success on 3rd try, got %v after %d calls", err, calls)
	}
	calls = 0
	if err := sendWithRetry([]time.Duration{0, 0, 0}, func() error { calls++; return errors.New("down") }); err == nil || calls != 4 {
		t.Fatalf("want failure after 4 attempts, got %v after %d", err, calls)
	}
}

func TestDeploys(t *testing.T) {
	ci := store.Deployment{Stages: []store.Stage{{Kind: "checkout"}, {Kind: "test"}, {Kind: "custom"}}}
	app := store.Deployment{Stages: []store.Stage{{Kind: "checkout"}, {Kind: "build"}, {Kind: "deploy"}, {Kind: "health"}}}
	if deploys(ci) || !deploys(app) {
		t.Fatalf("deploys(ci)=%v deploys(app)=%v", deploys(ci), deploys(app))
	}
}

func TestProjectOfProbe(t *testing.T) {
	for key, want := range map[string]string{"project:p1:url": "p1", "project:p1:container": "p1", "service:s1": "", "db:x": ""} {
		if got := projectOfProbe(key); got != want {
			t.Errorf("projectOfProbe(%q) = %q, want %q", key, got, want)
		}
	}
}
