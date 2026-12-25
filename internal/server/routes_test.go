package server

import (
	"net/http/httptest"
	"strings"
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

// The build's .br copy goes to browsers that take Brotli; everyone else gets the plain file.
func TestStaticBrotli(t *testing.T) {
	dir := t.TempDir()
	keys := secure.NewKeys(make([]byte, 32))
	st, err := store.Open(dir, keys)
	if err != nil {
		t.Fatal(err)
	}
	webFS := fstest.MapFS{
		"index.html":       {Data: []byte("<html>")},
		"assets/a.css":     {Data: []byte("plain")},
		"assets/a.css.br":  {Data: []byte("small")},
		"assets/font.woff": {Data: []byte("font")},
	}
	h := New(&config.Config{DataDir: dir, AppNetwork: "veronica"}, keys, st, audit.Open(dir), webFS).Handler()

	for _, c := range []struct{ path, accept, body, encoding string }{
		{"/assets/a.css", "gzip, deflate, br, zstd", "small", "br"},
		{"/assets/a.css", "gzip;q=0.5, br;q=0.9", "small", "br"},
		{"/assets/a.css", "br;q=0, gzip", "plain", ""},
		{"/assets/a.css", "", "plain", ""},
		{"/assets/font.woff", "br", "font", ""},
	} {
		req := httptest.NewRequest("GET", c.path, nil)
		req.Header.Set("Accept-Encoding", c.accept)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Body.String() != c.body || rec.Header().Get("Content-Encoding") != c.encoding || rec.Header().Get("Vary") != "Accept-Encoding" {
			t.Errorf("%s with %q: got %q, headers %v", c.path, c.accept, rec.Body, rec.Header())
		}
		if ct := rec.Header().Get("Content-Type"); c.path == "/assets/a.css" && !strings.HasPrefix(ct, "text/css") {
			t.Errorf("%s with %q: Content-Type = %q", c.path, c.accept, ct)
		}
	}
}

// /api/session is public and answers 200 either way, so signed-out visitors log no 401.
func TestSessionEndpoint(t *testing.T) {
	dir := t.TempDir()
	keys := secure.NewKeys(make([]byte, 32))
	st, err := store.Open(dir, keys)
	if err != nil {
		t.Fatal(err)
	}
	h := New(&config.Config{DataDir: dir, AppNetwork: "veronica"}, keys, st, audit.Open(dir), fstest.MapFS{}).Handler()

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/api/session", nil))
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"signedIn":false`) {
		t.Fatalf("got %d %s", rec.Code, rec.Body)
	}
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/api/me", nil))
	if rec.Code != 401 {
		t.Fatalf("/api/me without a session: got %d, want 401", rec.Code)
	}
}
