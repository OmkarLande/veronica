package pipeline

// Compose mode: Jenkins-style deploys for apps that already live on a server
// as a git checkout + docker compose file.
//
//	Checkout  on the server: git fetch + reset to the branch / commit
//	          (+ a local clone when tests or on: veronica stages need one)
//	[stages]  from veronica.yml
//	Build     docker compose build          (running containers untouched)
//	Deploy    docker compose up -d
//	Health    no crash loops / failed one-shots
//	Restore   on failure: previous commit back (+ rebuild/up if containers changed)

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/OmkarLande/veronica/internal/store"
)

var (
	RemoteDirRe   = regexp.MustCompile(`^/[A-Za-z0-9._/-]{1,250}$`)
	ComposeFileRe = regexp.MustCompile(`^[A-Za-z0-9._/-]{1,120}$`)
	ServiceNameRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,60}$`)
)

// RollbackRef marks a compose-mode rollback target.
const RollbackRef = "git:"

// ValidateCompose checks compose-mode settings before they reach a shell.
func ValidateCompose(dir, file, services, branch string) error {
	if !RemoteDirRe.MatchString(dir) || strings.Contains(dir, "..") {
		return errors.New("remote directory must be an absolute path like /home/deploy/myapp")
	}
	// Several files can be layered with ":" (like COMPOSE_FILE), e.g. base:prod.
	for _, f := range strings.Split(file, ":") {
		if file != "" && (!ComposeFileRe.MatchString(f) || strings.Contains(f, "..") || strings.HasPrefix(f, "/")) {
			return errors.New("compose file must be a relative path inside the directory (use a:b to layer several)")
		}
	}
	for _, s := range strings.Fields(services) {
		if !ServiceNameRe.MatchString(s) {
			return fmt.Errorf("invalid service name %q", s)
		}
	}
	if !BranchRe.MatchString(branch) || strings.HasPrefix(branch, "-") || strings.Contains(branch, "..") {
		return errors.New("invalid branch name")
	}
	return nil
}

type composeState struct {
	file, svc, prev, target string
	serverChanged           bool // checkout moved on the server
	containersChanged       bool // compose up ran
}

func (cs *composeState) compose() string {
	var b strings.Builder
	b.WriteString("docker compose")
	for _, f := range strings.Split(cs.file, ":") {
		b.WriteString(" -f ")
		b.WriteString(q(f))
	}
	return b.String()
}

// exports renders env as shell exports (values single-quoted).
func exports(env map[string]string) string {
	keys := make([]string, 0, len(env))
	for k := range env {
		if envKeyRe.MatchString(k) {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	var b strings.Builder
	for _, k := range keys {
		fmt.Fprintf(&b, "export %s=%s\n", k, q(env[k]))
	}
	return b.String()
}

func (rc *runCtx) remote(ctx context.Context, script string, w io.Writer) error {
	return rc.e.Remote.Run(ctx, rc.p.ServerID, script, w)
}

func (rc *runCtx) runCompose(ctx context.Context) error {
	p := rc.p
	if rc.e.Remote == nil || p.ServerID == "" {
		return errors.New("compose mode needs a remote server (add one under Servers)")
	}
	cs := &composeState{file: firstNonEmpty(p.ComposeFile, "docker-compose.yml")}
	if err := ValidateCompose(p.RemoteDir, cs.file, p.Services, rc.branch()); err != nil {
		return err
	}
	for _, s := range strings.Fields(p.Services) {
		cs.svc += " " + q(s)
	}
	if strings.HasPrefix(rc.j.Rollback, RollbackRef) {
		cs.target = strings.TrimPrefix(rc.j.Rollback, RollbackRef)
		if !shaRe.MatchString(cs.target) {
			return errors.New("invalid rollback commit")
		}
	}
	defer func() {
		if rc.dir != "" {
			_ = os.RemoveAll(rc.dir)
		}
	}()
	err := rc.composeStages(ctx, cs)
	if err != nil && cs.target == "" && cs.serverChanged && shaRe.MatchString(cs.prev) && !errors.Is(ctx.Err(), context.Canceled) {
		rc.failRunning(err)
		skipPending(rc.stages)
		if rerr := rc.composeRestore(ctx, cs); rerr != nil {
			return fmt.Errorf("%w; restoring %s also failed: %v", err, short(cs.prev), rerr)
		}
		return fmt.Errorf("%w; restored previous commit %s", err, short(cs.prev))
	}
	return err
}

func (rc *runCtx) composeStages(ctx context.Context, cs *composeState) (err error) {
	defer rc.recovered(&err) // here, so runCompose still restores the previous commit
	for i := 0; i < len(rc.stages); i++ {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		s := rc.stages[i]
		if s.Status != "pending" {
			continue
		}
		rc.begin(i)
		var err error
		switch s.Kind {
		case KCheckout:
			err = rc.composeCheckout(ctx, cs)
		case KTest:
			img, cmd := rc.p.TestImage, rc.p.TestCommand
			if rc.spec != nil {
				img, cmd = firstNonEmpty(rc.spec.Test.Image, img), firstNonEmpty(rc.spec.Test.Command, cmd)
			}
			err = rc.runTest(ctx, img, cmd)
		case KCustom:
			err = rc.runCustom(ctx, rc.specStage(s.Name), nil)
		case KBuild:
			err = rc.remote(ctx, rc.inDir(cs, cs.compose()+" build"+cs.svc), rc.log)
			if err != nil {
				err = errors.New("docker compose build failed (running containers were not touched)")
			}
		case KDeploy:
			cs.containersChanged = true
			err = rc.remote(ctx, rc.inDir(cs, cs.compose()+" up -d --remove-orphans"+cs.svc), rc.log)
			if err != nil {
				err = errors.New("docker compose up failed")
			}
		case KHealth:
			err = rc.composeHealth(ctx, cs)
		}
		if rc.end(i, err) != nil {
			return err
		}
	}
	return nil
}

// inDir wraps a command: set -e, cd into the app, export run env.
func (rc *runCtx) inDir(cs *composeState, cmd string) string {
	return "set -e\ncd " + q(rc.p.RemoteDir) + "\n" + exports(rc.env()) + cmd
}

// fetchFunc defines the shell function that updates the server's checkout. It logs in with the
// token saved in Veronica, only while git fetch runs, and falls back to the server's own login.
func (rc *runCtx) fetchFunc() string {
	env := map[string]string{}
	if r, err := remoteFor(rc.p.RepoURL, rc.p.GitToken); err == nil {
		for _, kv := range r.env() {
			k, v, _ := strings.Cut(kv, "=")
			env[k] = v
		}
	}
	if len(env) == 0 {
		return `fetch() { git fetch "$@"; }`
	}
	return "fetch() {\n(\n" + exports(env) + `git fetch "$@"` + "\n) || {\n" +
		`echo "git fetch with the token saved in Veronica failed, trying the server's own login"` + "\n" +
		`git fetch "$@"` + "\n}\n}"
}

func (rc *runCtx) composeCheckout(ctx context.Context, cs *composeState) error {
	p := rc.p
	var reset string
	switch {
	case cs.target != "":
		fmt.Fprintf(rc.log, "rolling back to %s\n", short(cs.target))
		reset = "git cat-file -e " + q(cs.target+"^{commit}") + " 2>/dev/null || fetch --prune origin\ngit reset --hard " + q(cs.target)
	case rc.j.Params.Ref != "":
		fmt.Fprintf(rc.log, "checking out commit %s (branch %s)\n", rc.j.Params.Ref, rc.branch())
		reset = "fetch --prune origin " + q(rc.branch()) + "\ngit cat-file -e " + q(rc.j.Params.Ref+"^{commit}") + " 2>/dev/null || fetch origin " + q(rc.j.Params.Ref) + "\ngit reset --hard " + q(rc.j.Params.Ref)
	default:
		fmt.Fprintf(rc.log, "updating %s on %s to latest %s\n", p.RemoteDir, p.ServerID, rc.branch())
		reset = "fetch --prune origin " + q(rc.branch()) + "\ngit reset --hard " + q("origin/"+rc.branch())
	}
	script := strings.Join([]string{
		"set -e", "cd " + q(p.RemoteDir),
		rc.fetchFunc(),
		`echo "VERONICA_PREV=$(git rev-parse HEAD)"`,
		reset,
		`echo "VERONICA_COMMIT=$(git rev-parse HEAD)"`,
		`echo "VERONICA_MSG=$(git log -1 --format=%s)"`,
		`echo "VERONICA_AUTHOR=$(git log -1 --format=%an)"`,
	}, "\n")
	var capture bytes.Buffer
	err := rc.remote(ctx, script, io.MultiWriter(rc.log, &capture))
	cs.prev, rc.commit = rc.recordMarkers(capture.String())
	if cs.prev != "" && rc.commit != "" && cs.prev != rc.commit {
		cs.serverChanged = true
	}
	if err != nil {
		cs.serverChanged = cs.prev != "" // reset may have half-run; restore is safe
		return errors.New("git update failed on the server")
	}
	rc.started() // a notification, so only now: if it panics, the checkout is still restored
	if cs.target != "" {
		return nil // rollbacks run the built-in stages only
	}

	// Pipeline file from the server checkout.
	var specOut bytes.Buffer
	_ = rc.remote(ctx, "cd "+q(p.RemoteDir)+" && for f in veronica.yml veronica.yaml veronica.json; do if [ -f \"$f\" ]; then echo \"VERONICA_SPEC=$f\"; cat \"$f\"; break; fi; done", &specOut)
	name := "default"
	if out := specOut.String(); strings.HasPrefix(out, "VERONICA_SPEC=") {
		first, body, _ := strings.Cut(out, "\n")
		file := strings.TrimPrefix(first, "VERONICA_SPEC=")
		sp, err := ParseSpec(file, []byte(body))
		if err != nil {
			return err
		}
		rc.spec, name = sp, file
		fmt.Fprintf(rc.log, "using %s\n", file)
		for _, s := range sp.Stages {
			if s.On == "server" && !p.HostSteps {
				return fmt.Errorf("stage %q uses on: server, which is off for this project (enable \"Allow host steps\" in project settings)", s.Name)
			}
			if s.On == "app" && !ServiceNameRe.MatchString(s.Service) {
				return fmt.Errorf("stage %q: on: app in compose mode needs service: <compose service>", s.Name)
			}
		}
	}
	_ = rc.e.store.UpdateDeployment(rc.j.DeployID, func(d *store.Deployment) { d.Pipeline = name })
	testCmd := p.TestCommand
	if rc.spec != nil {
		testCmd = firstNonEmpty(rc.spec.Test.Command, testCmd)
	}
	rc.setPlan(buildPlan(rc.spec, testCmd != "", false, true))

	// A local clone is only needed for tests / on: veronica stages.
	needLocal := false
	for _, s := range rc.stages {
		if s.Status == "pending" && s.Kind == KTest {
			needLocal = true
		}
		if s.Status == "pending" && s.Kind == KCustom {
			if st := rc.specStage(s.Name); st != nil && st.On == "veronica" {
				needLocal = true
			}
		}
	}
	if needLocal {
		if p.RepoURL == "" {
			return errors.New("tests / on: veronica stages run here and need the project's repo URL")
		}
		rc.dir = filepath.Join(rc.e.dataDir, "builds", p.Name+"-"+rc.j.DeployID)
		if err := cloneLocal(ctx, rc.log, p, rc.branch(), rc.commit, rc.dir); err != nil {
			return err
		}
	}
	return nil
}

func (rc *runCtx) recordMarkers(out string) (prev, commit string) {
	var msg, author string
	for _, l := range strings.Split(out, "\n") {
		switch {
		case strings.HasPrefix(l, "VERONICA_PREV="):
			prev = strings.TrimSpace(strings.TrimPrefix(l, "VERONICA_PREV="))
		case strings.HasPrefix(l, "VERONICA_COMMIT="):
			commit = strings.TrimSpace(strings.TrimPrefix(l, "VERONICA_COMMIT="))
		case strings.HasPrefix(l, "VERONICA_MSG="):
			msg = strings.TrimSpace(strings.TrimPrefix(l, "VERONICA_MSG="))
		case strings.HasPrefix(l, "VERONICA_AUTHOR="):
			author = strings.TrimSpace(strings.TrimPrefix(l, "VERONICA_AUTHOR="))
		}
	}
	if !shaRe.MatchString(prev) {
		prev = ""
	}
	if !shaRe.MatchString(commit) {
		commit = ""
	}
	_ = rc.e.store.UpdateDeployment(rc.j.DeployID, func(d *store.Deployment) {
		if prev != "" {
			d.PrevCommit = prev
		}
		if commit != "" {
			d.Commit = commit
		}
		if msg != "" && d.Trigger != "rollback" {
			d.Message = msg
		}
		if author != "" {
			d.Author = author
		}
	})
	return prev, commit
}

func (rc *runCtx) composeHealth(ctx context.Context, cs *composeState) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(6 * time.Second):
	}
	var ps bytes.Buffer
	if err := rc.remote(ctx, "cd "+q(rc.p.RemoteDir)+" && "+cs.compose()+` ps -a --format '{{.Service}}|{{.State}}|{{.ExitCode}}|{{.Status}}'`, &ps); err != nil {
		fmt.Fprintf(rc.log, "warning: could not read container states: %s\n", strings.TrimSpace(ps.String()))
		return nil
	}
	var bad []string
	sc := bufio.NewScanner(&ps)
	for sc.Scan() {
		f := strings.SplitN(sc.Text(), "|", 4)
		if len(f) < 4 {
			continue
		}
		fmt.Fprintf(rc.log, "  %-24s %s\n", f[0], f[3])
		if f[1] == "restarting" || f[1] == "created" || f[1] == "dead" || (f[1] == "exited" && f[2] != "0") {
			bad = append(bad, f[0])
		}
	}
	if len(bad) > 0 {
		return errors.New("unhealthy after deploy: " + strings.Join(bad, ", "))
	}
	return nil
}

const restoreTimeout = 15 * time.Minute

// composeRestore resets the checkout to the previous commit and, if
// containers were already recreated, rebuilds and restarts them.
func (rc *runCtx) composeRestore(ctx context.Context, cs *composeState) error {
	i := rc.addStage("Restore "+short(cs.prev), "restore")
	rc.begin(i)
	cmd := "git reset --hard " + q(cs.prev)
	if cs.containersChanged {
		cmd += "\n" + cs.compose() + " build" + cs.svc + "\n" + cs.compose() + " up -d --remove-orphans" + cs.svc
	}
	// Finishes even when the run was stopped, but a hung server must not hold the slot forever.
	rctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), restoreTimeout)
	defer cancel()
	err := rc.remote(rctx, "set -e\ncd "+q(rc.p.RemoteDir)+"\n"+cmd, rc.log)
	if err == nil {
		if cs.containersChanged {
			fmt.Fprintf(rc.log, "restored %s; the previous version is running again\n", short(cs.prev))
		} else {
			fmt.Fprintf(rc.log, "restored checkout to %s; running containers were never changed\n", short(cs.prev))
		}
	}
	rc.end(i, err)
	if err == nil {
		rc.stages[i].Status = "restored"
		rc.save()
	}
	return err
}

// composeApp runs a one-off container of a compose service (e.g. migrations).
func (rc *runCtx) composeApp(ctx context.Context, s *StageSpec) error {
	cs := &composeState{file: firstNonEmpty(rc.p.ComposeFile, "docker-compose.yml")}
	fmt.Fprintf(rc.log, "%s (one-off) $ %s\n", s.Service, s.Run)
	tctx, cancel := context.WithTimeout(ctx, s.timeout)
	defer cancel()
	// -e KEY (no value) forwards the exported value into the container.
	var pass strings.Builder
	keys := make([]string, 0)
	for k := range rc.env() {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		pass.WriteString(" -e " + q(k))
	}
	if err := rc.remote(tctx, rc.inDir(cs, cs.compose()+" run --rm -T --no-deps"+pass.String()+" --entrypoint sh "+q(s.Service)+" -c "+q(s.Run)), rc.log); err != nil {
		return errors.New("stage failed")
	}
	return nil
}

// composeHost runs a host shell command in the app directory (opt-in).
func (rc *runCtx) composeHost(ctx context.Context, s *StageSpec) error {
	if rc.p.Mode != "compose" {
		return errors.New("on: server is only for compose projects")
	}
	if !rc.p.HostSteps {
		return errors.New("on: server is off for this project (enable \"Allow host steps\")")
	}
	cs := &composeState{}
	fmt.Fprintf(rc.log, "%s $ %s\n", rc.p.ServerID, s.Run)
	tctx, cancel := context.WithTimeout(ctx, s.timeout)
	defer cancel()
	if err := rc.remote(tctx, rc.inDir(cs, "sh -c "+q(s.Run)), rc.log); err != nil {
		return errors.New("stage failed")
	}
	return nil
}
