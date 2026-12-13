package server

import (
	"testing"

	"github.com/OmkarLande/veronica/internal/audit"
	"github.com/OmkarLande/veronica/internal/config"
	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/web"
)

// Registering every route must not panic (ServeMux pattern conflicts).
func TestRoutesRegister(t *testing.T) {
	dir := t.TempDir()
	keys := secure.NewKeys(make([]byte, 32))
	st, err := store.Open(dir, keys)
	if err != nil {
		t.Fatal(err)
	}
	cfg := &config.Config{DataDir: dir, AppNetwork: "veronica"}
	New(cfg, keys, st, audit.Open(dir), web.FS()).Handler()
}
