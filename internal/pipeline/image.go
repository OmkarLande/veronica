package pipeline

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/OmkarLande/veronica/internal/dockerx"
	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/internal/templates"
)

func (e *Engine) hostCtx(ctx context.Context, p store.Project) context.Context {
	if e.HostFor == nil {
		return ctx
	}
	return dockerx.WithHost(ctx, e.HostFor(p.ServerID))
}

// removeContainer cleans up on ctx's host, even when ctx is cancelled, but never waits long.
func removeContainer(ctx context.Context, name string) {
	cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	defer cancel()
	_ = dockerx.Remove(cctx, name)
}

// ensureNetwork tries twice: when two runs both find the network missing, the one
// that loses the race to create it finds it the second time.
func (e *Engine) ensureNetwork(ctx context.Context) error {
	if dockerx.EnsureNetwork(ctx, e.network) == nil {
		return nil
	}
	return dockerx.EnsureNetwork(ctx, e.network)
}

// image-mode state carried between stages
type imageState struct {
	image      string
	dockerfile string
	buildCtx   string
	newCont    string // removed when the run ends, so empty once traffic may reach it
	testImage  string
	testCmd    string
	buildArgs  []string // NAME=value, only for preset Dockerfiles
}

func (rc *runCtx) runImage(ctx context.Context) error {
	e, p := rc.e, rc.p
	st := &imageState{image: rc.j.Rollback, dockerfile: firstNonEmpty(p.Dockerfile, "Dockerfile"),
		buildCtx: firstNonEmpty(p.Context, "."), testImage: p.TestImage, testCmd: p.TestCommand}
	defer func() {
		if st.newCont != "" {
			removeContainer(e.hostCtx(ctx, p), st.newCont)
		}
		if rc.dir != "" {
			_ = os.RemoveAll(rc.dir)
		}
	}()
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
			err = rc.imageCheckout(ctx, st)
		case KTest:
			err = rc.runTest(ctx, st.testImage, st.testCmd)
		case KCustom:
			err = rc.runCustom(ctx, rc.specStage(s.Name), st)
		case KBuild:
			st.image = fmt.Sprintf("veronica/%s:%s-%s", p.Name, short(rc.commit), rc.j.DeployID[:6])
			err = rc.buildImage(ctx, st)
		case KDeploy:
			if rc.j.Rollback != "" {
				fmt.Fprintf(rc.log, "rolling back to %s\n", st.image)
			}
			st.newCont, err = e.startContainer(e.hostCtx(ctx, p), rc, st.image)
		case KHealth:
			err = e.healthAndSwitch(e.hostCtx(ctx, p), rc, st)
		}
		if rc.end(i, err) != nil {
			return err
		}
	}
	e.pruneImages(e.hostCtx(ctx, p), rc, p.Name)
	return nil
}

// buildImage runs docker build on the checkout and records the image.
func (rc *runCtx) buildImage(ctx context.Context, st *imageState) error {
	e, p := rc.e, rc.p
	dockerfile, err := insideRepo(rc.dir, st.dockerfile)
	if err != nil {
		return fmt.Errorf("dockerfile %w", err)
	}
	buildCtx, err := insideRepo(rc.dir, st.buildCtx)
	if err != nil {
		return fmt.Errorf("context %w", err)
	}
	fmt.Fprintf(rc.log, "docker build -t %s\n", st.image)
	args := []string{"build", "-t", st.image, "-f", dockerfile,
		"--label", "veronica.project=" + p.Name, "--label", "veronica.commit=" + rc.commit}
	for _, kv := range st.buildArgs {
		args = append(args, "--build-arg", kv)
	}
	if err := dockerx.Stream(e.hostCtx(ctx, p), rc.log, rc.dir, append(args, buildCtx)...); err != nil {
		return errors.New("image build failed")
	}
	_ = e.store.UpdateDeployment(rc.j.DeployID, func(d *store.Deployment) { d.Image = st.image })
	return nil
}

func (rc *runCtx) imageCheckout(ctx context.Context, st *imageState) error {
	p := rc.p
	rc.dir = filepath.Join(rc.e.dataDir, "builds", p.Name+"-"+rc.j.DeployID)
	if err := cloneLocal(ctx, rc.log, p, rc.branch(), rc.j.Params.Ref, rc.dir); err != nil {
		return err
	}
	rc.commit = gitOut(ctx, rc.dir, "rev-parse", "HEAD")
	msg := gitOut(ctx, rc.dir, "log", "-1", "--format=%s")
	author := gitOut(ctx, rc.dir, "log", "-1", "--format=%an")
	fmt.Fprintf(rc.log, "commit %s — %s\n", short(rc.commit), msg)
	_ = rc.e.store.UpdateDeployment(rc.j.DeployID, func(d *store.Deployment) { d.Commit = rc.commit; d.Message = msg; d.Author = author })
	rc.started()

	sp, err := readSpec(rc.dir)
	if err != nil {
		return err
	}
	rc.spec = sp
	name := "default"
	if sp != nil {
		name = sp.File
		fmt.Fprintf(rc.log, "using %s\n", sp.File)
		st.dockerfile = firstNonEmpty(sp.Dockerfile, st.dockerfile)
		st.buildCtx = firstNonEmpty(sp.Context, st.buildCtx)
		st.testImage = firstNonEmpty(sp.Test.Image, st.testImage)
		st.testCmd = firstNonEmpty(sp.Test.Command, st.testCmd)
		if sp.Port > 0 && sp.Port != p.Port {
			rc.p.Port = sp.Port
			_ = rc.e.store.UpdateProject(p.ID, func(x *store.Project) { x.Port = sp.Port })
		}
		for _, s := range sp.Stages {
			if s.On == "server" {
				return fmt.Errorf("stage %q: on: server is only for compose projects (use on: app)", s.Name)
			}
		}
	}
	_ = rc.e.store.UpdateDeployment(rc.j.DeployID, func(d *store.Deployment) { d.Pipeline = name })
	if !safeRel(st.dockerfile) || !safeRel(st.buildCtx) {
		return errors.New("dockerfile and context must be paths inside the repo")
	}
	if p.Preset != "" {
		if err := rc.presetDockerfile(st); err != nil {
			return err
		}
	}
	rc.setPlan(buildPlan(sp, st.testCmd != "", false, false))
	return nil
}

// presetDockerfile writes the preset's Dockerfile when the repo doesn't have one.
func (rc *runCtx) presetDockerfile(st *imageState) error {
	p := rc.p
	root, err := os.OpenRoot(rc.dir) // refuses links that leave the checkout
	if err != nil {
		return err
	}
	defer root.Close()
	if _, err := root.Stat(st.dockerfile); err == nil {
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("dockerfile: %w", err)
	}
	args := PublicBuildArgs(p.Env)
	df, err := PresetDockerfile(p.Preset, p.BuildCmd, p.OutputDir, args)
	if err != nil {
		return err
	}
	const name = ".veronica.Dockerfile"
	f, err := root.OpenFile(name, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return fmt.Errorf("dockerfile: %w", err)
	}
	_, err = f.WriteString(df)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	st.dockerfile, st.buildArgs = name, args
	fmt.Fprintf(rc.log, "no Dockerfile in the repo: using Veronica's %s preset (%d public build args)\n", p.Preset, len(args))
	return nil
}

func (rc *runCtx) specStage(name string) *StageSpec {
	if rc.spec == nil {
		return nil
	}
	for i := range rc.spec.Stages {
		if rc.spec.Stages[i].Name == name {
			return &rc.spec.Stages[i]
		}
	}
	return nil
}

// runTest runs the built-in test stage in a throwaway container here.
func (rc *runCtx) runTest(ctx context.Context, image, cmd string) error {
	if cmd == "" {
		fmt.Fprintln(rc.log, "no test command configured, skipping")
		return nil
	}
	if image == "" {
		return errors.New("a test command is set but no test image")
	}
	if rc.dir == "" {
		return errors.New("tests need a local checkout (set the repo URL)")
	}
	return rc.inContainer(ctx, image, cmd, testTimeout, "tests failed")
}

// inContainer runs a shell command in a throwaway container on Veronica's
// machine with the checkout at /src.
func (rc *runCtx) inContainer(ctx context.Context, image, cmd string, timeout time.Duration, failMsg string) error {
	fmt.Fprintf(rc.log, "%s $ %s\n", image, cmd)
	name := "vero-step-" + rc.j.DeployID + "-" + fmt.Sprint(time.Now().UnixNano()%100000)
	args := []string{"run", "--rm", "--name", name, "--memory", "2g", "--cpus", "2", "--pids-limit", "1024",
		"--label", "veronica.role=step", "-v", rc.dir + ":/src", "-w", "/src"}
	env := rc.secretEnv()
	for k, v := range rc.env() {
		env[k] = v
	}
	if len(env) > 0 {
		f := filepath.Join(rc.e.dataDir, "builds", name+".env")
		if err := templates.WriteEnvFileRaw(f, env); err != nil {
			return err
		}
		defer os.Remove(f)
		args = append(args, "--env-file", f)
	}
	args = append(args, image, "sh", "-c", cmd)
	tctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if err := dockerx.Stream(tctx, rc.log, rc.dir, args...); err != nil {
		removeContainer(ctx, name)
		if errors.Is(tctx.Err(), context.DeadlineExceeded) {
			return fmt.Errorf("timed out after %s", timeout)
		}
		return errors.New(failMsg)
	}
	return nil
}

// runCustom executes a veronica.yml stage.
func (rc *runCtx) runCustom(ctx context.Context, s *StageSpec, st *imageState) error {
	if s == nil {
		return errors.New("stage definition not found")
	}
	switch s.On {
	case "veronica":
		if rc.dir == "" {
			return errors.New("on: veronica stages need a local checkout; set the project's repo URL")
		}
		return rc.inContainer(ctx, s.Image, s.Run, s.timeout, "stage failed")
	case "app":
		if rc.p.Mode == "compose" {
			return rc.composeApp(ctx, s)
		}
		if st == nil || st.image == "" {
			return errors.New("on: app needs the built image")
		}
		return rc.appContainer(ctx, s, st.image)
	case "server":
		return rc.composeHost(ctx, s)
	}
	return fmt.Errorf("unknown on: %q", s.On)
}

// dataVolume mounts the folder a project keeps across deploys. The ID is in the volume's
// name so a later project with the same name never gets this one's data.
func dataVolume(p store.Project) []string {
	if p.DataPath == "" {
		return nil
	}
	return []string{"-v", fmt.Sprintf("vero-%s-%s-data:%s", p.Name, p.ID, p.DataPath)}
}

// lockedArgs limits what the app's containers can do and use. The data folder stays writable.
// shortcut: fixed sizes, make them settings when an app needs more.
func lockedArgs(p store.Project) []string {
	if !p.Locked {
		return nil
	}
	return []string{"--read-only", "--tmpfs", "/tmp:size=16m", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
		"--memory", "512m", "--log-driver", "json-file", "--log-opt", "max-size=5m", "--log-opt", "max-file=3"}
}

// appContainer runs a one-off container of the new image on the target
// server, with the project's env and network (e.g. migrations).
func (rc *runCtx) appContainer(ctx context.Context, s *StageSpec, image string) error {
	e, p := rc.e, rc.p
	hctx := e.hostCtx(ctx, p)
	if err := e.ensureNetwork(hctx); err != nil {
		return err
	}
	env := map[string]string{}
	for k, v := range p.Env {
		env[k] = v
	}
	for k, v := range rc.env() {
		env[k] = v
	}
	name := "vero-app-" + rc.j.DeployID
	args := []string{"run", "--rm", "--name", name, "--network", e.network, "--label", "veronica.role=step"}
	if len(env) > 0 {
		f := filepath.Join(e.dataDir, "builds", name+".env")
		if err := templates.WriteEnvFileRaw(f, env); err != nil {
			return err
		}
		defer os.Remove(f)
		args = append(args, "--env-file", f)
	}
	args = append(args, lockedArgs(p)...)
	args = append(args, dataVolume(p)...)
	args = append(args, "--entrypoint", "sh", image, "-c", s.Run)
	fmt.Fprintf(rc.log, "%s (one-off) $ %s\n", image, s.Run)
	tctx, cancel := context.WithTimeout(hctx, s.timeout)
	defer cancel()
	if err := dockerx.Stream(tctx, rc.log, "", args...); err != nil {
		removeContainer(hctx, name)
		return errors.New("stage failed")
	}
	return nil
}

// startContainer starts the new version next to the old one.
func (e *Engine) startContainer(ctx context.Context, rc *runCtx, image string) (string, error) {
	p := rc.p
	if err := e.ensureNetwork(ctx); err != nil {
		return "", err
	}
	name := fmt.Sprintf("vero-%s-%s", p.Name, rc.j.DeployID[:6])
	fmt.Fprintf(rc.log, "starting %s from %s\n", name, image)
	args := []string{"run", "-d", "--name", name, "--network", e.network, "--restart", "unless-stopped",
		"--label", "veronica.project=" + p.Name, "--label", "veronica.deployment=" + rc.j.DeployID}
	env := map[string]string{}
	for k, v := range p.Env {
		env[k] = v
	}
	for k, v := range rc.j.Params.Env {
		env[k] = v
	}
	if len(env) > 0 {
		envFile := filepath.Join(e.dataDir, "builds", rc.j.DeployID+".env")
		if err := templates.WriteEnvFileRaw(envFile, env); err != nil {
			return "", err
		}
		defer os.Remove(envFile)
		args = append(args, "--env-file", envFile)
	}
	if p.Port > 0 {
		args = append(args, "-e", fmt.Sprintf("PORT=%d", p.Port))
	}
	args = append(args, lockedArgs(p)...)
	args = append(args, dataVolume(p)...)
	args = append(args, image)
	if err := dockerx.Stream(ctx, rc.log, "", args...); err != nil {
		removeContainer(ctx, name)
		return "", errors.New("container failed to start")
	}
	return name, nil
}

var settleStep = 3 * time.Second // shorter in tests

// healthAndSwitch waits for the new container to stay up, then moves traffic
// to it and removes the old one. On failure the old version stays live,
// except on errRouting, when either may be.
func (e *Engine) healthAndSwitch(ctx context.Context, rc *runCtx, st *imageState) error {
	p, name := rc.p, st.newCont
	bg := dockerx.WithHost(context.Background(), dockerx.HostOf(ctx))
	fmt.Fprintln(rc.log, "waiting for the container to settle…")
	for i := 0; i < 3; i++ {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(settleStep):
		}
		if !dockerx.IsRunning(ctx, name) {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			logs, _ := dockerx.Logs(ctx, name, 40)
			fmt.Fprintf(rc.log, "container exited. Last logs:\n%s\n", logs)
			return errors.New("container crashed on start; previous version is still live")
		}
	}
	fmt.Fprintln(rc.log, "healthy")
	cur, _ := e.store.Project(p.ID)
	old := cur.Current
	st.newCont = "" // it may be live from here on, so runImage must not remove it
	if err := e.store.UpdateProject(p.ID, func(x *store.Project) { x.Current = name; x.CurrentImg = st.image }); err != nil {
		if errors.Is(err, store.ErrNotFound) { // the project was deleted, so nothing changed
			st.newCont = name
			return err
		}
		// The store keeps a change it couldn't save, and another project's routing update
		// may have used it. Remove the new container only once everything is back on the old one.
		rerr := e.store.UpdateProject(p.ID, func(x *store.Project) { x.Current = old; x.CurrentImg = cur.CurrentImg })
		routeErr := e.onRouting(bg)
		if (rerr == nil || errors.Is(rerr, store.ErrNotFound)) && routeErr == nil {
			st.newCont = name
		} else {
			fmt.Fprintf(rc.log, "keeping %s, as traffic may still reach it\n", name)
		}
		return err
	}
	if p.Domain != "" {
		fmt.Fprintf(rc.log, "switching %s → %s:%d\n", p.Domain, name, p.Port)
	}
	// The new version is live from here on, so a late cancel must not stop halfway.
	if err := e.onRouting(bg); err != nil {
		fmt.Fprintf(rc.log, "routing update failed: %v\nCaddy may or may not have applied it, so %s is kept\n", err, name)
		if old != "" && old != name {
			fmt.Fprintf(rc.log, "previous container %s is kept too; remove it by hand once traffic reaches %s\n", old, name)
		}
		return errRouting
	}
	if old != "" && old != name {
		time.Sleep(2 * time.Second)
		fmt.Fprintf(rc.log, "removing previous container %s\n", old)
		removeContainer(ctx, old)
	}
	return nil
}

func (e *Engine) pruneImages(ctx context.Context, rc *runCtx, name string) {
	imgs, err := dockerx.ImagesFor(ctx, "veronica/"+name)
	if err != nil || len(imgs) <= keepImages {
		return
	}
	for _, img := range imgs[keepImages:] {
		if _, err := dockerx.Run(ctx, "rmi", img); err == nil {
			fmt.Fprintf(rc.log, "pruned old image %s\n", img)
		}
	}
}

// Images returns rollback candidates for an image-mode project, newest first.
func (e *Engine) Images(ctx context.Context, p store.Project) []string {
	if p.Mode == "compose" {
		return nil
	}
	imgs, _ := dockerx.ImagesFor(e.hostCtx(ctx, p), "veronica/"+p.Name)
	return imgs
}
