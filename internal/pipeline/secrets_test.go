package pipeline

import (
	"bytes"
	"fmt"
	"strings"
	"testing"

	"github.com/OmkarLande/veronica/internal/store"
)

func TestSpecSecrets(t *testing.T) {
	sp, err := ParseSpec("veronica.yml", []byte("secrets: [NPM_TOKEN, OTHER]\nstages:\n  - deploy\n"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(sp.Secrets, ",") != "NPM_TOKEN,OTHER" {
		t.Fatalf("secrets = %v", sp.Secrets)
	}

	block, err := ParseSpec("veronica.yml", []byte("secrets:\n  - NPM_TOKEN\nstages:\n  - deploy\n"))
	if err != nil || len(block.Secrets) != 1 {
		t.Fatalf("block list: %v %v", block, err)
	}

	for _, bad := range []string{"secrets: NPM_TOKEN\n", "secrets: [\"bad name\"]\n"} {
		if _, err := ParseSpec("veronica.yml", []byte(bad+"stages:\n  - deploy\n")); err == nil {
			t.Errorf("expected an error for %q", bad)
		}
	}
}

func TestSecretEnvMasksValues(t *testing.T) {
	var buf bytes.Buffer
	mask := &maskWriter{w: &buf}
	mask.add("ghp_gittoken")
	rc := &runCtx{
		p:    store.Project{Env: map[string]string{"NPM_TOKEN": "npm_s3cr3t", "UNLISTED": "keep-out"}},
		spec: &Spec{File: "veronica.yml", Secrets: []string{"NPM_TOKEN"}},
		mask: mask,
		log:  mask,
	}
	env, err := rc.secretEnv()
	if err != nil {
		t.Fatal(err)
	}
	if env["NPM_TOKEN"] != "npm_s3cr3t" || env["UNLISTED"] != "" {
		t.Fatalf("env = %v", env)
	}
	fmt.Fprintf(rc.log, "token=npm_s3cr3t git=ghp_gittoken\n")
	if got := buf.String(); strings.Contains(got, "npm_s3cr3t") || strings.Contains(got, "ghp_gittoken") {
		t.Fatalf("secret leaked into the log: %q", got)
	}

	// A listed secret that isn't set is skipped with a warning, not an error.
	rc.spec.Secrets = []string{"MISSING"}
	env, err = rc.secretEnv()
	if err != nil || len(env) != 0 {
		t.Fatalf("missing secret: env=%v err=%v", env, err)
	}
	if !strings.Contains(buf.String(), "warning: secret MISSING") {
		t.Fatalf("expected a warning in the log, got %q", buf.String())
	}
}
