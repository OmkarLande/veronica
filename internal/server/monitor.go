package server

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"sort"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/OmkarLande/veronica/internal/audit"
	"github.com/OmkarLande/veronica/internal/dockerx"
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
	for _, p := range s.store.Projects() {
		p := p
		if p.HealthURL != "" {
			out = append(out, probe{"project:" + p.ID + ":url", "url", p.Name + " · " + p.HealthURL, func(ctx context.Context) error { return httpProbe(ctx, p.HealthURL) }})
		}
		if p.Mode != "compose" && p.Current != "" {
			out = append(out, probe{"project:" + p.ID + ":container", "container", p.Name + " · container", func(ctx context.Context) error {
				hc, err := s.serverCtx(ctx, p.ServerID)
				if err != nil {
					return err
				}
				return containerHealth(hc, p.Current)
			}})
		}
	}
	for _, sv := range s.store.Services() {
		sv := sv
		if sv.Container == "" {
			continue
		}
		out = append(out, probe{"service:" + sv.ID, "container", sv.Name + " · service", func(ctx context.Context) error {
			hc, err := s.serverCtx(ctx, sv.ServerID)
			if err != nil {
				return err
			}
			return containerHealth(hc, sv.Container)
		}})
	}
	if slow {
		for _, sv := range s.store.Servers() {
			sv := sv
			out = append(out, probe{"server:" + sv.ID, "server", "server " + sv.Name, func(ctx context.Context) error {
				_, err := s.servers.Test(ctx, sv.ID)
				return err
			}})
		}
		for _, c := range s.store.DBConns() {
			c := c
			out = append(out, probe{"db:" + c.ID, "db", "database " + c.Name, func(ctx context.Context) error { return s.dbx.Ping(ctx, c) }})
		}
	}
	return out
}

// containerHealth fails when the container is not running or its healthcheck says unhealthy.
func containerHealth(ctx context.Context, name string) error {
	out, err := dockerx.Run(ctx, "inspect", "-f", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}", name)
	if err != nil {
		return fmt.Errorf("container %s not found", name)
	}
	st := strings.Fields(out)
	if len(st) == 0 || st[0] != "running" {
		return fmt.Errorf("container %s is not running", name)
	}
	if len(st) > 1 && st[1] == "unhealthy" {
		return fmt.Errorf("container %s is unhealthy", name)
	}
	return nil
}

func httpProbe(ctx context.Context, url string) error {
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "Veronica-health/1")
	resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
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
	writeJSON(w, s.mon.list())
}

// notifyRetries are the waits before the 2nd, 3rd and 4th delivery attempt.
var notifyRetries = []time.Duration{5 * time.Second, 30 * time.Second, 2 * time.Minute}

// notify sends one alert to every notification channel. Each channel retries on its own
// goroutine; a channel that still fails is written to the audit log.
func (s *Server) notify(ev notify.Event) { s.notifyProject("", ev) }

// notifyProject sends ev with the project's own notification settings (channels,
// events, template), falling back to the global ones for anything it doesn't set.
func (s *Server) notifyProject(projectID string, ev notify.Event) {
	var pn store.ProjectNotify
	if projectID != "" {
		if p, err := s.store.Project(projectID); err == nil {
			pn = p.Notify
		}
	}
	for _, a := range channelsFor(projectID, pn, s.store.Settings().Notify, s.store.Accounts("notify"), ev.Kind) {
		a := a
		go func() {
			err := sendWithRetry(notifyRetries, func() error {
				ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
				defer cancel()
				return notify.Send(ctx, a, ev)
			})
			if err != nil {
				log.Printf("notify %s: %v", a.Name, err)
				s.audit.Write(audit.Entry{User: "veronica", IP: "-", Action: "notify.failed", Target: a.Name, Detail: ev.Title + ": " + err.Error()})
			}
		}()
	}
}

// channelsFor returns the channels an event of kind goes to, each carrying the template
// to use. A project with channels of its own sends only to those; otherwise to the global
// ones. Its event switches and template win over the global ones.
func channelsFor(projectID string, pn store.ProjectNotify, global map[string]bool, accounts []store.Account, kind string) []store.Account {
	on, set := pn.Events[kind]
	if !set {
		on = notify.Enabled(global, kind)
	}
	if !on {
		return nil
	}
	owner := ""
	if projectID != "" && slices.ContainsFunc(accounts, func(a store.Account) bool { return a.Project == projectID }) {
		owner = projectID
	}
	var out []store.Account
	for _, a := range accounts {
		if a.Project != owner {
			continue
		}
		if pn.Template != "" {
			a.Template = pn.Template
		}
		out = append(out, a)
	}
	return out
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
