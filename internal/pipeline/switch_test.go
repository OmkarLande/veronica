package pipeline

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/OmkarLande/veronica/internal/store"
)

// TestMain lets the test binary stand in for docker: it logs its arguments, and an
// inspect answers "running" once the file <log>.go exists.
func TestMain(m *testing.M) {
	log := os.Getenv("FAKE_DOCKER_LOG")
	if log == "" {
		os.Exit(m.Run())
	}
	f, err := os.OpenFile(log, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		os.Exit(1)
	}
	_, _ = f.WriteString(strings.Join(os.Args[1:], " ") + "\n")
	f.Close()
	if os.Args[1] == "inspect" {
		for i := 0; i < 2000; i++ {
			if _, err := os.Stat(log + ".go"); err == nil {
				os.Stdout.WriteString("true\n")
				break
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	os.Exit(0)
}

// However a switch ends, the container that may be live stays and the other one goes.
func TestSwitchRemovesTheRightContainer(t *testing.T) {
	bin := t.TempDir()
	self, err := os.Executable()
	must(t, err)
	exe, err := os.ReadFile(self)
	must(t, err)
	name := "docker"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	must(t, os.WriteFile(filepath.Join(bin, name), exe, 0o755))
	t.Setenv("PATH", bin)
	defer func(d time.Duration) { settleStep = d }(settleStep)
	settleStep = time.Millisecond

	const limits = " --read-only --tmpfs /tmp:size=16m --cap-drop ALL --security-opt no-new-privileges --memory 512m" +
		" --log-driver json-file --log-opt max-size=5m --log-opt max-file=3"
	for _, locked := range []bool{true, false} {
		log := filepath.Join(t.TempDir(), "docker.log")
		t.Setenv("FAKE_DOCKER_LOG", log)
		rc := &runCtx{e: newQueueTest(t, 1).e, j: job{DeployID: "deploy1"}, p: store.Project{ID: "img", Name: "img", DataPath: "/data", Locked: locked}, log: io.Discard}
		must(t, rc.appContainer(context.Background(), &StageSpec{Run: "migrate", timeout: time.Minute}, "img:1"))
		_, err := rc.e.startContainer(context.Background(), rc, "img:1")
		must(t, err)
		calls, _ := os.ReadFile(log)
		n := 0
		if locked {
			n = 2
		}
		if strings.Count(string(calls), limits+" -v vero-img-img-data:/data ") != n || strings.Count(string(calls), "--read-only") != n {
			t.Errorf("locked %v; docker calls:\n%s", locked, calls)
		}
	}

	for _, tc := range []struct {
		name            string
		during          func(qt queueTest, id string) // while the health check waits
		status, current string
		removed         string
	}{
		{"success", nil, "success", "new", "old"},
		{"cancelled", func(qt queueTest, id string) { qt.e.Cancel(id) }, "cancelled", "old", "new"},
		{"project deleted", func(qt queueTest, _ string) { must(qt.T, qt.e.store.DeleteProject("img")) }, "", "", "new"},
		{"save fails", func(qt queueTest, _ string) {
			must(qt.T, os.Mkdir(filepath.Join(qt.e.dataDir, "state.json.tmp"), 0o700))
		}, "failed", "old", ""},
		{"routing panics", nil, "failed", "new", ""},
		{"routing fails", nil, "failed", "new", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			qt := newQueueTest(t, 1)
			log := filepath.Join(t.TempDir(), "docker.log")
			t.Setenv("FAKE_DOCKER_LOG", log)
			qt.e.onRouting = func(context.Context) error {
				if tc.name == "routing panics" {
					panic("no")
				}
				if tc.name == "routing fails" {
					qt.e.mu.Lock()
					for _, r := range qt.e.running {
						r.cancel() // must not hide the failure
					}
					qt.e.mu.Unlock()
					return errors.New("no")
				}
				return nil
			}
			must(t, qt.e.store.AddProject(store.Project{ID: "img", Name: "img", Mode: "image", Current: "old", DataPath: "/data", Locked: true}, ""))
			d, err := qt.e.Enqueue("img", EnqueueOpts{Rollback: "veronica/img:1"})
			must(t, err)
			calls := func() string { b, _ := os.ReadFile(log); return string(b) }
			for end := time.Now().Add(20 * time.Second); !strings.Contains(calls(), "inspect -f"); time.Sleep(5 * time.Millisecond) {
				if time.Now().After(end) {
					t.Fatalf("no health check, docker calls:\n%s", calls())
				}
			}
			if tc.during != nil {
				tc.during(qt, d.ID)
			}
			must(t, os.WriteFile(log+".go", nil, 0o600))
			for end := time.Now().Add(20 * time.Second); ; time.Sleep(5 * time.Millisecond) {
				qt.e.mu.Lock()
				busy := len(qt.e.running)
				qt.e.mu.Unlock()
				if busy == 0 {
					break
				}
				if time.Now().After(end) {
					t.Fatal("the build did not end")
				}
			}

			label := strings.NewReplacer("vero-img-"+d.ID[:6], "new")
			if !strings.Contains(calls(), limits+" -v vero-img-img-data:/data veronica/img:1\n") {
				t.Errorf("the limits or the data volume are missing; docker calls:\n%s", calls())
			}
			var removed []string
			for _, l := range strings.Split(calls(), "\n") {
				if c, ok := strings.CutPrefix(l, "rm -f "); ok {
					removed = append(removed, label.Replace(c))
				}
			}
			out, err := os.ReadFile(qt.e.LogPath(d.ID))
			must(t, err)
			if strings.Contains(string(out), "container exited") ||
				strings.Contains(string(out), "previous container old is kept") != (tc.name == "routing fails") {
				t.Errorf("wrong log: %s", out)
			}
			p, _ := qt.e.store.Project("img")
			d, _ = qt.e.store.Deployment(d.ID)
			if d.Status != tc.status || label.Replace(p.Current) != tc.current || strings.Join(removed, " ") != tc.removed {
				t.Errorf("status %q, current %q, removed %q; docker calls:\n%s", d.Status, p.Current, removed, calls())
			}
		})
	}
}
