package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/OmkarLande/veronica/internal/audit"
	"github.com/OmkarLande/veronica/internal/config"
	"github.com/OmkarLande/veronica/internal/oauth"
	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/internal/team"
)

const testPassword = "correct horse battery"

var testHash = func() string { h, _ := secure.HashPassword(testPassword); return h }()

type testServer struct {
	*Server
	t *testing.T
	h http.Handler
}

func newTestServer(t *testing.T) *testServer {
	t.Helper()
	dir, keys := t.TempDir(), secure.NewKeys(make([]byte, 32))
	st, err := store.Open(dir, keys)
	if err != nil {
		t.Fatal(err)
	}
	cfg := &config.Config{DataDir: dir, AppNetwork: "veronica", AdminUser: "omkar", AdminPasswordHash: testHash}
	s := New(cfg, keys, st, audit.Open(dir), fstest.MapFS{})
	return &testServer{s, t, s.Handler()}
}

// do sends a dashboard request; cookie "" means signed out.
func (s *testServer) do(cookie, method, path string, body any) *httptest.ResponseRecorder {
	s.t.Helper()
	b, _ := json.Marshal(body)
	r := httptest.NewRequest(method, path, strings.NewReader(string(b)))
	r.Header.Set("X-Veronica", "1")
	if cookie != "" {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: cookie})
	}
	w := httptest.NewRecorder()
	s.h.ServeHTTP(w, r)
	return w
}

func (s *testServer) want(w *httptest.ResponseRecorder, code int, contains string) {
	s.t.Helper()
	if w.Code != code || !strings.Contains(w.Body.String(), contains) {
		s.t.Fatalf("got %d %s, want %d with %q", w.Code, w.Body, code, contains)
	}
}

func cookieOf(w *httptest.ResponseRecorder) string {
	for _, c := range w.Result().Cookies() {
		if c.Name == sessionCookie {
			return c.Value
		}
	}
	return ""
}

// cookieFor signs someone in whose password was entered at `at`.
func (s *testServer) cookieFor(u team.User, at time.Time) string {
	return s.keys.SignSession(secure.Session{User: u.ID, Epoch: u.Epoch, At: at, Exp: time.Now().Add(time.Hour)})
}

// twoFactor sets up two-factor login and returns the secret and recovery codes.
func (s *testServer) twoFactor(u team.User) (string, []string) {
	s.t.Helper()
	secret := team.NewTOTPSecret()
	// The previous step's code, so tests can still use the current one.
	codes, err := s.team.EnableTwoFactor(u.ID, secret, team.CodeAt(secret, time.Now().Add(-30*time.Second)))
	if err != nil {
		s.t.Fatal(err)
	}
	return secret, codes
}

func field(w *httptest.ResponseRecorder, k string) string {
	m := map[string]any{}
	_ = json.Unmarshal(w.Body.Bytes(), &m)
	v, _ := m[k].(string)
	return v
}

func TestLoginWithTwoFactor(t *testing.T) {
	s := newTestServer(t)
	login := func(c credentials) *httptest.ResponseRecorder { return s.do("", "POST", "/api/login", c) }

	s.want(login(credentials{Username: "omkar", Password: "wrong"}), 401, "Wrong username or password")
	s.want(login(credentials{Username: "nobody", Password: testPassword}), 401, "Wrong username or password")

	// Without two-factor login the owner gets in, but only to the setup page.
	w := login(credentials{Username: "Omkar", Password: testPassword})
	c := cookieOf(w)
	s.want(s.do(c, "GET", "/api/me", nil), 200, `"mustSetUp2fa":true`)
	s.want(s.do(c, "GET", "/api/projects", nil), 403, "setup_2fa")
	s.want(s.do(c, "POST", "/api/me/2fa", map[string]string{"code": "123456"}), 409, "expired")

	w = s.do(c, "POST", "/api/me/2fa/start", nil)
	s.want(w, 200, "otpauth://totp/Veronica:omkar?secret=")
	secret := field(w, "secret")
	s.want(s.do(c, "POST", "/api/me/2fa", map[string]string{"code": "000000"}), 400, "doesn't match")
	s.want(s.do(c, "POST", "/api/me/2fa", map[string]string{"code": team.CodeAt(secret, time.Now().Add(-30*time.Second))}), 200, "recoveryCodes")
	s.want(s.do(c, "GET", "/api/projects", nil), 200, "[]")
	s.want(s.do(c, "DELETE", "/api/me/2fa", nil), 403, "must use two-factor")

	// From now on the password alone gives a step, not a session.
	w = login(credentials{Username: "omkar", Password: testPassword})
	step := field(w, "step")
	if step == "" || cookieOf(w) != "" {
		t.Fatalf("want a step and no session, got %s", w.Body)
	}
	code := team.CodeAt(secret, time.Now())
	s.want(login(credentials{Step: step, Code: "000000"}), 401, "already used")
	s.want(login(credentials{Step: step + "x", Code: code}), 401, "restart")
	if cookieOf(login(credentials{Step: step, Code: code})) == "" {
		t.Fatal("the right code didn't sign in")
	}
	s.want(login(credentials{Step: step, Code: code}), 401, "already used")
	s.want(login(credentials{Step: step, Code: code}), 401, "already used") // fifth failure from this address
	s.want(login(credentials{Step: step, Code: code}), 429, "Too many")
}

func TestEpochEndsSessions(t *testing.T) {
	s := newTestServer(t)
	o := s.team.Owner()
	s.twoFactor(o)
	c := s.cookieFor(o, time.Now())
	s.want(s.do(c, "GET", "/api/projects", nil), 200, "")
	s.want(s.do(c, "POST", "/api/me/signout-all", nil), 200, "")
	s.want(s.do(c, "GET", "/api/projects", nil), 401, "")
	s.want(s.do(c, "GET", "/api/session", nil), 200, `"signedIn":false`)
}

func TestSensitiveNeedsFreshPassword(t *testing.T) {
	s := newTestServer(t)
	o := s.team.Owner()
	s.twoFactor(o)
	c := s.cookieFor(o, time.Now().Add(-confirmTTL-time.Second))
	s.want(s.do(c, "POST", "/api/me/2fa/start", nil), 403, `"code":"confirm"`)
	s.want(s.do(c, "POST", "/api/me/confirm", map[string]string{"password": "nope"}), 403, "Wrong password")
	w := s.do(c, "POST", "/api/me/confirm", map[string]string{"password": testPassword})
	s.want(w, 200, "")
	s.want(s.do(cookieOf(w), "POST", "/api/me/2fa/start", nil), 200, "otpauth")
}

func TestLimiterCountsBeforeChecking(t *testing.T) {
	l := newLoginLimiter()
	for i := range failsPerIP {
		if _, ok := l.take("1.1.1.1", "a"); !ok {
			t.Fatalf("try %d refused", i)
		}
	}
	if _, ok := l.take("1.1.1.1", "b"); ok {
		t.Fatal("one address got more than its tries")
	}
	for i := failsPerIP; i < failsPerUser; i++ {
		l.take("2.2.2."+string(rune('0'+i)), "a")
	}
	if _, ok := l.take("3.3.3.3", "A"); ok {
		t.Fatal("one name got more than its tries")
	}
	give, ok := l.take("4.4.4.4", "c")
	if !ok {
		t.Fatal("others are blocked too")
	}
	give()
	if len(l.fails["ip:4.4.4.4"]) != 0 {
		t.Fatal("a good try still counts")
	}
}

// mcp calls a tool with a bearer token.
func (s *testServer) mcp(token, tool string, args any) *httptest.ResponseRecorder {
	b, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": tool, "arguments": args}})
	r := httptest.NewRequest("POST", "/mcp", strings.NewReader(string(b)))
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	s.h.ServeHTTP(w, r)
	return w
}

// connect registers a client called Claude and returns an access token for user.
func (s *testServer) connect(user, scope string) string {
	s.t.Helper()
	c, err := s.oauth.Register(oauth.RegisterRequest{ClientName: "Claude", RedirectURIs: []string{"http://localhost/cb"}})
	if err != nil {
		s.t.Fatal(err)
	}
	// RFC 7636 appendix B
	code := s.oauth.IssueCode(c.ClientID, "http://localhost/cb", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", scope, user)
	tok, oe := s.oauth.ExchangeCode(c.ClientID, "", code, "http://localhost/cb", "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
	if oe != nil {
		s.t.Fatal(oe)
	}
	return tok.AccessToken
}

// A connection made before teams keeps working and now shows who is behind it.
func TestOldConnectionBelongsToOwner(t *testing.T) {
	s := newTestServer(t)
	tok := s.connect("omkar", oauth.ScopeRead+" "+oauth.ScopeWrite)
	if err := s.oauth.AdoptLegacy(team.IDPrefix, s.team.Owner().ID); err != nil {
		t.Fatal(err)
	}
	s.want(s.mcp(tok, "whoami", nil), 200, `\"user\": \"omkar\"`)
	s.want(s.mcp(tok, "create_project", map[string]any{"name": "donna", "repo_url": "https://github.com/a/b"}), 200, `"isError":false`)
	b, _ := os.ReadFile(filepath.Join(s.cfg.DataDir, "audit.log"))
	if !strings.Contains(string(b), `"user":"omkar","userId":"`+s.team.Owner().ID+`","client":"Claude"`) {
		t.Fatalf("audit log: %s", b)
	}
	s.want(s.mcp(s.connect("u_gone", oauth.ScopeRead), "whoami", nil), 401, "")
}

func TestConsentAsksForCode(t *testing.T) {
	s := newTestServer(t)
	c, _ := s.oauth.Register(oauth.RegisterRequest{ClientName: "Claude", RedirectURIs: []string{"http://localhost/cb"}})
	q := url.Values{"response_type": {"code"}, "client_id": {c.ClientID}, "redirect_uri": {"http://localhost/cb"}, "code_challenge": {"x"}, "code_challenge_method": {"S256"}}
	hidden := regexp.MustCompile(`name="(req|step)" value="([^"]*)"`)
	post := func(page *httptest.ResponseRecorder, extra url.Values) *httptest.ResponseRecorder {
		f := url.Values{"decision": {"approve"}, "access": {"read"}}
		for k, v := range q {
			f[k] = v
		}
		for _, m := range hidden.FindAllStringSubmatch(page.Body.String(), -1) {
			f.Set(m[1], strings.ReplaceAll(m[2], "&#43;", "+"))
		}
		for k, v := range extra {
			f[k] = v
		}
		r := httptest.NewRequest("POST", "/oauth/authorize", strings.NewReader(f.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		w := httptest.NewRecorder()
		s.h.ServeHTTP(w, r)
		return w
	}
	page := s.do("", "GET", "/oauth/authorize?"+q.Encode(), nil)
	pw := url.Values{"username": {"omkar"}, "password": {testPassword}}
	s.want(post(page, pw), 403, "set up two-factor login first")

	secret, codes := s.twoFactor(s.team.Owner())
	page = post(page, pw)
	s.want(page, 200, "Code from your authenticator app")
	s.want(page, 200, `value="read" checked`)
	page = post(page, url.Values{"code": {"000000"}})
	s.want(page, 401, "Code from your authenticator app") // a wrong code stays on the step
	if w := post(page, url.Values{"code": {team.CodeAt(secret, time.Now())}}); w.Code != 302 || !strings.Contains(w.Header().Get("Location"), "code=") {
		t.Fatalf("got %d %s", w.Code, w.Body)
	}
	if w := post(page, url.Values{"recovery": {codes[0]}}); w.Code != 302 {
		t.Fatalf("recovery code: got %d %s", w.Code, w.Body)
	}
}

func TestSecureCookieFormats(t *testing.T) {
	k := secure.NewKeys(make([]byte, 32))
	good := k.SignSession(secure.Session{User: "u_1", Epoch: 2, Exp: time.Now().Add(time.Minute)})
	if ses, ok := k.VerifySession(good); !ok || ses.User != "u_1" || ses.Epoch != 2 {
		t.Fatalf("round trip: %+v %v", ses, ok)
	}
	old := k.SignSession(secure.Session{User: "u_1", Exp: time.Now().Add(-time.Minute)})
	enc, _, _ := strings.Cut(good, ".")
	for name, tok := range map[string]string{"expired": old, "unsigned": enc, "wrong key": enc + "." + k.MAC(enc), "empty": ""} {
		if _, ok := k.VerifySession(tok); ok {
			t.Errorf("%s cookie accepted", name)
		}
	}
}
