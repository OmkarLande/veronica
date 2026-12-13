package templates

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// n8n must be pinnable to a version and keep a given encryption key, so an
// existing instance can move in without upgrading or losing its credentials.
func TestN8nTemplatePinsVersionAndKey(t *testing.T) {
	dir := t.TempDir()
	builtins := map[string]string{"VERO_CONTAINER": "vero-svc-n8n", "VERO_NETWORK": "net", "DOMAIN": "n8n.example.com"}
	final, err := Install("n8n", dir, builtins, map[string]string{"N8N_VERSION": "2.47.4", "N8N_ENCRYPTION_KEY": "kept-key"})
	if err != nil {
		t.Fatal(err)
	}
	if final["N8N_VERSION"] != "2.47.4" || final["N8N_ENCRYPTION_KEY"] != "kept-key" {
		t.Fatalf("values not kept: %v", final)
	}
	env, _ := os.ReadFile(filepath.Join(dir, ".env"))
	compose, _ := os.ReadFile(filepath.Join(dir, "compose.yml"))
	for _, want := range []string{"N8N_VERSION='2.47.4'", "DOMAIN='n8n.example.com'"} {
		if !strings.Contains(string(env), want) {
			t.Errorf(".env missing %s", want)
		}
	}
	for _, want := range []string{"n8nio/n8n:${N8N_VERSION}", "host.docker.internal:host-gateway", "N8N_PROXY_HOPS"} {
		if !strings.Contains(string(compose), want) {
			t.Errorf("compose.yml missing %s", want)
		}
	}

	// Without a version it still installs, on latest.
	final, err = Install("n8n", t.TempDir(), builtins, nil)
	if err != nil || final["N8N_VERSION"] != "latest" || final["N8N_ENCRYPTION_KEY"] == "" {
		t.Fatalf("defaults: %v err=%v", final, err)
	}
}
