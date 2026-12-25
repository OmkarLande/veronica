// Package dockerx drives Docker through the docker CLI. The CLI talks to
// whatever DOCKER_HOST points at — in production, a socket proxy that only
// exposes the endpoints Veronica needs.
package dockerx

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"
)

type Container struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Image   string `json:"image"`
	State   string `json:"state"`
	Status  string `json:"status"`
	Ports   string `json:"ports"`
	Created string `json:"created"`
	Labels  string `json:"labels"`
	CPU     string `json:"cpu,omitempty"`
	Mem     string `json:"mem,omitempty"`
}

type hostKey struct{}

// WithHost makes every docker call made with ctx target that DOCKER_HOST
// (e.g. ssh://vero-abc). "" means the local daemon.
func WithHost(ctx context.Context, host string) context.Context {
	return context.WithValue(ctx, hostKey{}, host)
}

// HostOf returns the DOCKER_HOST bound to ctx ("" = local).
func HostOf(ctx context.Context) string {
	h, _ := ctx.Value(hostKey{}).(string)
	return h
}

// Command builds a docker command honouring the ctx's host.
func Command(ctx context.Context, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "docker", args...)
	if h := HostOf(ctx); h != "" {
		cmd.Env = append(os.Environ(), "DOCKER_HOST="+h)
	}
	cmd.WaitDelay = 5 * time.Second // a leftover ssh child can hold the output open after docker is killed
	return cmd
}

// runTimeout stops a Run whose caller set no deadline, so a server that accepts the connection
// and then goes silent can't hold it forever. A variable for the test.
var runTimeout = 2 * time.Minute

// Run executes docker with args and returns combined output.
func Run(ctx context.Context, args ...string) (string, error) {
	if _, ok := ctx.Deadline(); !ok {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, runTimeout)
		defer cancel()
	}
	cmd := Command(ctx, args...)
	var buf bytes.Buffer
	cmd.Stdout = &buf
	cmd.Stderr = &buf
	cmd.WaitDelay = 5 * time.Second // a child holding the pipes must not outlive ctx
	err := cmd.Run()
	out := strings.TrimSpace(buf.String())
	if err != nil {
		return out, fmt.Errorf("docker %s: %v: %s", first(args), err, lastLines(out, 5))
	}
	return out, nil
}

// Stream runs docker with args, writing output to w as it happens.
func Stream(ctx context.Context, w io.Writer, dir string, args ...string) error {
	cmd := Command(ctx, args...)
	cmd.Dir = dir
	cmd.Stdout = w
	cmd.Stderr = w
	return cmd.Run()
}

func Ping(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	_, err := Run(ctx, "version", "--format", "{{.Server.Version}}")
	return err
}

// List returns every container with its CPU and memory use.
func List(ctx context.Context) ([]Container, error) {
	call := sharedStats(ctx)
	res, err := PS(ctx)
	if err != nil {
		return nil, err
	}
	select {
	case <-call.done:
	case <-ctx.Done(): // a list without figures beats none
		return res, nil
	}
	for i, c := range res {
		if s, ok := call.res[c.Name]; ok && c.State == "running" {
			res[i].CPU, res[i].Mem = s[0], s[1]
		}
	}
	return res, nil
}

// statsTTL is how long List reuses CPU and memory figures. `docker stats` samples for over a
// second, so page views close together share one run; the containers are always read fresh.
const statsTTL = 5 * time.Second

type statsCall struct {
	done chan struct{} // closed once res is set
	res  map[string][2]string
}

var (
	statsMu    sync.Mutex
	statsCalls = map[string]*statsCall{} // by host: running, or finished less than statsTTL ago
)

// sharedStats returns the host's current stats run and starts one if there is none. The run
// outlives ctx because other callers may be waiting for it; Stats has its own timeout.
func sharedStats(ctx context.Context) *statsCall {
	host := HostOf(ctx)
	statsMu.Lock()
	defer statsMu.Unlock()
	if c := statsCalls[host]; c != nil {
		return c
	}
	c := &statsCall{done: make(chan struct{})}
	statsCalls[host] = c
	go func() {
		var err error
		c.res, err = Stats(context.WithoutCancel(ctx))
		if err != nil {
			forgetStats(host, c) // before anyone else can join a failed run
			close(c.done)
			return
		}
		close(c.done)
		time.Sleep(statsTTL)
		forgetStats(host, c)
	}()
	return c
}

// forgetStats makes the next List on host measure again; c limits it to that run, nil means any.
func forgetStats(host string, c *statsCall) {
	statsMu.Lock()
	defer statsMu.Unlock()
	if c == nil || statsCalls[host] == c {
		delete(statsCalls, host)
	}
}

// PS returns every container without CPU and memory, which are slow to measure.
func PS(ctx context.Context) ([]Container, error) {
	out, err := Run(ctx, "ps", "-a", "--no-trunc", "--format", "{{json .}}")
	if err != nil {
		return nil, err
	}
	var res []Container
	sc := bufio.NewScanner(strings.NewReader(out))
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	for sc.Scan() {
		// Values aren't all strings (Docker 29 added an object "Platform"),
		// so decode loosely and stringify what we use.
		var any map[string]any
		if json.Unmarshal(sc.Bytes(), &any) != nil {
			continue
		}
		raw := map[string]string{}
		for k, v := range any {
			if s, ok := v.(string); ok {
				raw[k] = s
			}
		}
		id := raw["ID"]
		if len(id) > 12 {
			id = id[:12]
		}
		res = append(res, Container{
			ID: id, Name: raw["Names"], Image: raw["Image"], State: raw["State"],
			Status: raw["Status"], Ports: raw["Ports"], Created: raw["CreatedAt"], Labels: raw["Labels"],
		})
	}
	return res, nil
}

// Stats returns name -> [cpu%, mem usage] for running containers.
func Stats(ctx context.Context) (map[string][2]string, error) {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	out, err := Run(ctx, "stats", "--no-stream", "--format", "{{json .}}")
	if err != nil {
		return nil, err
	}
	res := map[string][2]string{}
	for _, line := range strings.Split(out, "\n") {
		var raw map[string]any
		if json.Unmarshal([]byte(line), &raw) == nil {
			name, _ := raw["Name"].(string)
			cpu, _ := raw["CPUPerc"].(string)
			mem, _ := raw["MemUsage"].(string)
			res[name] = [2]string{cpu, mem}
		}
	}
	return res, nil
}

func Action(ctx context.Context, action, name string) error {
	switch action {
	case "start", "stop", "restart":
	default:
		return fmt.Errorf("unknown action %q", action)
	}
	_, err := Run(ctx, action, name)
	forgetStats(HostOf(ctx), nil)
	return err
}

func Logs(ctx context.Context, name string, tail int) (string, error) {
	return Run(ctx, "logs", "--tail", fmt.Sprint(tail), "--timestamps", name)
}

func Remove(ctx context.Context, name string) error {
	_, err := Run(ctx, "rm", "-f", name)
	return err
}

func EnsureNetwork(ctx context.Context, name string) error {
	if _, err := Run(ctx, "network", "inspect", name); err == nil {
		return nil
	}
	_, err := Run(ctx, "network", "create", name)
	return err
}

func IsRunning(ctx context.Context, name string) bool {
	out, err := Run(ctx, "inspect", "-f", "{{.State.Running}}", name)
	return err == nil && strings.TrimSpace(out) == "true"
}

// ImagesFor lists image tags for a repository, newest first.
func ImagesFor(ctx context.Context, repo string) ([]string, error) {
	out, err := Run(ctx, "images", repo, "--format", "{{.Repository}}:{{.Tag}}")
	if err != nil {
		return nil, err
	}
	var res []string
	for _, l := range strings.Split(out, "\n") {
		if l = strings.TrimSpace(l); l != "" && !strings.HasSuffix(l, ":<none>") {
			res = append(res, l)
		}
	}
	return res, nil
}

func first(a []string) string {
	if len(a) == 0 {
		return ""
	}
	return a[0]
}

func lastLines(s string, n int) string {
	lines := strings.Split(s, "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, " | ")
}

// Networks lists docker network names.
func Networks(ctx context.Context) ([]string, error) {
	out, err := Run(ctx, "network", "ls", "--format", "{{.Name}}")
	if err != nil {
		return nil, err
	}
	var res []string
	for _, n := range strings.Split(out, "\n") {
		if n = strings.TrimSpace(n); n != "" && n != "host" && n != "none" {
			res = append(res, n)
		}
	}
	return res, nil
}
