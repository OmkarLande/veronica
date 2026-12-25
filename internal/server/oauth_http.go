package server

import (
	"encoding/json"
	"html/template"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/OmkarLande/veronica/internal/audit"
	"github.com/OmkarLande/veronica/internal/oauth"
)

// apiBase is the public base URL of the machine-facing endpoints (MCP, token,
// registration): the hooks domain when set.
func (s *Server) apiBase(r *http.Request) string {
	if s.cfg.HooksDomain != "" {
		return "https://" + s.cfg.HooksDomain
	}
	if s.cfg.PublicURL != "" {
		return s.cfg.PublicURL
	}
	return requestOrigin(r)
}

// dashBase is where people sign in (the consent page).
func (s *Server) dashBase(r *http.Request) string {
	if s.cfg.DashboardDomain != "" {
		return "https://" + s.cfg.DashboardDomain
	}
	return s.apiBase(r)
}

func requestOrigin(r *http.Request) string {
	scheme := "http"
	if r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" {
		scheme = "https"
	}
	return scheme + "://" + r.Host
}

func (s *Server) registerOAuth(mux *http.ServeMux) {
	mux.HandleFunc("GET /.well-known/oauth-protected-resource", s.protectedResourceMeta)
	mux.HandleFunc("GET /.well-known/oauth-protected-resource/{rest...}", s.protectedResourceMeta)
	mux.HandleFunc("GET /.well-known/oauth-authorization-server", s.authServerMeta)
	mux.HandleFunc("GET /.well-known/oauth-authorization-server/{rest...}", s.authServerMeta)
	mux.HandleFunc("GET /.well-known/openid-configuration", s.authServerMeta)
	mux.HandleFunc("POST /oauth/register", perIP(20, time.Hour, s.oauthRegister))
	mux.HandleFunc("POST /oauth/token", perIP(120, time.Minute, s.oauthToken))
	mux.HandleFunc("GET /oauth/authorize", s.oauthAuthorizePage)
	mux.HandleFunc("POST /oauth/authorize", s.oauthAuthorizeSubmit)
}

func (s *Server) protectedResourceMeta(w http.ResponseWriter, r *http.Request) {
	base := s.apiBase(r)
	writeJSON(w, map[string]any{
		"resource":                 base + "/mcp",
		"authorization_servers":    []string{base},
		"scopes_supported":         []string{oauth.ScopeRead, oauth.ScopeWrite},
		"bearer_methods_supported": []string{"header"},
		"resource_name":            "Veronica",
	})
}

func (s *Server) authServerMeta(w http.ResponseWriter, r *http.Request) {
	base := s.apiBase(r)
	writeJSON(w, map[string]any{
		"issuer":                                base,
		"authorization_endpoint":                s.dashBase(r) + "/oauth/authorize",
		"token_endpoint":                        base + "/oauth/token",
		"registration_endpoint":                 base + "/oauth/register",
		"response_types_supported":              []string{"code"},
		"grant_types_supported":                 []string{"authorization_code", "refresh_token"},
		"code_challenge_methods_supported":      []string{"S256"},
		"token_endpoint_auth_methods_supported": []string{"none", "client_secret_post", "client_secret_basic"},
		"scopes_supported":                      []string{oauth.ScopeRead, oauth.ScopeWrite},
		"service_documentation":                 "https://github.com/OmkarLande/veronica",
	})
}

func oauthErr(w http.ResponseWriter, code int, e, desc string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": e, "error_description": desc})
}

func (s *Server) oauthRegister(w http.ResponseWriter, r *http.Request) {
	var req oauth.RegisterRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
		oauthErr(w, http.StatusBadRequest, "invalid_client_metadata", "invalid JSON")
		return
	}
	resp, err := s.oauth.Register(req)
	if err != nil {
		oauthErr(w, http.StatusBadRequest, "invalid_redirect_uri", err.Error())
		return
	}
	s.audit.Write(audit.Entry{User: "oauth", IP: clientIP(r), Action: "oauth.register", Target: resp.ClientName, Detail: resp.ClientID})
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(resp)
}

func (s *Server) oauthToken(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	if err := r.ParseForm(); err != nil {
		oauthErr(w, http.StatusBadRequest, "invalid_request", "bad form")
		return
	}
	clientID, secret, hasBasic := r.BasicAuth()
	if !hasBasic {
		clientID, secret = r.PostForm.Get("client_id"), r.PostForm.Get("client_secret")
	}
	var (
		resp *oauth.TokenResponse
		oe   *oauth.Error
	)
	switch r.PostForm.Get("grant_type") {
	case "authorization_code":
		resp, oe = s.oauth.ExchangeCode(clientID, secret, r.PostForm.Get("code"), r.PostForm.Get("redirect_uri"), r.PostForm.Get("code_verifier"))
	case "refresh_token":
		resp, oe = s.oauth.Refresh(clientID, secret, r.PostForm.Get("refresh_token"), func(user string) bool {
			u, ok := s.team.Get(user)
			return ok && !u.Disabled
		})
	default:
		oauthErr(w, http.StatusBadRequest, "unsupported_grant_type", "use authorization_code or refresh_token")
		return
	}
	if oe != nil {
		code := http.StatusBadRequest
		if oe.Code == "invalid_client" {
			code = http.StatusUnauthorized
		}
		oauthErr(w, code, oe.Code, oe.Description)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(resp)
}

// ---------------------------------------------------------------- consent

type authParams struct {
	ClientID, RedirectURI, State, Challenge, Method, Scope, Resource string
}

func readAuthParams(v url.Values) authParams {
	return authParams{
		ClientID: v.Get("client_id"), RedirectURI: v.Get("redirect_uri"), State: v.Get("state"),
		Challenge: v.Get("code_challenge"), Method: v.Get("code_challenge_method"), Scope: v.Get("scope"), Resource: v.Get("resource"),
	}
}

func (p authParams) canonical() string {
	return strings.Join([]string{p.ClientID, p.RedirectURI, p.State, p.Challenge, p.Method, p.Scope, p.Resource}, "\x1f")
}

func (s *Server) formToken(p authParams, exp int64) string {
	return strconv.FormatInt(exp, 10) + "." + s.keys.MAC("authorize\x1f"+strconv.FormatInt(exp, 10)+"\x1f"+p.canonical())
}

func (s *Server) checkFormToken(p authParams, tok string) bool {
	expS, _, ok := strings.Cut(tok, ".")
	exp, err := strconv.ParseInt(expS, 10, 64)
	if !ok || err != nil || time.Now().Unix() > exp {
		return false
	}
	want := s.formToken(p, exp)
	return secureEqual(want, tok)
}

func secureEqual(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	var v byte
	for i := 0; i < len(a); i++ {
		v |= a[i] ^ b[i]
	}
	return v == 0
}

// validate returns the client or a human-readable problem. Problems with the
// client or redirect URI are shown on the page, never redirected.
func (s *Server) validateAuth(p authParams, responseType string) (*oauthClientView, string) {
	if responseType != "code" {
		return nil, "Unsupported response_type (only \"code\")."
	}
	c, ok := s.oauth.Client(p.ClientID)
	if !ok {
		return nil, "Unknown client. Remove the connector and add it again."
	}
	if !c.HasRedirect(p.RedirectURI) {
		return nil, "This redirect address isn't registered for the client."
	}
	if p.Challenge == "" || p.Method != "S256" {
		return nil, "PKCE (S256) is required."
	}
	return &oauthClientView{Name: c.Name, Host: hostOf(p.RedirectURI)}, ""
}

type oauthClientView struct{ Name, Host string }

func hostOf(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	return u.Host
}

var consentTmpl = template.Must(template.New("consent").Parse(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Authorize · Veronica</title><link rel="icon" href="/logo.svg"><link rel="stylesheet" href="/style.css"></head>
<body><div class="login"><form class="login-card consent" method="post" action="/oauth/authorize">
<img src="/logo.svg" alt="" class="login-logo"><h1 class="wordmark">VERONICA</h1>
{{if .Problem}}<p class="error">{{.Problem}}</p>{{else}}
<p class="tagline">Connection request</p>
<p><b>{{.Client.Name}}</b> wants to use Veronica's tools.<br><span class="muted">Returns to {{.Client.Host}}</span></p>
{{if .Step}}
<input type="hidden" name="step" value="{{.Step}}">
<label>Code from your authenticator app<input name="code" inputmode="numeric" autocomplete="one-time-code" autofocus></label>
<details class="recovery"><summary>Use a recovery code</summary><label>Recovery code<input name="recovery" autocomplete="off" spellcheck="false"></label></details>
{{else if not .User}}
<label>Username<input name="username" autocomplete="username" required></label>
<label>Password<input name="password" type="password" autocomplete="current-password" required></label>
{{else}}<p class="muted">Signed in as {{.User}}</p>{{end}}
<label class="check consent-opt"><input type="radio" name="access" value="read" {{if not .WantWrite}}checked{{end}}> <span><b>Read only</b><br><span class="muted">See containers, services, projects, deployments, logs, schemas; run read-only SQL.</span></span></label>
<label class="check consent-opt"><input type="radio" name="access" value="write" {{if .WantWrite}}checked{{end}}> <span><b>Read + make changes</b><br><span class="muted">Also deploy, roll back, start/stop, install services, back up, write SQL (only when a call asks to), Vercel redeploy/rollback.</span></span></label>
{{range $k, $v := .Hidden}}<input type="hidden" name="{{$k}}" value="{{$v}}">{{end}}
{{if .Error}}<p class="error" role="alert">{{.Error}}</p>{{end}}
<div class="consent-actions"><button class="btn primary" name="decision" value="approve">Allow</button><button class="btn" name="decision" value="deny" formnovalidate>Deny</button></div>
<p class="muted small-text">You can revoke access anytime in Veronica → Settings.</p>
{{end}}</form></div></body></html>`))

type consentData struct {
	Problem, Error string
	User           string // signed in as; "" asks for a login
	Step           string // the password was right, ask for the code
	WantWrite      bool
	Client         *oauthClientView
	Hidden         map[string]string
}

// renderConsent shows the page. d carries a problem, an error or the login step.
func (s *Server) renderConsent(w http.ResponseWriter, r *http.Request, p authParams, d consentData, status int) {
	a, signedIn := s.session(r)
	if d.Problem == "" {
		d.Client, d.Problem = s.validateAuth(p, "code")
	}
	if d.Problem == "" && signedIn && a.User.MustSetUpTwoFactor() {
		d.Problem = needsTwoFactor
	}
	if d.Problem == "" {
		d.User = a.User.Username
		d.WantWrite = p.Scope == "" || oauth.HasScope(p.Scope, oauth.ScopeWrite)
		if v := r.PostForm.Get("access"); v != "" { // keep the choice when the page comes back
			d.WantWrite = v == "write"
		}
		d.Hidden = map[string]string{
			"client_id": p.ClientID, "redirect_uri": p.RedirectURI, "state": p.State, "code_challenge": p.Challenge,
			"code_challenge_method": p.Method, "scope": p.Scope, "resource": p.Resource,
			"req": s.formToken(p, time.Now().Add(15*time.Minute).Unix()),
		}
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = consentTmpl.Execute(w, d)
}

const needsTwoFactor = "Sign in to the dashboard and set up two-factor login first, then connect again."

func (s *Server) oauthAuthorizePage(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	p := readAuthParams(q)
	if q.Get("response_type") != "code" {
		s.renderConsent(w, r, p, consentData{Problem: "Unsupported response_type (only \"code\")."}, http.StatusBadRequest)
		return
	}
	s.renderConsent(w, r, p, consentData{}, http.StatusOK)
}

func (s *Server) oauthAuthorizeSubmit(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	if err := r.ParseForm(); err != nil {
		http.Error(w, "bad form", http.StatusBadRequest)
		return
	}
	p := readAuthParams(r.PostForm)
	if _, prob := s.validateAuth(p, "code"); prob != "" {
		s.renderConsent(w, r, p, consentData{Problem: prob}, http.StatusBadRequest)
		return
	}
	if !s.checkFormToken(p, r.PostForm.Get("req")) {
		s.renderConsent(w, r, p, consentData{Problem: "This sign-in page expired. Start the connection again from Claude."}, http.StatusBadRequest)
		return
	}
	redirect := func(params url.Values) {
		u, _ := url.Parse(p.RedirectURI)
		q := u.Query()
		for k, v := range params {
			q[k] = v
		}
		if p.State != "" {
			q.Set("state", p.State)
		}
		q.Set("iss", s.apiBase(r))
		u.RawQuery = q.Encode()
		http.Redirect(w, r, u.String(), http.StatusFound)
	}
	if r.PostForm.Get("decision") != "approve" {
		redirect(url.Values{"error": {"access_denied"}})
		return
	}
	a, ok := s.session(r)
	user := a.User
	if !ok {
		f := r.PostForm
		c := credentials{Username: f.Get("username"), Password: f.Get("password"), Step: f.Get("step"), Code: firstOf(f.Get("recovery"), f.Get("code"))}
		u, step, err := s.authenticate(r, c, "oauth consent")
		if err != nil {
			d := consentData{Error: err.Error()}
			if err == errCode {
				d.Step = c.Step // a wrong code stays on the code step
			}
			s.renderConsent(w, r, p, d, authStatus(err))
			return
		}
		if step != "" {
			s.renderConsent(w, r, p, consentData{Step: step}, http.StatusOK)
			return
		}
		user = u
	}
	if user.MustSetUpTwoFactor() {
		s.renderConsent(w, r, p, consentData{Problem: needsTwoFactor}, http.StatusForbidden)
		return
	}
	scope := oauth.ScopeRead
	if r.PostForm.Get("access") == "write" {
		scope += " " + oauth.ScopeWrite
	}
	c, _ := s.oauth.Client(p.ClientID)
	code := s.oauth.IssueCode(p.ClientID, p.RedirectURI, p.Challenge, scope, user.ID)
	s.audit.Write(audit.Entry{User: user.Username, UserID: user.ID, IP: clientIP(r), Action: "oauth.authorize", Target: c.Name, Detail: scope})
	redirect(url.Values{"code": {code}})
}

// ---------------------------------------------------------------- settings API

func (s *Server) listConnectedApps(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, map[string]any{"apps": s.oauth.Connected(actorOf(r).User.ID), "mcpUrl": s.apiBase(r) + "/mcp"})
}

func (s *Server) revokeConnectedApp(w http.ResponseWriter, r *http.Request) {
	id, user := r.PathValue("id"), actorOf(r).User.ID
	name := ""
	for _, a := range s.oauth.Connected(user) {
		if a.ClientID == id {
			name = a.Name
		}
	}
	if name == "" {
		writeErr(w, http.StatusNotFound, "connection not found")
		return
	}
	if err := s.oauth.Revoke(id, user); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.record(r, "oauth.revoke", name, id)
	writeJSON(w, map[string]bool{"ok": true})
}
