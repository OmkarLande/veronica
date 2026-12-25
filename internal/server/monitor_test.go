package server

import (
	"bytes"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/OmkarLande/veronica/internal/notify"
	"github.com/OmkarLande/veronica/internal/store"
)

// TestMain lets the test binary stand in for the docker CLI, see TestContainersShareOneInspect.
func TestMain(m *testing.M) {
	log := os.Getenv("FAKE_DOCKER_LOG")
	if log == "" {
		os.Exit(m.Run())
	}
	f, _ := os.OpenFile(log, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	fmt.Fprintln(f, os.Getenv("DOCKER_HOST"), strings.Join(os.Args[1:], " "))
	f.Close()
	if strings.Contains(os.Getenv("DOCKER_HOST"), "off") {
		fmt.Fprint(os.Stderr, "Error response from daemon: No such container: gone\nssh: root@10.9.8.7 port 22: lost while reading other-app\n")
		os.Exit(1)
	}
	for _, name := range os.Args[5:] { // container inspect -f <format> <names>
		if state := map[string]string{"web": "running ", "db": "running healthy", "old": "exited ", "sick": "running unhealthy"}[name]; state != "" {
			fmt.Printf("/%s ", name)
			fmt.Fprintln(os.Stderr, "a warning in the middle of the line")
			fmt.Println(state)
		}
	}
	fmt.Fprintln(os.Stderr, "Error response from daemon: No such container: gone")
	os.Exit(1)
}

func TestContainersShareOneInspect(t *testing.T) {
	s := newTestServer(t)
	for _, id := range []string{"vps", "off"} {
		if err := s.store.PutServer(store.Server{ID: id, Name: id}, "u_x"); err != nil {
			t.Fatal(err)
		}
	}
	for id, name := range map[string]string{"lost": "web", "lost2": "db", "lostgone": "gone"} {
		if err := s.store.PutService(store.Service{ID: id, Name: id, Container: name, ServerID: "off"}, "u_x"); err != nil {
			t.Fatal(err)
		}
	}
	want := map[string]string{"web": "", "db": "", "old": "container old is not running", "sick": "container sick is unhealthy", "gone": "container gone not found"}
	for name := range want {
		for _, server := range []string{"", "vps"} {
			if err := s.store.PutService(store.Service{ID: name + server, Name: name + server, Container: name, ServerID: server}, "u_x"); err != nil {
				t.Fatal(err)
			}
		}
	}

	self, _ := os.Executable()
	b, err := os.ReadFile(self)
	if err != nil {
		t.Fatal(err)
	}
	dir, exe := t.TempDir(), "docker"
	if runtime.GOOS == "windows" {
		exe += ".exe"
	}
	if err := os.WriteFile(filepath.Join(dir, exe), b, 0o700); err != nil {
		t.Fatal(err)
	}
	callLog := filepath.Join(dir, "calls")
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("FAKE_DOCKER_LOG", callLog)
	var logged bytes.Buffer
	defer log.SetOutput(log.Writer())
	log.SetOutput(&logged)

	s.runProbes(s.probes(false))
	for name, detail := range want {
		for _, key := range []string{"service:" + name, "service:" + name + "vps"} {
			if c := s.mon.checks[key]; c == nil || c.Detail != detail {
				t.Errorf("%s: %+v, want %q", key, c, detail)
			}
		}
	}
	// Docker's own words can name other projects' containers and the host, so only the log has them.
	for id, detail := range map[string]string{
		"lost":     "could not check container web: docker is unavailable",
		"lost2":    "could not check container db: docker is unavailable",
		"lostgone": "container gone not found",
	} {
		if c := s.mon.checks["service:"+id]; c == nil || c.Detail != detail {
			t.Errorf("when docker fails: %+v, want %q", c, detail)
		}
	}
	if n := strings.Count(logged.String(), "docker inspect failed"); n != 1 || !strings.Contains(logged.String(), "10.9.8.7") {
		t.Errorf("want docker's error logged once, got:\n%s", logged.String())
	}
	calls, _ := os.ReadFile(callLog)
	if n := strings.Count(string(calls), "\n"); n != 3 || strings.Count(string(calls), "ssh://") != 2 {
		t.Errorf("want one docker call per server, got:\n%s", calls)
	}
}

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
