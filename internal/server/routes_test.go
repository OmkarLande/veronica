package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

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
	modTime := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	webFS := fstest.MapFS{
		"index.html":       {Data: []byte("<html>")},
		"assets/a.css":     {Data: []byte("plain-css"), ModTime: modTime},
		"assets/a.css.br":  {Data: []byte("small"), ModTime: modTime},
		"assets/font.woff": {Data: []byte("font")},
	}
	h := New(&config.Config{DataDir: dir, AppNetwork: "veronica"}, keys, st, audit.Open(dir), webFS).Handler()

	for _, c := range []struct{ path, accept, body, encoding, length string }{
		{"/assets/a.css", "gzip, deflate, br, zstd", "small", "br", "5"},
		{"/assets/a.css", "gzip;q=0.5, br;q=0.9", "small", "br", "5"},
		{"/assets/a.css", "BR", "small", "br", "5"},
		{"/assets/a.css", "br; foo=1; Q = 0.5", "small", "br", "5"},
		{"/assets/a.css", "br;q=0, gzip", "plain-css", "", "9"},
		{"/assets/a.css", "br;Q=0", "plain-css", "", "9"},
		{"/assets/a.css", "br; q = 0", "plain-css", "", "9"},
		{"/assets/a.css", "br;q=0.000", "plain-css", "", "9"},
		{"/assets/a.css", "br; foo=1; Q = 0", "plain-css", "", "9"},
		{"/assets/a.css", "br;q=abc", "plain-css", "", "9"},
		{"/assets/a.css", "", "plain-css", "", "9"},
		{"/assets/font.woff", "br", "font", "", "4"},
	} {
		req := httptest.NewRequest("GET", c.path, nil)
		if c.accept != "" {
			req.Header.Set("Accept-Encoding", c.accept)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK || rec.Body.String() != c.body || rec.Header().Get("Content-Encoding") != c.encoding || rec.Header().Get("Vary") != "Accept-Encoding" {
			t.Errorf("%s with %q: status=%d got %q, headers %v", c.path, c.accept, rec.Code, rec.Body, rec.Header())
		}
		if got := rec.Header().Get("Content-Length"); got != c.length {
			t.Errorf("%s with %q: Content-Length = %q, want %q", c.path, c.accept, got, c.length)
		}
		if ct := rec.Header().Get("Content-Type"); c.path == "/assets/a.css" && !strings.HasPrefix(ct, "text/css") {
			t.Errorf("%s with %q: Content-Type = %q", c.path, c.accept, ct)
		}
	}

	// Range request on a Brotli asset must not advertise the full file's Content-Length.
	rangeReq := httptest.NewRequest("GET", "/assets/a.css", nil)
	rangeReq.Header.Set("Accept-Encoding", "br")
	rangeReq.Header.Set("Range", "bytes=0-2")
	rangeRec := httptest.NewRecorder()
	h.ServeHTTP(rangeRec, rangeReq)
	if rangeRec.Code != http.StatusPartialContent || rangeRec.Body.String() != "sma" || rangeRec.Header().Get("Content-Range") != "bytes 0-2/5" {
		t.Errorf("Range on .br: status=%d body=%q headers=%v", rangeRec.Code, rangeRec.Body, rangeRec.Header())
	}
	if cl := rangeRec.Header().Get("Content-Length"); cl != "" && cl != "3" {
		t.Errorf("Range on .br: Content-Length = %q, want empty or 3", cl)
	}

	// 412 has no body, so it must not advertise the file's Content-Length.
	matchReq := httptest.NewRequest("GET", "/assets/a.css", nil)
	matchReq.Header.Set("Accept-Encoding", "br")
	matchReq.Header.Set("If-Match", "\"other\"")
	matchRec := httptest.NewRecorder()
	h.ServeHTTP(matchRec, matchReq)
	if cl := matchRec.Header().Get("Content-Length"); matchRec.Code != http.StatusPreconditionFailed || (cl != "" && cl != "0") {
		t.Errorf("If-Match on .br: status=%d Content-Length=%q", matchRec.Code, cl)
	}

	// 304 Not Modified drops Content-Length and Content-Encoding.
	imsReq := httptest.NewRequest("GET", "/assets/a.css", nil)
	imsReq.Header.Set("Accept-Encoding", "br")
	imsReq.Header.Set("If-Modified-Since", modTime.Add(time.Minute).Format(http.TimeFormat))
	imsRec := httptest.NewRecorder()
	h.ServeHTTP(imsRec, imsReq)
	if imsRec.Code != http.StatusNotModified || imsRec.Body.Len() != 0 || imsRec.Header().Get("Content-Length") != "" || imsRec.Header().Get("Content-Encoding") != "" {
		t.Errorf("304 on .br: status=%d body=%q headers=%v", imsRec.Code, imsRec.Body, imsRec.Header())
	}
}

// Missing /assets/* must return 404 rather than index.html (important after a deploy removes old chunks).
func TestMissingAssetReturns404(t *testing.T) {
	dir := t.TempDir()
	keys := secure.NewKeys(make([]byte, 32))
	st, err := store.Open(dir, keys)
	if err != nil {
		t.Fatal(err)
	}
	webFS := fstest.MapFS{
		"index.html":        {Data: []byte("<html>")},
		"assets/app-new.js": {Data: []byte("ok")},
	}
	h := New(&config.Config{DataDir: dir, AppNetwork: "veronica"}, keys, st, audit.Open(dir), webFS).Handler()

	for _, p := range []string{"/assets/app-old.js", "/assets/missing.css", "/assets/"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", p, nil))
		if rec.Code != http.StatusNotFound {
			t.Errorf("%s: status = %d, want 404 (body=%q)", p, rec.Code, rec.Body)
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
