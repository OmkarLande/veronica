package server

import (
	"net/http/httptest"
	"testing"
	"testing/fstest"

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

// Hashed /assets/* files are cached for a year; the SPA shell is not.
func TestStaticAssetCaching(t *testing.T) {
	dir := t.TempDir()
	keys := secure.NewKeys(make([]byte, 32))
	st, err := store.Open(dir, keys)
	if err != nil {
		t.Fatal(err)
	}
	cfg := &config.Config{DataDir: dir, AppNetwork: "veronica"}
	webFS := fstest.MapFS{"index.html": {Data: []byte("<html>")}, "assets/app-abc123.js": {Data: []byte("x")}}
	h := New(cfg, keys, st, audit.Open(dir), webFS).Handler()

	for path, want := range map[string]string{"/assets/app-abc123.js": "public, max-age=31536000, immutable", "/": "", "/projects": ""} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", path, nil))
		if got := rec.Header().Get("Cache-Control"); got != want {
			t.Errorf("%s: Cache-Control = %q, want %q", path, got, want)
		}
	}
}
