package dockerx

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// TestMain lets the test binary stand in for the docker CLI: fakeDocker puts a copy of it
// on PATH as "docker".
func TestMain(m *testing.M) {
	if os.Getenv("FAKE_DOCKER_LOG") != "" {
		fakeMain(os.Args[1:])
		return
	}
	os.Exit(m.Run())
}

func fakeMain(args []string) {
	f, _ := os.OpenFile(os.Getenv("FAKE_DOCKER_LOG"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	fmt.Fprintln(f, strings.Join(args, " "))
	f.Close()
	switch args[0] {
	case "ps":
		time.Sleep(20 * time.Millisecond)
		fmt.Println(`{"ID":"0123456789abcdef","Names":"web","State":"running","Platform":{}}`)
		fmt.Println(`{"ID":"1123456789abcdef","Names":"old","State":"exited"}`)
	case "stats":
		d, _ := time.ParseDuration(os.Getenv("FAKE_STATS"))
		time.Sleep(d)
		fmt.Println(`{"Name":"web","CPUPerc":"1%","MemUsage":"2MiB"}`)
		fmt.Println(`{"Name":"old","CPUPerc":"9%","MemUsage":"9MiB"}`)
	}
}

// fakeDocker makes docker calls run fakeMain, with stats taking that long, and returns a
// function that counts the calls to a subcommand so far.
func fakeDocker(tb testing.TB, stats time.Duration) (calls func(sub string) int) {
	tb.Helper()
	self, err := os.Executable()
	if err != nil {
		tb.Fatal(err)
	}
	b, err := os.ReadFile(self)
	if err != nil {
		tb.Fatal(err)
	}
	dir, name := tb.TempDir(), "docker"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	if err := os.WriteFile(filepath.Join(dir, name), b, 0o700); err != nil {
		tb.Fatal(err)
	}
	log := filepath.Join(dir, "calls")
	tb.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	tb.Setenv("FAKE_DOCKER_LOG", log)
	tb.Setenv("FAKE_STATS", stats.String())
	return func(sub string) int {
		b, _ := os.ReadFile(log)
		return strings.Count("\n"+string(b), "\n"+sub+" ")
	}
}

var newHost atomic.Int64

// The delays are made up (ps 20 ms, stats 1 s), so these compare how List arranges its calls,
// not how fast Docker is.
func BenchmarkList(b *testing.B) {
	fakeDocker(b, time.Second)
	b.Run("first", func(b *testing.B) { // a server nobody has looked at for a while
		for range b.N {
			host := fmt.Sprint("ssh://", newHost.Add(1))
			if _, err := List(WithHost(context.Background(), host)); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("again", func(b *testing.B) { // a second look within a few seconds
		if _, err := List(context.Background()); err != nil {
			b.Fatal(err)
		}
		for b.Loop() {
			if _, err := List(context.Background()); err != nil {
				b.Fatal(err)
			}
		}
	})
}

func BenchmarkPS(b *testing.B) {
	fakeDocker(b, time.Second)
	for b.Loop() {
		if _, err := PS(context.Background()); err != nil {
			b.Fatal(err)
		}
	}
}

func TestListSharesStatsButNotContainers(t *testing.T) {
	calls := fakeDocker(t, 300*time.Millisecond)
	host := WithHost(context.Background(), "ssh://shared")

	gone, cancel := context.WithCancel(host)
	cancel()
	if _, err := List(gone); err == nil { // started the stats run, then left
		t.Fatal("a cancelled list should fail")
	}
	var wg sync.WaitGroup
	for range 5 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			cs, err := List(host)
			if err != nil || len(cs) != 2 || cs[0].CPU != "1%" || cs[0].Mem != "2MiB" {
				t.Errorf("List = %+v, %v", cs, err)
			} else if cs[1].CPU != "" {
				t.Errorf("a stopped container shows CPU %s", cs[1].CPU)
			}
		}()
	}
	wg.Wait()
	if n := calls("stats"); n != 1 {
		t.Errorf("stats ran %d times, want 1", n)
	}
	if n := calls("ps"); n < 5 {
		t.Errorf("ps ran %d times, want one per list", n)
	}

	if _, err := List(WithHost(host, "ssh://other")); err != nil || calls("stats") != 2 {
		t.Errorf("another host must not share: %d stats, %v", calls("stats"), err)
	}
	if err := Action(host, "restart", "web"); err != nil {
		t.Fatal(err)
	}
	if _, err := List(host); err != nil || calls("stats") != 3 {
		t.Errorf("figures from before a restart were reused: %d stats, %v", calls("stats"), err)
	}
}

func TestListDoesNotWaitForStatsPastItsDeadline(t *testing.T) {
	fakeDocker(t, 2*time.Second)
	if _, err := PS(context.Background()); err != nil { // the first start of a new program can be slow
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(WithHost(context.Background(), "ssh://slow"), time.Second)
	defer cancel()
	cs, err := List(ctx)
	if err != nil || len(cs) != 2 {
		t.Errorf("List = %+v, %v", cs, err)
	}
	call := sharedStats(ctx)
	select {
	case <-call.done:
		t.Error("List waited for the whole stats run")
	default:
	}
	<-call.done // Windows can't delete the fake docker while it runs
}

func TestRunStopsWithoutACallerDeadline(t *testing.T) {
	fakeDocker(t, time.Minute)
	defer func(d time.Duration) { runTimeout = d }(runTimeout)
	runTimeout = 200 * time.Millisecond
	start := time.Now()
	if _, err := Run(context.Background(), "stats"); err == nil || time.Since(start) > 30*time.Second {
		t.Errorf("a silent docker returned %v after %s", err, time.Since(start))
	}
}
