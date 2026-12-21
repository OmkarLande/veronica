package server

import (
	"errors"
	"reflect"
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

func TestChannelsFor(t *testing.T) {
	accts := []store.Account{{ID: "a", Template: "A"}, {ID: "b"}, {ID: "own", Project: "p1"}}
	names := func(as []store.Account) (out []string) {
		for _, a := range as {
			out = append(out, a.ID+"="+a.Template)
		}
		return out
	}
	cases := []struct {
		name    string
		project string
		pn      store.ProjectNotify
		kind    string
		want    []string
	}{
		{"global event, global channels only", "", store.ProjectNotify{}, "deploy_failed", []string{"a=A", "b="}},
		{"global switch off", "p2", store.ProjectNotify{}, "deploy_ok", nil},
		{"project without channels uses global", "p2", store.ProjectNotify{Events: map[string]bool{"deploy_ok": true}}, "deploy_ok", []string{"a=A", "b="}},
		{"project turns it off", "p2", store.ProjectNotify{Events: map[string]bool{"deploy_failed": false}}, "deploy_failed", nil},
		{"project with channels uses only its own", "p1", store.ProjectNotify{}, "deploy_failed", []string{"own="}},
		{"project template", "p1", store.ProjectNotify{Template: "T"}, "down", []string{"own=T"}},
	}
	for _, c := range cases {
		if got := names(channelsFor(c.project, c.pn, nil, accts, c.kind)); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: got %v, want %v", c.name, got, c.want)
		}
	}
	if accts[0].Template != "A" {
		t.Fatal("channelsFor changed the caller's accounts")
	}
}

func TestProjectOfProbe(t *testing.T) {
	for key, want := range map[string]string{"project:p1:url": "p1", "project:p1:container": "p1", "service:s1": "", "db:x": ""} {
		if got := projectOfProbe(key); got != want {
			t.Errorf("projectOfProbe(%q) = %q, want %q", key, got, want)
		}
	}
}
