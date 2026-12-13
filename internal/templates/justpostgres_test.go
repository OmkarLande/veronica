package templates

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// justPostgres can't generate its master key (it must be 32 bytes of base64),
// and every image, including the per-project Postgres, follows the pinned version.
func TestJustPostgresNeedsKeyAndPinsVersion(t *testing.T) {
	builtins := map[string]string{"VERO_CONTAINER": "vero-svc-jp", "VERO_NETWORK": "net", "DOMAIN": "db.example.com"}
	if _, err := Install("justpostgres", t.TempDir(), builtins, nil); err == nil {
		t.Fatal("installed without a master key")
	}
	dir := t.TempDir()
	final, err := Install("justpostgres", dir, builtins, map[string]string{"JP_MASTER_KEY": "k"})
	if err != nil {
		t.Fatal(err)
	}
	if final["JP_VERSION"] == "latest" || final["JP_SETUP_TOKEN"] == "" {
		t.Fatalf("defaults: %v", final)
	}
	compose, _ := os.ReadFile(filepath.Join(dir, "compose.yml"))
	if strings.Contains(string(compose), ":latest") || !strings.Contains(string(compose), "justpostgres-postgres:{major}-${JP_VERSION}") {
		t.Error("compose.yml does not pin every image to JP_VERSION")
	}
}
