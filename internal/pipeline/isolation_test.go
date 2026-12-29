package pipeline

import (
	"bytes"
	"context"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/store"
)

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// link makes a symlink, or skips the test where the system doesn't allow it (Windows).
func link(t *testing.T, target, path string) {
	t.Helper()
	if err := os.Symlink(target, path); err != nil {
		t.Skipf("symlinks not available: %v", err)
	}
}

// checkout makes <tmp>/builds/app next to a secret Veronica keeps in its data dir.
func checkout(t *testing.T) (data, dir string) {
	t.Helper()
	data = t.TempDir()
	dir = filepath.Join(data, "builds", "app")
	must(t, os.MkdirAll(filepath.Join(dir, "web"), 0o755))
	must(t, os.MkdirAll(filepath.Join(data, "builds", "app-other"), 0o755))
	must(t, os.WriteFile(filepath.Join(data, "secret"), []byte("untouched"), 0o600))
	must(t, os.WriteFile(filepath.Join(dir, "web", "Dockerfile"), []byte("FROM scratch"), 0o644))
	return data, dir
}

func TestInsideRepo(t *testing.T) {
	_, dir := checkout(t)
	for name, target := range map[string]string{
		"inner": "web", "up": "../..", "abs": "/etc", "sibling": "../app-other", "chain": "up", "dangling": "gone",
	} {
		link(t, target, filepath.Join(dir, name))
	}
	for rel, ok := range map[string]bool{
		".": true, "web": true, "web/Dockerfile": true, "inner": true, "inner/Dockerfile": true,
		"up": false, "up/secret": false, "abs": false, "sibling": false, "chain": false, "chain/secret": false,
		"dangling": false, "../..": false, "missing": false,
	} {
		if _, err := insideRepo(dir, rel); (err == nil) != ok {
			t.Errorf("insideRepo(%q): err = %v, want allowed = %v", rel, err, ok)
		}
	}
}

// A stage can add a link after checkout, so the build itself must refuse it.
func TestBuildRefusesEscapingPaths(t *testing.T) {
	_, dir := checkout(t)
	link(t, "../..", filepath.Join(dir, "up"))
	for name, st := range map[string]*imageState{
		"context":    {dockerfile: "web/Dockerfile", buildCtx: "up"},
		"dockerfile": {dockerfile: "up/secret", buildCtx: "."},
	} {
		rc := &runCtx{dir: dir, log: io.Discard}
		err := rc.buildImage(context.Background(), st)
		if err == nil || !strings.Contains(err.Error(), "must stay inside the repo") || !strings.HasPrefix(err.Error(), name) {
			t.Errorf("%s: got %v", name, err)
		}
	}
}

func TestReadSpecStaysInRepo(t *testing.T) {
	data, dir := checkout(t)
	if sp, err := readSpec(dir); sp != nil || err != nil {
		t.Fatalf("no spec: got %v, %v", sp, err)
	}
	must(t, os.WriteFile(filepath.Join(data, "outside.yml"), []byte("port: 1234\n"), 0o600))
	link(t, "../../outside.yml", filepath.Join(dir, SpecFiles[0]))
	if sp, err := readSpec(dir); err == nil {
		t.Fatalf("read a spec through a link that leaves the repo: %+v", sp)
	}
}

func TestPresetDockerfileStaysInRepo(t *testing.T) {
	data, dir := checkout(t)
	secret := filepath.Join(data, "secret")
	rc := &runCtx{dir: dir, log: io.Discard, p: store.Project{Preset: "node"}}

	link(t, "../../secret", filepath.Join(dir, ".veronica.Dockerfile"))
	if err := rc.presetDockerfile(&imageState{dockerfile: "Dockerfile"}); err == nil {
		t.Error("wrote the preset through a link that leaves the repo")
	}
	if b, _ := os.ReadFile(secret); string(b) != "untouched" {
		t.Errorf("file outside the repo changed to %q", b)
	}

	must(t, os.Remove(filepath.Join(dir, ".veronica.Dockerfile")))
	st := &imageState{dockerfile: "Dockerfile"}
	must(t, rc.presetDockerfile(st))
	if b, _ := os.ReadFile(filepath.Join(dir, st.dockerfile)); !bytes.Contains(b, []byte("FROM ")) {
		t.Errorf("preset Dockerfile not written: %q", b)
	}

	st = &imageState{dockerfile: "web/Dockerfile"}
	must(t, rc.presetDockerfile(st))
	if st.dockerfile != "web/Dockerfile" {
		t.Errorf("the repo's own Dockerfile was replaced by %s", st.dockerfile)
	}
}

func TestRemoteFor(t *testing.T) {
	for _, c := range []struct{ repo, token, url, origin, user, password string }{
		{"https://github.com/o/r", "", "https://github.com/o/r", "https://github.com", "", ""},
		{"https://github.com/o/r", "tok", "https://github.com/o/r", "https://github.com", "x-access-token", "tok"},
		{"https://me:pw@git.example:8443/r", "", "https://git.example:8443/r", "https://git.example:8443", "me", "pw"},
		{"https://me:pw@git.example/r", "tok", "https://git.example/r", "https://git.example", "x-access-token", "tok"},
	} {
		got, err := remoteFor(c.repo, c.token)
		want := gitRemote{url: c.url, origin: c.origin, user: c.user, password: c.password}
		if err != nil || got != want {
			t.Errorf("remoteFor(%q): got %+v, %v; want %+v", c.repo, got, err, want)
		}
	}
	for _, bad := range []string{"", "git@github.com:o/r.git", "file:///etc", "://nope", "https://"} {
		if _, err := remoteFor(bad, "tok"); err == nil || strings.Contains(err.Error(), "tok") {
			t.Errorf("remoteFor(%q): got %v", bad, err)
		}
	}
}

// shellRemote runs a server's scripts on this machine.
type shellRemote struct{}

func (shellRemote) Run(ctx context.Context, _, script string, w io.Writer) error {
	cmd := exec.CommandContext(ctx, "sh", "-c", script)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	cmd.Stdout, cmd.Stderr = w, w
	return cmd.Run()
}

// A private clone logs in, and leaves the token nowhere in the checkout or the log.
func TestCloneLeavesNoToken(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	const token = `s3cret'"$token`
	base := t.TempDir()
	t.Setenv("HOME", base)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1") // no login helper of this machine
	run := func(args ...string) {
		t.Helper()
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	src, bare := filepath.Join(base, "src"), filepath.Join(base, "www", "r.git")
	run("init", "-q", "-b", "main", src)
	must(t, os.WriteFile(filepath.Join(src, "README"), []byte("hi"), 0o644))
	run("-C", src, "add", ".")
	run("-C", src, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "first")
	run("clone", "-q", "--bare", src, bare)
	run("-C", bare, "update-server-info")

	var private atomic.Bool
	var sawToken atomic.Bool
	files := http.FileServer(http.Dir(filepath.Join(base, "www")))
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, pass, ok := r.BasicAuth()
		if ok {
			sawToken.Store(true)
		}
		if private.Load() && (user != "x-access-token" || pass != token) {
			w.Header().Set("WWW-Authenticate", `Basic realm="git"`)
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		files.ServeHTTP(w, r)
	}))
	defer srv.Close()
	t.Setenv("NO_PROXY", "127.0.0.1")
	t.Setenv("no_proxy", "127.0.0.1")

	p := store.Project{RepoURL: srv.URL + "/r.git", GitToken: token}
	var log bytes.Buffer
	must(t, cloneLocal(context.Background(), &log, p, "main", "", filepath.Join(base, "public")))
	if sawToken.Load() {
		t.Error("the token was sent although the repo is public")
	}

	private.Store(true)
	dir := filepath.Join(base, "private")
	if err := cloneLocal(context.Background(), &log, p, "main", "", dir); err != nil {
		t.Fatalf("private clone: %v\n%s", err, log.String())
	}

	// A compose project's checkout on its server uses the same token.
	run("config", "--global", "credential.helper", "store")
	st, err := store.Open(filepath.Join(base, "data"), secure.NewKeys(make([]byte, 32)))
	must(t, err)
	onServer := func(token string) error {
		p := store.Project{RepoURL: p.RepoURL, GitToken: token, Branch: "main", RemoteDir: dir}
		rc := &runCtx{e: &Engine{store: st, Remote: shellRemote{}}, p: p, log: &log}
		return rc.composeCheckout(context.Background(), &composeState{})
	}
	if err := onServer(token); err != nil {
		t.Fatalf("private compose checkout: %v\n%s", err, log.String())
	}
	saved := filepath.Join(base, ".git-credentials")
	if _, err := os.Stat(saved); !os.IsNotExist(err) {
		t.Errorf("the server's credential store was written: %v", err)
	}
	for _, bad := range []string{"", "wrong"} {
		if onServer(bad) == nil {
			t.Errorf("compose checkout of a private repo worked with token %q", bad)
		}
	}
	own, err := url.Parse(srv.URL)
	must(t, err)
	own.User = url.UserPassword("x-access-token", token)
	must(t, os.WriteFile(saved, []byte(own.String()+"\n"), 0o600))
	if err := onServer("wrong"); err != nil {
		t.Errorf("the server's own login was not used: %v\n%s", err, log.String())
	}

	must(t, filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || !d.Type().IsRegular() {
			return err
		}
		b, err := os.ReadFile(path)
		if bytes.Contains(b, []byte(token)) || bytes.Contains(b, []byte("x-access-token")) {
			t.Errorf("credentials left in %s", path)
		}
		return err
	}))
	if strings.Contains(log.String(), token) {
		t.Error("the token is in the log")
	}

	p.GitToken = "wrong"
	if err := cloneLocal(context.Background(), io.Discard, p, "main", "", filepath.Join(base, "denied")); err == nil {
		t.Error("cloned a private repo with a wrong token")
	}
}
