// Package pipeline is Veronica's Jenkins-style CI/CD. Every run is a numbered
// build made of stages (Checkout → [custom] → Build → Deploy → Health → [custom]),
// each with its own status, duration and slice of the log. Stages can be
// customised per repo with veronica.yml (see spec.go). Two deploy modes:
//
//   - image:   clone here, build an image on the target server, start a new
//     container, health-check, switch traffic, remove the old one.
//   - compose: an app already checked out on a server; git fetch/reset,
//     docker compose build, up -d, health-check; failures restore the
//     previous commit automatically.
package pipeline

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/store"
)

const (
	jobTimeout  = 90 * time.Minute
	testTimeout = 20 * time.Minute
	keepImages  = 5
)

var (
	errCancelled = errors.New("cancelled")
	errPanicked  = errors.New("internal error, see the build log")
	errRouting   = errors.New("routing update failed, check which version is live")
)

// Remote runs shell scripts on managed servers (implemented by servers.Manager).
type Remote interface {
	Run(ctx context.Context, serverID, script string, w io.Writer) error
}

// Params are "build with parameters" values.
type Params struct {
	Branch string            // overrides the project branch for this run
	Ref    string            // exact commit (sha) to build
	Env    map[string]string // extra env for this run
}

// EnqueueOpts describes a run request.
type EnqueueOpts struct {
	Trigger  string // manual | webhook | rollback | mcp
	By       string // "raj", "raj via Claude" or "github"
	Commit   string // known commit (webhook)
	Message  string
	Rollback string // image tag (image mode) or RollbackRef+sha (compose mode)
	Params   Params
}

// job is saved as JSON when Veronica stops while it waits.
type job struct {
	DeployID  string
	ProjectID string
	Rollback  string
	Params    Params
}

type Engine struct {
	Remote      Remote
	HostFor     func(serverID string) string        // DOCKER_HOST for a server ("" = local)
	OnFailed    func(d store.Deployment, err error) // called when a run fails (not when cancelled)
	OnStarted   func(d store.Deployment)            // called once the commit is checked out
	OnSucceeded func(d store.Deployment)

	store     *store.Store
	dataDir   string
	network   string
	onRouting func(context.Context) error
	maxBuilds int

	mu       sync.Mutex
	queue    []job                // waiting, oldest first
	running  map[string]activeRun // by deployment ID
	draining bool                 // Veronica is stopping: start nothing new
}

// New returns an engine that runs up to maxBuilds jobs at once, and at least one.
func New(st *store.Store, dataDir, network string, maxBuilds int, onRouting func(context.Context) error) *Engine {
	e := &Engine{
		store: st, dataDir: dataDir, network: network, onRouting: onRouting,
		maxBuilds: max(1, maxBuilds), running: map[string]activeRun{},
	}
	_ = os.MkdirAll(e.logDir(), 0o700)
	_ = os.MkdirAll(filepath.Join(dataDir, "builds"), 0o700)
	return e
}

func (e *Engine) logDir() string { return filepath.Join(e.dataDir, "logs") }

func (e *Engine) LogPath(deployID string) string {
	return filepath.Join(e.logDir(), filepath.Base(deployID)+".log")
}

var (
	BranchRe = regexp.MustCompile(`^[A-Za-z0-9._/-]{1,100}$`)
	shaRe    = regexp.MustCompile(`^[0-9a-f]{7,40}$`)
)

// ValidateParams checks build parameters before they reach git or a shell.
func ValidateParams(p Params) error {
	if p.Branch != "" && (!BranchRe.MatchString(p.Branch) || strings.HasPrefix(p.Branch, "-") || strings.Contains(p.Branch, "..")) {
		return errors.New("invalid branch name")
	}
	if p.Ref != "" && !shaRe.MatchString(p.Ref) {
		return errors.New("commit must be a hex SHA (7–40 chars)")
	}
	for k, v := range p.Env {
		if !envKeyRe.MatchString(k) {
			return fmt.Errorf("invalid env name %q", k)
		}
		if strings.ContainsAny(v, "\n\r") {
			return fmt.Errorf("env %s may not contain newlines", k)
		}
	}
	return nil
}

// Enqueue schedules a run.
func (e *Engine) Enqueue(projectID string, o EnqueueOpts) (store.Deployment, error) {
	p, err := e.store.Project(projectID)
	if err != nil {
		return store.Deployment{}, err
	}
	if err := ValidateParams(o.Params); err != nil {
		return store.Deployment{}, err
	}
	// Held until the job is queued, so jobs line up in build number order and
	// Cancel finds every deployment the store shows as queued.
	e.mu.Lock()
	defer e.mu.Unlock()
	n, err := e.store.NextBuildNumber(projectID)
	if err != nil {
		return store.Deployment{}, err
	}
	branch := o.Params.Branch
	if branch == "" {
		branch = p.Branch
	}
	mode := p.Mode
	if mode == "" {
		mode = "image"
	}
	var keys []string
	for k := range o.Params.Env {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	image := ""
	if o.Rollback != "" && !strings.HasPrefix(o.Rollback, RollbackRef) {
		image = o.Rollback
	}
	plan := buildPlan(nil, p.TestCommand != "", o.Rollback != "", mode == "compose")
	d := store.Deployment{
		ID: secure.RandomToken(6), ProjectID: projectID, Number: n, Trigger: o.Trigger, By: o.By,
		Commit: o.Commit, Message: o.Message, Image: image, Status: "queued", CreatedAt: time.Now().UTC(),
		Branch: branch, Ref: o.Params.Ref, EnvKeys: keys, Mode: mode, ServerID: p.ServerID,
		Stages: stagesFor(plan),
	}
	full := len(e.queue) >= maxQueue
	if full {
		d.Status, d.Error, d.FinishedAt = "failed", "queue full", d.CreatedAt
	}
	stored := d // the store keeps the pointer
	if err := e.store.AddDeployment(&stored); err != nil {
		return store.Deployment{}, err
	}
	if full {
		return d, errors.New("deploy queue is full")
	}
	e.queue = append(e.queue, job{DeployID: d.ID, ProjectID: projectID, Rollback: o.Rollback, Params: o.Params})
	e.dispatch()
	return d, nil
}

func stagesFor(plan []planStage) []store.Stage {
	out := make([]store.Stage, len(plan))
	for i, p := range plan {
		out[i] = store.Stage{Name: p.Name, Kind: p.Kind, Status: "pending"}
	}
	return out
}

// ---------------------------------------------------------------- run

// run gets the project as dispatch saw it, so an edit can't move the run to another target.
func (e *Engine) run(ctx context.Context, j job, p store.Project) {
	d, err := e.store.Deployment(j.DeployID)
	if err != nil {
		return // trimmed from the history while it waited, or deleted with its project
	}
	f, err := os.OpenFile(e.LogPath(j.DeployID), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		e.finish(j.DeployID, err)
		return
	}
	closeLog := sync.OnceFunc(func() { f.Close() })
	defer closeLog() // for a panic below
	p.GitToken = gitTokenFor(p, e.store.Settings().GitToken)
	cw := &countWriter{w: f}
	log := &maskWriter{w: cw}
	if r, err := remoteFor(p.RepoURL, p.GitToken); err == nil {
		log.add(r.password)
	}
	rc := &runCtx{e: e, j: j, p: p, cw: cw, log: log, mask: log, stages: slices.Clone(d.Stages)}
	_ = e.store.UpdateDeployment(j.DeployID, func(x *store.Deployment) { x.Status = "running" })
	fmt.Fprintf(log, "Build #%d · %s · %s mode", d.Number, p.Name, d.Mode)
	if p.ServerID != "" {
		fmt.Fprintf(log, " · server %s", p.ServerID)
	}
	fmt.Fprintf(log, " · branch %s · by %s\n", d.Branch, firstNonEmpty(d.By, d.Trigger))

	err = rc.runStages(ctx)
	if err != nil {
		if errors.Is(err, errPanicked) || errors.Is(err, errRouting) {
			// needs a look, so it counts as failed even when the job was cancelled too
		} else if errors.Is(ctx.Err(), context.Canceled) {
			err = errCancelled
		} else if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			err = errors.New("timed out")
		}
		rc.failRunning(err)
		skipPending(rc.stages)
	}
	switch err {
	case nil:
		fmt.Fprintf(log, "\n✔ Build #%d complete. Veronica out.\n", d.Number)
	case errCancelled:
		fmt.Fprintf(log, "\n✖ Build #%d cancelled\n", d.Number)
	default:
		fmt.Fprintf(log, "\n✖ Build #%d failed: %v\n", d.Number, err)
	}
	rc.save()
	closeLog() // before the status says the job ended, so nobody finds the log still open
	e.finish(j.DeployID, err)
}

func (rc *runCtx) runStages(ctx context.Context) (err error) {
	defer rc.recovered(&err)
	if rc.p.Mode == "compose" {
		return rc.runCompose(ctx)
	}
	return rc.runImage(ctx)
}

// recovered, when deferred, turns a panic into an error, so a bug fails one build and
// not all of Veronica. The log gets the stack without the panic value, which could
// hold a secret the mask doesn't know.
func (rc *runCtx) recovered(err *error) {
	if recover() != nil {
		fmt.Fprintf(rc.log, "\nVeronica hit an internal error:\n%s", debug.Stack())
		*err = errPanicked
	}
}

func (e *Engine) finish(id string, err error) {
	_ = e.store.UpdateDeployment(id, func(d *store.Deployment) {
		d.FinishedAt = time.Now().UTC()
		switch err {
		case nil:
			d.Status = "success"
		case errCancelled:
			d.Status = "cancelled"
		default:
			d.Status, d.Error = "failed", err.Error()
		}
	})
	d, derr := e.store.Deployment(id)
	if derr != nil {
		return
	}
	if err != nil && err != errCancelled && e.OnFailed != nil {
		e.OnFailed(d, err)
	}
	if err == nil && e.OnSucceeded != nil {
		e.OnSucceeded(d)
	}
}

// started reports the checked-out build to OnStarted.
func (rc *runCtx) started() {
	if rc.e.OnStarted == nil {
		return
	}
	if d, err := rc.e.store.Deployment(rc.j.DeployID); err == nil {
		rc.e.OnStarted(d)
	}
}

// ---------------------------------------------------------------- stages

type runCtx struct {
	e      *Engine
	j      job
	p      store.Project
	cw     *countWriter
	log    io.Writer
	mask   *maskWriter // secrets added here are hidden from the log
	stages []store.Stage
	spec   *Spec
	dir    string // local checkout (if any)
	commit string
}

func (rc *runCtx) save() {
	st := append([]store.Stage(nil), rc.stages...)
	_ = rc.e.store.UpdateDeployment(rc.j.DeployID, func(d *store.Deployment) { d.Stages = st })
}

// setPlan replaces not-yet-started stages with a new plan (after the
// pipeline file is read during Checkout).
func (rc *runCtx) setPlan(plan []planStage) {
	var kept []store.Stage
	for _, s := range rc.stages {
		if s.Status != "pending" {
			kept = append(kept, s)
		}
	}
	for _, p := range plan[len(kept):] {
		kept = append(kept, store.Stage{Name: p.Name, Kind: p.Kind, Status: "pending"})
	}
	rc.stages = kept
	rc.save()
}

func (rc *runCtx) begin(i int) {
	rc.stages[i].Status = "running"
	rc.stages[i].Started = time.Now().UTC()
	fmt.Fprintf(rc.log, "\n▶ [%s] %s\n", time.Now().Format("15:04:05"), rc.stages[i].Name)
	rc.stages[i].From = rc.cw.n
	rc.save()
}

func (rc *runCtx) end(i int, err error) error {
	rc.stages[i].To = rc.cw.n
	rc.stages[i].Finished = time.Now().UTC()
	if err != nil {
		rc.stages[i].Status = "failed"
		rc.stages[i].Error = err.Error()
	} else {
		rc.stages[i].Status = "success"
	}
	rc.save()
	return err
}

func (rc *runCtx) addStage(name, kind string) int {
	rc.stages = append(rc.stages, store.Stage{Name: name, Kind: kind, Status: "pending"})
	rc.save()
	return len(rc.stages) - 1
}

func (rc *runCtx) failRunning(err error) {
	for i := range rc.stages {
		if rc.stages[i].Status == "running" {
			rc.stages[i].Status = "failed"
			rc.stages[i].Error = err.Error()
			rc.stages[i].To = rc.cw.n
			rc.stages[i].Finished = time.Now().UTC()
		}
	}
}

func skipPending(stages []store.Stage) {
	for i := range stages {
		if stages[i].Status == "pending" {
			stages[i].Status = "skipped"
		}
	}
}

// env merges pipeline env and parameter env (parameters win).
func (rc *runCtx) env() map[string]string {
	out := map[string]string{}
	if rc.spec != nil {
		for k, v := range rc.spec.Env {
			out[k] = v
		}
	}
	for k, v := range rc.j.Params.Env {
		out[k] = v
	}
	return out
}

func (rc *runCtx) branch() string { return firstNonEmpty(rc.j.Params.Branch, rc.p.Branch) }

// ---------------------------------------------------------------- helpers

type countWriter struct {
	w  io.Writer
	mu sync.Mutex
	n  int64
}

func (c *countWriter) Write(b []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	n, err := c.w.Write(b)
	c.n += int64(n)
	return n, err
}

// gitTokenFor picks the token for cloning p: its own, else the global one.
// The global token is a GitHub credential, so it is only used for github.com.
func gitTokenFor(p store.Project, global string) string {
	if p.GitToken != "" {
		return p.GitToken
	}
	if u, err := url.Parse(p.RepoURL); err == nil && strings.EqualFold(u.Hostname(), "github.com") {
		return global
	}
	return ""
}

// gitRemote is a repo address with its credentials split off, so they never reach
// the clone address that git saves in .git/config.
type gitRemote struct {
	url, origin    string // origin is scheme://host, the only place the credentials go
	user, password string
}

// remoteFor parses repo. token wins over credentials written into the address itself.
func remoteFor(repo, token string) (gitRemote, error) {
	u, err := url.Parse(repo)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return gitRemote{}, errors.New("repo URL must look like https://host/owner/repo")
	}
	r := gitRemote{origin: u.Scheme + "://" + u.Host}
	if u.User != nil {
		r.user = u.User.Username()
		r.password, _ = u.User.Password()
	}
	if token != "" {
		r.user, r.password = "x-access-token", token
	}
	u.User = nil
	r.url = u.String()
	return r, nil
}

// credentialHelper answers git's "get" from the environment. git calls it only when
// the server asks for a login, so public repos never see the token.
const credentialHelper = `!f() { test "$1" = get && printf 'username=%s\npassword=%s\n' "$VERONICA_GIT_USER" "$VERONICA_GIT_PASSWORD"; }; f`

// env returns the variables that let one git command log in to the remote.
func (r gitRemote) env() []string {
	if r.user == "" && r.password == "" {
		return nil
	}
	return []string{
		"GIT_CONFIG_COUNT=2",
		"GIT_CONFIG_KEY_0=credential.helper", "GIT_CONFIG_VALUE_0=", // drop helpers that could store it
		"GIT_CONFIG_KEY_1=credential." + r.origin + ".helper", "GIT_CONFIG_VALUE_1=" + credentialHelper,
		"VERONICA_GIT_USER=" + r.user, "VERONICA_GIT_PASSWORD=" + r.password,
	}
}

func git(ctx context.Context, w io.Writer, dir string, env []string, args ...string) error {
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = dir
	cmd.Env = append(append(os.Environ(), "GIT_TERMINAL_PROMPT=0"), env...)
	cmd.Stdout, cmd.Stderr = w, w
	return cmd.Run()
}

func gitOut(ctx context.Context, dir string, args ...string) string {
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = dir
	b, _ := cmd.Output()
	return strings.TrimSpace(string(b))
}

// cloneLocal clones branch (and checks out ref if given) into dir.
func cloneLocal(ctx context.Context, log io.Writer, p store.Project, branch, ref, dir string) error {
	remote, err := remoteFor(p.RepoURL, p.GitToken)
	if err != nil {
		return err
	}
	env := remote.env()
	fmt.Fprintf(log, "git clone %s (branch %s)\n", remote.url, branch)
	if err := git(ctx, log, "", env, "clone", "--depth", "50", "--branch", branch, "--single-branch", remote.url, dir); err != nil {
		_ = os.RemoveAll(dir)
		fmt.Fprintln(log, "shallow clone failed, retrying full clone…")
		if err := git(ctx, log, "", env, "clone", "--branch", branch, "--single-branch", remote.url, dir); err != nil {
			return errors.New("clone failed")
		}
	}
	if ref != "" {
		if gitOut(ctx, dir, "cat-file", "-t", ref) != "commit" {
			_ = git(ctx, log, dir, env, "fetch", "origin", ref)
		}
		if err := git(ctx, log, dir, nil, "-c", "advice.detachedHead=false", "checkout", ref); err != nil {
			return fmt.Errorf("commit %s not found on %s", ref, branch)
		}
	}
	return nil
}

// readSpec loads the first pipeline file present in dir. A link that leaves the
// checkout is an error.
func readSpec(dir string) (*Spec, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	for _, name := range SpecFiles {
		f, err := root.Open(name)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
		b, err := io.ReadAll(f)
		f.Close()
		if err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
		return ParseSpec(name, b)
	}
	return nil, nil
}

func short(s string) string {
	if len(s) > 7 {
		return s[:7]
	}
	if s == "" {
		return "manual"
	}
	return s
}

func firstNonEmpty(v ...string) string {
	for _, s := range v {
		if strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

// safeRel checks only the text of a path; insideRepo also follows links.
func safeRel(p string) bool {
	c := filepath.Clean(p)
	return !filepath.IsAbs(c) && c != ".." && !strings.HasPrefix(c, "../")
}

// insideRepo follows links in rel and returns its real path, or an error when that is
// outside dir. Call it right before using the path: build stages can add links.
func insideRepo(dir, rel string) (string, error) {
	root, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return "", errors.New("the checkout is missing")
	}
	p, err := filepath.EvalSymlinks(filepath.Join(root, rel))
	if err != nil {
		return "", fmt.Errorf("%s: not found in the repo", rel)
	}
	if p != root && !strings.HasPrefix(p, root+string(filepath.Separator)) {
		return "", fmt.Errorf("%s: must stay inside the repo", rel)
	}
	return p, nil
}

func q(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// maskWriter replaces known secret values with **** before they reach the log.
// A value split across two writes isn't caught; stages write whole lines in practice.
type maskWriter struct {
	w       io.Writer
	mu      sync.Mutex
	secrets []string
}

func (m *maskWriter) add(secret string) {
	if secret == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.secrets {
		if s == secret {
			return
		}
	}
	m.secrets = append(m.secrets, secret)
}

func (m *maskWriter) Write(b []byte) (int, error) {
	m.mu.Lock()
	s := string(b)
	for _, secret := range m.secrets {
		s = strings.ReplaceAll(s, secret, "****")
	}
	m.mu.Unlock()
	if _, err := m.w.Write([]byte(s)); err != nil {
		return 0, err
	}
	return len(b), nil
}

// secretEnv returns the project env vars veronica.yml lists under secrets and
// registers their values with the log mask. A listed secret that isn't set is
// left out with a warning, so only the step that needs it fails, not every stage.
func (rc *runCtx) secretEnv() map[string]string {
	out := map[string]string{}
	if rc.spec == nil {
		return out
	}
	for _, name := range rc.spec.Secrets {
		v := rc.p.Env[name]
		if v == "" {
			fmt.Fprintf(rc.log, "warning: secret %s is listed in %s but not set in the project's env\n", name, rc.spec.File)
			continue
		}
		rc.mask.add(v)
		out[name] = v
	}
	return out
}
