package server

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os/exec"
	"regexp"
	"runtime/debug"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/OmkarLande/veronica/internal/audit"
	"github.com/OmkarLande/veronica/internal/dockerx"
	"github.com/OmkarLande/veronica/internal/netguard"
	"github.com/OmkarLande/veronica/internal/notify"
	"github.com/OmkarLande/veronica/internal/store"
)

// Health monitor: every minute it probes each project's health URL and container,
// every fifth minute each remote server and database. A check turns "down" after
// failsToDown consecutive failures and notifies once; recovery notifies once.
// State is in memory only: a restart starts everything over as "pending".

const failsToDown = 3

// Check is one monitored thing and its current state.
type Check struct {
	Key     string    `json:"key"`  // project:<id>:url | project:<id>:container | server:<id> | db:<id>
	Kind    string    `json:"kind"` // url | container | server | db
	Name    string    `json:"name"`
	Status  string    `json:"status"` // ok | down | pending
	Detail  string    `json:"detail,omitempty"`
	Fails   int       `json:"fails"`
	Since   time.Time `json:"since"`
	LastRun time.Time `json:"lastRun"`
}

type probe struct {
	key, kind, name string
	run             func(ctx context.Context) error
}

type monitor struct {
	mu     sync.Mutex
	checks map[string]*Check
}

func (s *Server) startMonitor() {
	s.mon = &monitor{checks: map[string]*Check{}}
	go func() {
		time.Sleep(30 * time.Second) // let Caddy and the pipeline settle after a restart
		for n := 0; ; n++ {
			s.runProbes(s.probes(n%5 == 0))
			time.Sleep(time.Minute)
		}
	}()
}

func (s *Server) probes(slow bool) []probe {
	var out []probe
	servers := map[string]*inspection{}
	container := func(key, name, serverID, container string) {
		in := servers[serverID]
		if in == nil {
			in = &inspection{}
			servers[serverID] = in
		}
		in.names = append(in.names, container)
		out = append(out, probe{key, "container", name, func(ctx context.Context) error {
			hc, err := s.serverCtx(ctx, serverID)
			if err != nil {
				return err
			}
			return in.health(hc, container)
		}})
	}
	for _, p := range s.store.Projects() {
		if p.HealthURL != "" {
			out = append(out, probe{"project:" + p.ID + ":url", "url", p.Name + " · " + p.HealthURL, func(ctx context.Context) error { return httpProbe(ctx, p.HealthURL) }})
		}
		if p.Mode != "compose" && p.Current != "" {
			container("project:"+p.ID+":container", p.Name+" · container", p.ServerID, p.Current)
		}
	}
	for _, sv := range s.store.Services() {
		if sv.Container != "" {
			container("service:"+sv.ID, sv.Name+" · service", sv.ServerID, sv.Container)
		}
	}
	if slow {
		for _, sv := range s.store.Servers() {
			out = append(out, probe{"server:" + sv.ID, "server", "server " + sv.Name, func(ctx context.Context) error {
				_, err := s.servers.Test(ctx, sv.ID)
				return err
			}})
		}
		for _, c := range s.store.DBConns() {
			out = append(out, probe{"db:" + c.ID, "db", "database " + c.Name, func(ctx context.Context) error { return s.dbx.Ping(ctx, c) }})
		}
	}
	return out
}

// inspection reads the state of one server's containers with a single docker call, made by
// the first probe that needs it.
type inspection struct {
	names []string
	once  sync.Once
	state map[string][]string // by container: its status, then its healthcheck's if it has one
	gone  map[string]bool     // containers docker said don't exist
	err   error               // set when docker failed; every project on the server sees it, so no docker output
}

var noSuchContainer = regexp.MustCompile(`(?i)no such container: (\S+)`)

// health fails when the container is not running or its healthcheck says unhealthy.
func (in *inspection) health(ctx context.Context, name string) error {
	in.once.Do(func() {
		args := []string{"container", "inspect", "-f", "{{.Name}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"}
		// One missing container is an error, but docker still prints the others.
		out, err := dockerx.Command(ctx, append(args, in.names...)...).Output()
		in.state, in.gone = map[string][]string{}, map[string]bool{}
		for _, line := range strings.Split(string(out), "\n") {
			if f := strings.Fields(line); len(f) > 1 && f[0][0] == '/' {
				in.state[f[0][1:]] = f[1:]
			}
		}
		if err == nil {
			return
		}
		in.err = errors.New("docker is unavailable")
		if ctx.Err() != nil {
			in.err = errors.New("docker did not answer in time")
		}
		why := err.Error()
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			for _, line := range strings.Split(string(exit.Stderr), "\n") {
				if m := noSuchContainer.FindStringSubmatch(line); m != nil {
					in.gone[m[1]] = true
				} else if line = strings.TrimSpace(line); line != "" {
					why = line
				}
			}
		}
		for _, n := range in.names {
			if in.state[n] == nil && !in.gone[n] {
				log.Printf("monitor: docker inspect failed (host %q): %s", dockerx.HostOf(ctx), why)
				return
			}
		}
	})
	st, ok := in.state[name]
	switch {
	case !ok && in.err != nil && !in.gone[name]:
		return fmt.Errorf("could not check container %s: %v", name, in.err)
	case !ok:
		return fmt.Errorf("container %s not found", name)
	case st[0] != "running":
		return fmt.Errorf("container %s is not running", name)
	case len(st) > 1 && st[1] == "unhealthy":
		return fmt.Errorf("container %s is unhealthy", name)
	}
	return nil
}

// Health URLs are typed in by people, so they may not reach the control network.
var healthClient = netguard.Client(netguard.NoControl, 10*time.Second)

func httpProbe(ctx context.Context, url string) error {
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "Veronica-health/1")
	resp, err := healthClient.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode >= 400 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return nil
}

func (s *Server) runProbes(ps []probe) {
	var wg sync.WaitGroup
	sem := make(chan struct{}, 6)
	seen := map[string]bool{}
	for _, p := range ps {
		seen[p.key] = true
		wg.Add(1)
		sem <- struct{}{}
		go func(p probe) {
			defer wg.Done()
			defer func() { <-sem }()
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			s.mon.record(p, p.run(ctx), func(ev notify.Event) { s.notifyProject(projectOfProbe(p.key), ev) })
		}(p)
	}
	wg.Wait()
	s.mon.mu.Lock()
	for k, c := range s.mon.checks { // drop checks of deleted things; slow checks only exist on slow ticks
		if !seen[k] && (c.Kind == "url" || c.Kind == "container") {
			delete(s.mon.checks, k)
		}
	}
	s.mon.mu.Unlock()
}

// record applies one probe result and calls send on a down or recovered transition.
func (m *monitor) record(p probe, err error, send func(notify.Event)) {
	m.mu.Lock()
	c := m.checks[p.key]
	if c == nil {
		c = &Check{Key: p.key, Kind: p.kind, Status: "pending", Since: time.Now()}
		m.checks[p.key] = c
	}
	c.Name, c.LastRun = p.name, time.Now()
	var ev *notify.Event
	if err == nil {
		if c.Status == "down" {
			d := fmt.Sprintf("Back up after %s down.", time.Since(c.Since).Round(time.Second))
			ev = &notify.Event{Kind: "recovered", Name: p.name, Detail: d, Title: "✅ Recovered: " + p.name, Body: d}
		}
		if c.Status != "ok" {
			c.Since = time.Now()
		}
		c.Status, c.Fails, c.Detail = "ok", 0, ""
	} else {
		c.Fails++
		c.Detail = err.Error()
		if c.Fails >= failsToDown && c.Status != "down" {
			c.Status, c.Since = "down", time.Now()
			ev = &notify.Event{Kind: "down", Name: p.name, Detail: err.Error(), Title: "🔴 Down: " + p.name, Body: fmt.Sprintf("%d checks in a row failed: %v", c.Fails, err)}
		}
	}
	m.mu.Unlock()
	if ev != nil {
		send(*ev)
	}
}

func (m *monitor) list() []Check {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []Check{}
	for _, c := range m.checks {
		out = append(out, *c)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	return out
}

func (s *Server) healthList(w http.ResponseWriter, r *http.Request) {
	out := []Check{}
	for _, c := range s.mon.list() {
		if seesCheck(actorOf(r).User, c.Key) {
			out = append(out, c)
		}
	}
	writeJSON(w, out)
}

// notifyRetries are the waits before the 2nd, 3rd and 4th delivery attempt.
var notifyRetries = []time.Duration{5 * time.Second, 30 * time.Second, 2 * time.Minute}

// notify sends one alert to every notification channel. Each channel retries on its own
// goroutine; a channel that still fails is written to the audit log.
func (s *Server) notify(ev notify.Event) { s.notifyProject("", ev) }

// notifyProject sends ev with the project's own notification settings, falling back to
// the global ones for anything it doesn't set.
func (s *Server) notifyProject(projectID string, ev notify.Event) {
	template := ""
	if p, err := s.store.Project(projectID); err == nil {
		template = p.Notify.Template
	}
	for _, c := range s.notes.Route(projectID, template, ev.Kind) {
		s.sending.Add(1)
		go func() {
			defer s.sending.Add(-1)
			defer func() {
				if recover() != nil { // the panic value could hold a secret
					log.Printf("notify %s: internal error\n%s", c.Name, debug.Stack())
				}
			}()
			err := sendWithRetry(notifyRetries, func() error {
				ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
				defer cancel()
				return notify.Send(ctx, c, ev)
			})
			if err != nil {
				log.Printf("notify %s: %v", c.Name, err)
				s.audit.Write(audit.Entry{User: "veronica", IP: "-", Action: "notify.failed", Target: c.Name, Detail: ev.Title + ": " + err.Error()})
			}
		}()
	}
}

// projectOfProbe returns the project ID of a "project:<id>:..." health check key.
func projectOfProbe(key string) string {
	if rest, ok := strings.CutPrefix(key, "project:"); ok {
		id, _, _ := strings.Cut(rest, ":")
		return id
	}
	return ""
}

// sendWithRetry calls send, waiting delays[i] before retry i, and returns the last error.
func sendWithRetry(delays []time.Duration, send func() error) error {
	err := send()
	for _, d := range delays {
		if err == nil {
			return nil
		}
		time.Sleep(d)
		err = send()
	}
	return err
}

// notifyBuildStarted is the pipeline's start hook: commit author and env variable
// names, never their values.
func (s *Server) notifyBuildStarted(d store.Deployment) {
	name, keys := d.ProjectID, map[string]bool{}
	if p, e := s.store.Project(d.ProjectID); e == nil {
		name = p.Name
		for k := range p.Env {
			keys[k] = true
		}
	}
	for _, k := range d.EnvKeys {
		keys[k] = true
	}
	env := []string{}
	for k := range keys {
		env = append(env, k+"=•••")
	}
	sort.Strings(env)
	if len(env) == 0 {
		env = append(env, "none")
	}
	commit := d.Commit
	if len(commit) > 7 {
		commit = commit[:7]
	}
	detail := fmt.Sprintf("Commit %s by %s: %s", commit, firstOf(d.Author, "unknown"), d.Message)
	body := detail + "\nEnv: " + strings.Join(env, ", ")
	s.notifyProject(d.ProjectID, notify.Event{Kind: "build_started", Name: name, Detail: detail, Title: fmt.Sprintf("🔨 Build started: %s #%d", name, d.Number), Body: body})
}

func (s *Server) notifyDeploySucceeded(d store.Deployment) {
	name := d.ProjectID
	if p, e := s.store.Project(d.ProjectID); e == nil {
		name = p.Name
	}
	detail := fmt.Sprintf("Took %s.", d.FinishedAt.Sub(d.CreatedAt).Round(time.Second))
	title := fmt.Sprintf("✅ Deployed: %s #%d", name, d.Number)
	if !deploys(d) {
		title = fmt.Sprintf("✅ Pipeline passed: %s #%d", name, d.Number)
	}
	s.notifyProject(d.ProjectID, notify.Event{Kind: "deploy_ok", Name: name, Detail: detail, Title: title, Body: detail})
}

// deploys reports whether a run's plan deploys anything; CI-only pipelines don't.
func deploys(d store.Deployment) bool {
	for _, st := range d.Stages {
		if st.Kind == "deploy" {
			return true
		}
	}
	return false
}

func firstOf(v ...string) string {
	for _, x := range v {
		if x != "" {
			return x
		}
	}
	return ""
}

// notifyDeployFailed is the pipeline's failure hook.
func (s *Server) notifyDeployFailed(d store.Deployment, err error) {
	name := d.ProjectID
	if p, e := s.store.Project(d.ProjectID); e == nil {
		name = p.Name
	}
	title := fmt.Sprintf("❌ Deploy failed: %s #%d", name, d.Number)
	if !deploys(d) {
		title = fmt.Sprintf("❌ Pipeline failed: %s #%d", name, d.Number)
	}
	s.notifyProject(d.ProjectID, notify.Event{Kind: "deploy_failed", Name: name, Detail: err.Error(), Title: title, Body: err.Error()})
}
