// Package server is Veronica's HTTP layer: the dashboard, its JSON API and
// the GitHub webhook endpoint.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/OmkarLande/veronica/internal/audit"
	"github.com/OmkarLande/veronica/internal/backups"
	"github.com/OmkarLande/veronica/internal/caddy"
	"github.com/OmkarLande/veronica/internal/config"
	"github.com/OmkarLande/veronica/internal/dbx"
	"github.com/OmkarLande/veronica/internal/dockerx"
	"github.com/OmkarLande/veronica/internal/notify"
	"github.com/OmkarLande/veronica/internal/oauth"
	"github.com/OmkarLande/veronica/internal/pipeline"
	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/servers"
	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/internal/templates"
)

const (
	sessionCookie = "vero_session"
	sessionTTL    = 12 * time.Hour
)

var (
	nameRe   = regexp.MustCompile(`^[a-z][a-z0-9-]{1,30}[a-z0-9]$`)
	domainRe = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$`)
	branchRe = regexp.MustCompile(`^[A-Za-z0-9._/-]{1,100}$`)
	imageRe  = regexp.MustCompile(`^[a-z0-9][a-z0-9._/-]*(:[A-Za-z0-9._-]+)?$`)
)

type Server struct {
	cfg      *config.Config
	keys     *secure.Keys
	store    *store.Store
	audit    *audit.Log
	caddy    *caddy.Client
	pipeline *pipeline.Engine
	dbx      *dbx.Runner
	backups  *backups.Manager
	oauth    *oauth.Server
	mon      *monitor
	servers  *servers.Manager
	api      http.Handler
	web      fs.FS
	Version  string
	limiter  *loginLimiter
	routeMu  sync.Mutex
}

func New(cfg *config.Config, keys *secure.Keys, st *store.Store, au *audit.Log, web fs.FS) *Server {
	s := &Server{
		cfg: cfg, keys: keys, store: st, audit: au,
		caddy: caddy.New(cfg.CaddyAdmin, cfg.ACMEEmail), web: web, limiter: newLoginLimiter(),
	}
	s.servers = servers.New(cfg.DataDir, st)
	if err := s.servers.Sync(); err != nil {
		log.Printf("warning: ssh config: %v", err)
	}
	dbx.HostFor = servers.DockerHost
	s.pipeline = pipeline.New(st, cfg.DataDir, cfg.AppNetwork, s.ApplyRoutes)
	s.pipeline.Remote = s.servers
	s.pipeline.HostFor = servers.DockerHost
	s.dbx = &dbx.Runner{Network: cfg.AppNetwork, TmpDir: filepath.Join(cfg.DataDir, "tmp"), AgentImage: os.Getenv("VERONICA_DBAGENT_IMAGE")}
	s.backups = backups.New(st, s.dbx, cfg.DataDir)
	var extra []string
	for _, p := range strings.Split(os.Getenv("VERONICA_OAUTH_REDIRECTS"), ",") {
		if p = strings.TrimSpace(p); p != "" {
			extra = append(extra, p)
		}
	}
	var err error
	if s.oauth, err = oauth.Open(cfg.DataDir, extra); err != nil {
		log.Fatalf("oauth state: %v", err)
	}
	s.backups.OnEvent = func(action, target, detail string) {
		au.Write(audit.Entry{User: "veronica", IP: "-", Action: action, Target: target, Detail: detail})
		switch action {
		case "backup.failed":
			s.notify(notify.Event{Kind: "backup_failed", Name: target, Detail: detail, Title: "⚠️ Backup failed: " + target, Body: detail})
		case "backup.success":
			s.notify(notify.Event{Kind: "backup_ok", Name: target, Detail: detail, Title: "💾 Backup done: " + target, Body: detail})
		}
	}
	s.pipeline.OnFailed = s.notifyDeployFailed
	s.pipeline.OnStarted = s.notifyBuildStarted
	s.pipeline.OnSucceeded = s.notifyDeploySucceeded
	go s.watchCloud()
	s.startMonitor()
	return s
}

// ApplyRoutes rebuilds every Caddy route from Veronica's state.
func (s *Server) ApplyRoutes(ctx context.Context) error {
	s.routeMu.Lock()
	defer s.routeMu.Unlock()
	var routes []caddy.Route
	if s.cfg.DashboardDomain != "" {
		routes = append(routes, caddy.Route{Host: s.cfg.DashboardDomain, Upstream: s.cfg.DashboardUpstream})
	}
	if s.cfg.HooksDomain != "" {
		routes = append(routes, caddy.Route{Host: s.cfg.HooksDomain, Upstream: s.cfg.DashboardUpstream,
			Paths: []string{"/hooks/*", "/healthz", "/mcp", "/.well-known/*", "/oauth/token", "/oauth/register", "/s/*"}})
	}
	for _, p := range s.store.Projects() {
		if p.Domain != "" && p.Current != "" && p.Port > 0 && p.ServerID == "" && p.Mode != "compose" {
			routes = append(routes, caddy.Route{Host: p.Domain, Upstream: fmt.Sprintf("%s:%d", p.Current, p.Port)})
		}
	}
	for _, sv := range s.store.Services() {
		if sv.Domain != "" && sv.Port > 0 && sv.ServerID == "" {
			routes = append(routes, caddy.Route{Host: sv.Domain, Upstream: fmt.Sprintf("%s:%d", sv.Container, sv.Port)})
		}
	}
	return s.caddy.Apply(ctx, routes)
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	// public
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) })
	mux.HandleFunc("POST /hooks/github/{id}", s.githubHook)
	mux.HandleFunc("GET /s/{token}", s.shareDownload) // Veronica share links
	mux.HandleFunc("POST /api/login", s.login)
	mux.HandleFunc("POST /api/logout", s.logout)

	// authenticated API
	api := http.NewServeMux()
	api.HandleFunc("GET /api/me", s.me)
	api.HandleFunc("GET /api/overview", s.overview)
	api.HandleFunc("GET /api/containers", s.containers)
	api.HandleFunc("POST /api/containers/{name}/{action}", s.containerAction)
	api.HandleFunc("GET /api/containers/{name}/logs", s.containerLogs)

	api.HandleFunc("GET /api/templates", s.listTemplates)
	api.HandleFunc("GET /api/services", s.listServices)
	api.HandleFunc("POST /api/services", s.createService)
	api.HandleFunc("POST /api/services/{id}/{action}", s.serviceAction)
	api.HandleFunc("GET /api/services/{id}/logs", s.serviceLogs)
	api.HandleFunc("DELETE /api/services/{id}", s.deleteService)
	api.HandleFunc("PUT /api/services/{id}", s.updateService)

	api.HandleFunc("GET /api/health", s.healthList)
	api.HandleFunc("GET /api/projects", s.listProjects)
	api.HandleFunc("POST /api/projects", s.createProject)
	api.HandleFunc("GET /api/projects/{id}", s.getProject)
	api.HandleFunc("PUT /api/projects/{id}", s.updateProject)
	api.HandleFunc("PUT /api/projects/{id}/domains", s.setProjectDomains)
	api.HandleFunc("PUT /api/projects/{id}/notify", s.setProjectNotify)
	api.HandleFunc("DELETE /api/projects/{id}", s.deleteProject)
	api.HandleFunc("POST /api/projects/{id}/deploy", s.deployProject)
	api.HandleFunc("POST /api/projects/{id}/rollback", s.rollbackProject)
	api.HandleFunc("GET /api/projects/{id}/webhook", s.projectWebhook)
	api.HandleFunc("GET /api/projects/{id}/env", s.projectEnv)
	api.HandleFunc("PATCH /api/projects/{id}/env", s.patchProjectEnv)
	api.HandleFunc("GET /api/deployments", s.listDeployments)
	api.HandleFunc("GET /api/deployments/{id}/log", s.deploymentLog)
	api.HandleFunc("POST /api/deployments/{id}/cancel", s.cancelDeployment)

	s.registerIntegrations(api)
	s.registerServers(api)
	api.HandleFunc("GET /api/mcp/apps", s.listConnectedApps)
	api.HandleFunc("DELETE /api/mcp/apps/{id}", s.revokeConnectedApp)
	api.HandleFunc("GET /api/audit", s.listAudit)
	api.HandleFunc("POST /api/routes/apply", s.reapplyRoutes)
	mux.Handle("/api/", s.requireAuth(api))
	// Public: the landing page asks "signed in?" here, so signed-out visitors get a 200, not a 401 logged in the console.
	mux.HandleFunc("GET /api/session", func(w http.ResponseWriter, r *http.Request) {
		ok := false
		if c, err := r.Cookie(sessionCookie); err == nil {
			_, ok = s.keys.VerifySession(c.Value)
		}
		writeJSON(w, map[string]bool{"signedIn": ok})
	})
	s.api = api

	// MCP + OAuth (machine-facing; also exposed on the hooks domain)
	s.registerOAuth(mux)
	mux.HandleFunc("/mcp", s.mcpHandler)

	// dashboard (static SPA)
	static := http.FileServerFS(s.web)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.NotFound(w, r)
			return
		}
		if _, err := fs.Stat(s.web, strings.TrimPrefix(r.URL.Path, "/")); err != nil || r.URL.Path == "/" {
			r.URL.Path = "/"
		} else if strings.HasPrefix(r.URL.Path, "/assets/") {
			// Vite content-hashes these names, so they never change; embedded files carry no modtime to revalidate with.
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		static.ServeHTTP(w, r)
	})

	return securityHeaders(mux)
}

// The dashboard serves site.webmanifest; Go has no built-in type for it.
func init() { _ = mime.AddExtensionType(".webmanifest", "application/manifest+json") }

// ---------- middleware ----------

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'")
		next.ServeHTTP(w, r)
	})
}

type ctxKey struct{}

func (s *Server) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(sessionCookie)
		user, ok := "", false
		if err == nil {
			user, ok = s.keys.VerifySession(c.Value)
		}
		if !ok {
			writeErr(w, http.StatusUnauthorized, "not logged in")
			return
		}
		// CSRF: state-changing calls must carry a custom header, which a
		// cross-site form or image can't send.
		if r.Method != http.MethodGet && r.Header.Get("X-Veronica") != "1" {
			writeErr(w, http.StatusForbidden, "missing X-Veronica header")
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, user)))
	})
}

func userOf(r *http.Request) string { u, _ := r.Context().Value(ctxKey{}).(string); return u }

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	// Behind Caddy on the private network, trust its X-Forwarded-For.
	if ip := net.ParseIP(host); ip != nil && ip.IsPrivate() {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			return strings.TrimSpace(strings.Split(xff, ",")[0])
		}
	}
	return host
}

func (s *Server) record(r *http.Request, action, target, detail string) {
	s.audit.Write(audit.Entry{User: userOf(r), IP: clientIP(r), Action: action, Target: target, Detail: detail})
}

// ---------- auth ----------

type loginLimiter struct {
	mu    sync.Mutex
	fails map[string][]time.Time
}

func newLoginLimiter() *loginLimiter { return &loginLimiter{fails: map[string][]time.Time{}} }

func (l *loginLimiter) blocked(ip string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	cut := time.Now().Add(-15 * time.Minute)
	var recent []time.Time
	for _, t := range l.fails[ip] {
		if t.After(cut) {
			recent = append(recent, t)
		}
	}
	l.fails[ip] = recent
	return len(recent) >= 5
}

func (l *loginLimiter) fail(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.fails[ip] = append(l.fails[ip], time.Now())
}

func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r)
	if s.limiter.blocked(ip) {
		writeErr(w, http.StatusTooManyRequests, "too many failed attempts; try again in 15 minutes")
		return
	}
	var body struct{ Username, Password string }
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	okUser := body.Username == s.cfg.AdminUser
	okPass := secure.CheckPassword(s.cfg.AdminPasswordHash, body.Password)
	if !okUser || !okPass {
		s.limiter.fail(ip)
		s.audit.Write(audit.Entry{User: body.Username, IP: ip, Action: "login.failed"})
		time.Sleep(500 * time.Millisecond)
		writeErr(w, http.StatusUnauthorized, "wrong username or password")
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: s.keys.SignSession(body.Username, sessionTTL), Path: "/",
		HttpOnly: true, Secure: s.cfg.SecureCookie, SameSite: http.SameSiteStrictMode, MaxAge: int(sessionTTL.Seconds()),
	})
	s.audit.Write(audit.Entry{User: body.Username, IP: ip, Action: "login"})
	writeJSON(w, map[string]string{"user": body.Username})
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: sessionCookie, Value: "", Path: "/", MaxAge: -1,
		HttpOnly: true, Secure: s.cfg.SecureCookie, SameSite: http.SameSiteStrictMode})
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) me(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, map[string]any{
		"user": userOf(r), "routing": s.caddy.Enabled(), "publicUrl": s.publicURL(r),
		"dashboardDomain": s.cfg.DashboardDomain, "hooksDomain": s.cfg.HooksDomain,
	})
}

// ---------- overview ----------

func (s *Server) overview(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	out := map[string]any{
		"projects": len(s.store.Projects()), "services": len(s.store.Services()),
		"deployments": s.store.Deployments("", 8), "dockerOk": true,
	}
	cs, err := dockerx.List(ctx)
	if err != nil {
		out["dockerOk"] = false
		out["dockerError"] = err.Error()
	}
	running := 0
	for _, c := range cs {
		if c.State == "running" {
			running++
		}
	}
	out["containers"], out["running"] = len(cs), running
	writeJSON(w, out)
}

// ---------- containers ----------

func (s *Server) containers(w http.ResponseWriter, r *http.Request) {
	_, sctx, ok := s.serverParam(w, r)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(sctx, 30*time.Second)
	defer cancel()
	cs, err := dockerx.List(ctx)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	if cs == nil {
		cs = []dockerx.Container{}
	}
	writeJSON(w, cs)
}

var containerNameRe = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]+$`)

func (s *Server) containerAction(w http.ResponseWriter, r *http.Request) {
	name, action := r.PathValue("name"), r.PathValue("action")
	if !containerNameRe.MatchString(name) {
		writeErr(w, http.StatusBadRequest, "bad container name")
		return
	}
	srv, sctx, ok := s.serverParam(w, r)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(sctx, 60*time.Second)
	defer cancel()
	if err := dockerx.Action(ctx, action, name); err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	s.record(r, "container."+action, name, serverLabel(srv))
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) containerLogs(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if !containerNameRe.MatchString(name) {
		writeErr(w, http.StatusBadRequest, "bad container name")
		return
	}
	_, sctx, ok := s.serverParam(w, r)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(sctx, 30*time.Second)
	defer cancel()
	out, err := dockerx.Logs(ctx, name, 300)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, map[string]string{"logs": out})
}

// ---------- services (one-click) ----------

func (s *Server) listTemplates(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, templates.List())
}

func (s *Server) listServices(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, s.store.Services())
}

func (s *Server) serviceDir(name string) string {
	return filepath.Join(s.cfg.DataDir, "services", name)
}

func (s *Server) createService(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Template string            `json:"template"`
		Name     string            `json:"name"`
		Domain   string            `json:"domain"`
		ServerID string            `json:"serverId"`
		Values   map[string]string `json:"values"`
	}
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	body.Name, body.Domain = strings.ToLower(strings.TrimSpace(body.Name)), strings.ToLower(strings.TrimSpace(body.Domain))
	t, err := templates.Get(body.Template)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if !nameRe.MatchString(body.Name) {
		writeErr(w, http.StatusBadRequest, "name: 3–32 chars, lowercase letters, digits and dashes")
		return
	}
	if body.Domain != "" && !domainRe.MatchString(body.Domain) {
		writeErr(w, http.StatusBadRequest, "domain looks invalid")
		return
	}
	if s.store.NameTaken(body.Name) {
		writeErr(w, http.StatusConflict, "that name is already in use")
		return
	}
	if body.ServerID == servers.LocalID {
		body.ServerID = ""
	}
	network := s.cfg.AppNetwork
	if body.ServerID != "" {
		srv, err := s.store.Server(body.ServerID)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "unknown server")
			return
		}
		// A domain on another server is only the app's public URL (e.g. n8n's webhook URL);
		// ApplyRoutes routes local services only, so that server's own proxy must route it.
		if srv.Network != "" {
			network = srv.Network
		}
	}
	sctx, _ := s.serverCtx(r.Context(), body.ServerID)
	sv := store.Service{
		ID: secure.RandomToken(6), Name: body.Name, Template: t.ID, Domain: body.Domain,
		Port: t.Port, Container: "vero-svc-" + body.Name, ServerID: body.ServerID, CreatedAt: time.Now().UTC(),
	}
	dir := s.serviceDir(sv.Name)
	final, err := templates.Install(t.ID, dir, map[string]string{
		"VERO_CONTAINER": sv.Container, "VERO_NETWORK": network, "DOMAIN": body.Domain,
	}, body.Values)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(sctx, 10*time.Minute)
	defer cancel()
	if err := dockerx.EnsureNetwork(ctx, network); err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	var log strings.Builder
	if err := templates.Compose(ctx, &log, sv.Container, dir, "up", "-d"); err != nil {
		writeErr(w, http.StatusBadGateway, "compose up failed: "+tail(log.String(), 1500))
		return
	}
	if err := s.store.PutService(sv); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	routeWarn := ""
	if err := s.ApplyRoutes(ctx); err != nil {
		routeWarn = err.Error()
	} else if sv.ServerID != "" && sv.Domain != "" {
		routeWarn = fmt.Sprintf("Veronica doesn't route services on other servers: point %s at %s:%d in that server's proxy", sv.Domain, sv.Container, sv.Port)
	}
	s.record(r, "service.create", sv.Name, t.ID)
	// Return generated secrets once so the user can save them.
	secrets := map[string]string{}
	for _, f := range t.Fields {
		secrets[f.Key] = final[f.Key]
	}
	writeJSON(w, map[string]any{"service": sv, "values": secrets, "routeWarning": routeWarn})
}

func (s *Server) serviceAction(w http.ResponseWriter, r *http.Request) {
	sv, err := s.store.Service(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "service not found")
		return
	}
	var args []string
	switch r.PathValue("action") {
	case "start":
		args = []string{"up", "-d"}
	case "stop":
		args = []string{"stop"}
	case "restart":
		args = []string{"restart"}
	case "update":
		args = []string{"up", "-d", "--pull", "always"}
	default:
		writeErr(w, http.StatusBadRequest, "unknown action")
		return
	}
	sctx, err := s.serverCtx(r.Context(), sv.ServerID)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "service's server is gone")
		return
	}
	ctx, cancel := context.WithTimeout(sctx, 10*time.Minute)
	defer cancel()
	var log strings.Builder
	if err := templates.Compose(ctx, &log, sv.Container, s.serviceDir(sv.Name), args...); err != nil {
		writeErr(w, http.StatusBadGateway, tail(log.String(), 1500))
		return
	}
	s.record(r, "service."+r.PathValue("action"), sv.Name, serverLabel(sv.ServerID))
	writeJSON(w, map[string]any{"ok": true, "output": tail(log.String(), 3000)})
}

func (s *Server) serviceLogs(w http.ResponseWriter, r *http.Request) {
	sv, err := s.store.Service(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "service not found")
		return
	}
	sctx, err := s.serverCtx(r.Context(), sv.ServerID)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "service's server is gone")
		return
	}
	ctx, cancel := context.WithTimeout(sctx, 30*time.Second)
	defer cancel()
	var log strings.Builder
	_ = templates.Compose(ctx, &log, sv.Container, s.serviceDir(sv.Name), "logs", "--tail", "300", "--timestamps")
	writeJSON(w, map[string]string{"logs": log.String()})
}

// updateService changes a service's domain. It is also written to the service's .env
// (templates like n8n read DOMAIN), which takes effect on the next "update" action.
func (s *Server) updateService(w http.ResponseWriter, r *http.Request) {
	sv, err := s.store.Service(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "service not found")
		return
	}
	var body struct {
		Domain string `json:"domain"`
	}
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	domain := strings.ToLower(strings.TrimSpace(body.Domain))
	if domain != "" && !domainRe.MatchString(domain) {
		writeErr(w, http.StatusBadRequest, "domain looks invalid")
		return
	}
	envPath := filepath.Join(s.serviceDir(sv.Name), ".env")
	if env, err := readEnvFile(envPath); err == nil {
		if _, uses := env["DOMAIN"]; uses {
			env["DOMAIN"] = domain
			if err := templates.WriteEnvFile(envPath, env); err != nil {
				writeErr(w, http.StatusInternalServerError, err.Error())
				return
			}
		}
	}
	sv.Domain = domain
	if err := s.store.PutService(sv); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	routeWarn := ""
	if err := s.ApplyRoutes(r.Context()); err != nil {
		routeWarn = err.Error()
	} else if sv.ServerID != "" && domain != "" {
		routeWarn = fmt.Sprintf("Veronica doesn't route services on other servers: point %s at %s:%d in that server's proxy", domain, sv.Container, sv.Port)
	}
	s.record(r, "service.update", sv.Name, "domain="+domain)
	writeJSON(w, map[string]any{"service": sv, "routeWarning": routeWarn})
}

func (s *Server) deleteService(w http.ResponseWriter, r *http.Request) {
	sv, err := s.store.Service(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "service not found")
		return
	}
	withData := r.URL.Query().Get("volumes") == "true"
	args := []string{"down"}
	if withData {
		args = append(args, "-v")
	}
	sctx, err := s.serverCtx(r.Context(), sv.ServerID)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "service's server is gone")
		return
	}
	ctx, cancel := context.WithTimeout(sctx, 5*time.Minute)
	defer cancel()
	var log strings.Builder
	if err := templates.Compose(ctx, &log, sv.Container, s.serviceDir(sv.Name), args...); err != nil {
		writeErr(w, http.StatusBadGateway, tail(log.String(), 1500))
		return
	}
	_ = os.RemoveAll(s.serviceDir(sv.Name))
	_ = s.store.DeleteService(sv.ID)
	_ = s.ApplyRoutes(ctx)
	s.record(r, "service.delete", sv.Name, fmt.Sprintf("volumes=%v", withData))
	writeJSON(w, map[string]bool{"ok": true})
}

// ---------- projects (CI/CD) ----------

type projectInput struct {
	Name        string            `json:"name"`
	RepoURL     string            `json:"repoUrl"`
	Branch      string            `json:"branch"`
	Dockerfile  string            `json:"dockerfile"`
	Context     string            `json:"context"`
	Port        int               `json:"port"`
	Domain      string            `json:"domain"`
	TestImage   string            `json:"testImage"`
	TestCommand string            `json:"testCommand"`
	AutoDeploy  bool              `json:"autoDeploy"`
	ServerID    string            `json:"serverId"`
	Mode        string            `json:"mode"` // image | compose
	RemoteDir   string            `json:"remoteDir"`
	ComposeFile string            `json:"composeFile"`
	Services    string            `json:"services"`
	HostSteps   bool              `json:"hostSteps"`
	HealthURL   string            `json:"healthUrl"`
	GitToken    *string           `json:"gitToken"` // nil = keep
	Env         map[string]string `json:"env"`      // nil = keep
}

func (in *projectInput) validate(allowHTTP bool) error {
	in.RepoURL = strings.TrimSpace(in.RepoURL)
	in.Domain = strings.ToLower(strings.TrimSpace(in.Domain))
	in.HealthURL = strings.TrimSpace(in.HealthURL)
	if err := checkHealthURL(in.HealthURL); err != nil {
		return err
	}
	if in.Branch == "" {
		in.Branch = "main"
	}
	if in.ServerID == servers.LocalID {
		in.ServerID = ""
	}
	if in.Mode == "" {
		in.Mode = "image"
	}
	switch in.Mode {
	case "compose":
		if in.ServerID == "" {
			return errors.New("\"git pull + compose\" projects run on a remote server; pick one")
		}
		if err := pipeline.ValidateCompose(strings.TrimRight(in.RemoteDir, "/"), in.ComposeFile, in.Services, in.Branch); err != nil {
			return err
		}
		in.RemoteDir = strings.TrimRight(in.RemoteDir, "/")
		if in.Domain != "" {
			return errors.New("compose projects keep their existing proxy setup; leave the domain empty")
		}
		if in.RepoURL == "" && in.TestCommand != "" {
			return errors.New("running tests needs the repo URL (tests run on Veronica's server)")
		}
		if in.RepoURL == "" {
			return nil
		}
	case "image":
		if in.ServerID != "" && in.Domain != "" {
			return errors.New("domains are routed by this server's Caddy; leave the domain empty for projects on another server")
		}
	default:
		return errors.New("mode must be image or compose")
	}
	if !strings.HasPrefix(in.RepoURL, "https://") && !(allowHTTP && strings.HasPrefix(in.RepoURL, "http://")) {
		return errors.New("repo URL must start with https://")
	}
	if !branchRe.MatchString(in.Branch) || strings.HasPrefix(in.Branch, "-") {
		return errors.New("invalid branch name")
	}
	if in.Domain != "" && !domainRe.MatchString(in.Domain) {
		return errors.New("domain looks invalid")
	}
	if in.Port < 0 || in.Port > 65535 {
		return errors.New("invalid port")
	}
	if in.Domain != "" && in.Port == 0 {
		return errors.New("set the port your app listens on so the domain can reach it")
	}
	if in.TestImage != "" && !imageRe.MatchString(in.TestImage) {
		return errors.New("test image looks invalid")
	}
	for k := range in.Env {
		if !templates.ValidEnvKey(k) {
			return fmt.Errorf("invalid env var name %q", k)
		}
	}
	return nil
}

// checkHealthURL validates the optional monitored URL.
func checkHealthURL(u string) error {
	if u == "" {
		return nil
	}
	if !strings.HasPrefix(u, "https://") && !strings.HasPrefix(u, "http://") || len(u) > 500 {
		return errors.New("health URL must start with http:// or https://")
	}
	return nil
}

type projectView struct {
	store.Project
	HasGitToken bool     `json:"hasGitToken"`
	EnvKeys     []string `json:"envKeys"`
}

func view(p store.Project) projectView {
	v := projectView{Project: p, HasGitToken: p.GitToken != "", EnvKeys: []string{}}
	for k := range p.Env {
		v.EnvKeys = append(v.EnvKeys, k)
	}
	return v
}

func (s *Server) listProjects(w http.ResponseWriter, r *http.Request) {
	out := []projectView{}
	for _, p := range s.store.Projects() {
		out = append(out, view(p))
	}
	writeJSON(w, out)
}

func (s *Server) getProject(w http.ResponseWriter, r *http.Request) {
	p, err := s.store.Project(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "project not found")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	images := s.pipeline.Images(ctx, p)
	if images == nil {
		images = []string{} // compose projects have none; the UI reads images.length
	}
	writeJSON(w, map[string]any{
		"project": view(p), "deployments": s.store.Deployments(p.ID, 25),
		"images":  images,
		"commits": deployedCommits(s.store.Deployments(p.ID, 50)),
	})
}

func (s *Server) createProject(w http.ResponseWriter, r *http.Request) {
	var in projectInput
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	p, code, err := s.newProject(r.Context(), in, nil)
	if err != nil {
		writeErr(w, code, err.Error())
		return
	}
	s.record(r, "project.create", p.Name, p.RepoURL)
	writeJSON(w, view(p))
}

// newProject validates in and stores a new project; tweak (optional) can set fields
// projectInput doesn't carry before it is saved. On error it returns the HTTP status.
func (s *Server) newProject(ctx context.Context, in projectInput, tweak func(*store.Project)) (store.Project, int, error) {
	in.Name = strings.ToLower(strings.TrimSpace(in.Name))
	if !nameRe.MatchString(in.Name) {
		return store.Project{}, http.StatusBadRequest, errors.New("name: 3–32 chars, lowercase letters, digits and dashes")
	}
	if err := in.validate(s.cfg.AllowHTTPRepos); err != nil {
		return store.Project{}, http.StatusBadRequest, err
	}
	if _, err := s.serverCtx(ctx, in.ServerID); err != nil {
		return store.Project{}, http.StatusBadRequest, errors.New("unknown server")
	}
	if s.store.NameTaken(in.Name) {
		return store.Project{}, http.StatusConflict, errors.New("that name is already in use")
	}
	p := store.Project{
		ID: secure.RandomToken(6), Name: in.Name, CreatedAt: time.Now().UTC(),
		WebhookKey: secure.RandomToken(24), Env: map[string]string{},
	}
	apply(&p, in)
	if tweak != nil {
		tweak(&p)
	}
	if err := s.store.PutProject(p); err != nil {
		return store.Project{}, http.StatusInternalServerError, err
	}
	return p, 0, nil
}

func apply(p *store.Project, in projectInput) {
	p.RepoURL, p.Branch, p.Dockerfile, p.Context = in.RepoURL, in.Branch, in.Dockerfile, in.Context
	p.ServerID, p.Mode, p.RemoteDir, p.ComposeFile, p.Services = in.ServerID, in.Mode, in.RemoteDir, in.ComposeFile, strings.Join(strings.Fields(in.Services), " ")
	p.HostSteps = in.HostSteps && in.Mode == "compose"
	p.Port, p.Domain, p.TestImage, p.TestCommand, p.AutoDeploy = in.Port, in.Domain, in.TestImage, strings.TrimSpace(in.TestCommand), in.AutoDeploy
	p.HealthURL = in.HealthURL
	if in.GitToken != nil {
		p.GitToken = strings.TrimSpace(*in.GitToken)
	}
	if in.Env != nil {
		p.Env = in.Env
	}
}

// setProjectDomains sets or clears public domains per compose service (merge: an empty
// value removes one). They're informational: the project's server routes them itself.
func (s *Server) setProjectDomains(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Domains map[string]string `json:"domains"`
	}
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	id := r.PathValue("id")
	cur, err := s.store.Project(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "project not found")
		return
	}
	merged, err := mergeDomains(cur.Domains, body.Domains)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.store.UpdateProject(id, func(p *store.Project) { p.Domains = merged }); err != nil {
		writeErr(w, http.StatusNotFound, "project not found")
		return
	}
	var changes []string
	for svc, d := range body.Domains {
		changes = append(changes, svc+"="+strings.ToLower(strings.TrimSpace(d)))
	}
	sort.Strings(changes)
	s.record(r, "project.domains", cur.Name, strings.Join(changes, " "))
	p, _ := s.store.Project(id)
	writeJSON(w, view(p))
}

// mergeDomains applies changes (service -> domain, "" removes) to cur without modifying it.
func mergeDomains(cur, changes map[string]string) (map[string]string, error) {
	out := map[string]string{}
	for k, v := range cur {
		out[k] = v
	}
	for svc, d := range changes {
		if !pipeline.ServiceNameRe.MatchString(svc) {
			return nil, fmt.Errorf("invalid service name %q", svc)
		}
		d = strings.ToLower(strings.TrimSpace(d))
		if d == "" {
			delete(out, svc)
			continue
		}
		if !domainRe.MatchString(d) {
			return nil, fmt.Errorf("domain %q looks invalid", d)
		}
		out[svc] = d
	}
	if len(out) > 50 {
		return nil, errors.New("at most 50 domains per project")
	}
	return out, nil
}

func (s *Server) updateProject(w http.ResponseWriter, r *http.Request) {
	var in projectInput
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := in.validate(s.cfg.AllowHTTPRepos); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if _, err := s.serverCtx(r.Context(), in.ServerID); err != nil {
		writeErr(w, http.StatusBadRequest, "unknown server")
		return
	}
	id := r.PathValue("id")
	var name string
	err := s.store.UpdateProject(id, func(p *store.Project) { apply(p, in); name = p.Name })
	if err != nil {
		writeErr(w, http.StatusNotFound, "project not found")
		return
	}
	routeWarn := ""
	if err := s.ApplyRoutes(r.Context()); err != nil {
		routeWarn = err.Error()
	}
	s.record(r, "project.update", name, "")
	p, _ := s.store.Project(id)
	writeJSON(w, map[string]any{"project": view(p), "routeWarning": routeWarn})
}

func (s *Server) deleteProject(w http.ResponseWriter, r *http.Request) {
	p, err := s.store.Project(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "project not found")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	if p.Current != "" && p.Mode != "compose" {
		if sctx, err := s.serverCtx(ctx, p.ServerID); err == nil {
			_ = dockerx.Remove(sctx, p.Current)
		}
	}
	_ = s.store.DeleteProject(p.ID)
	_ = s.ApplyRoutes(ctx)
	s.record(r, "project.delete", p.Name, "")
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) deployProject(w http.ResponseWriter, r *http.Request) {
	p, err := s.store.Project(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "project not found")
		return
	}
	// Optional "build with parameters" body: {branch, commit, env}
	var in struct {
		Branch string            `json:"branch"`
		Commit string            `json:"commit"`
		Env    map[string]string `json:"env"`
	}
	if r.ContentLength > 0 {
		if err := decode(r, &in); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	trigger := "manual"
	if strings.HasPrefix(userOf(r), "mcp:") {
		trigger = "mcp"
	}
	d, err := s.pipeline.Enqueue(p.ID, pipeline.EnqueueOpts{Trigger: trigger, By: userOf(r),
		Params: pipeline.Params{Branch: strings.TrimSpace(in.Branch), Ref: strings.TrimSpace(in.Commit), Env: in.Env}})
	if err != nil {
		code := http.StatusServiceUnavailable
		if strings.Contains(err.Error(), "invalid") || strings.Contains(err.Error(), "must be") || strings.Contains(err.Error(), "may not") {
			code = http.StatusBadRequest
		}
		writeErr(w, code, err.Error())
		return
	}
	s.record(r, "project.deploy", p.Name, d.ID)
	writeJSON(w, d)
}

func (s *Server) rollbackProject(w http.ResponseWriter, r *http.Request) {
	p, err := s.store.Project(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "project not found")
		return
	}
	var body struct{ Image, Commit string }
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if p.Mode == "compose" {
		ok := false
		for _, c := range deployedCommits(s.store.Deployments(p.ID, 50)) {
			if c["commit"] == body.Commit {
				ok = true
			}
		}
		if !ok {
			writeErr(w, http.StatusBadRequest, "pick a commit from this project's deploy history")
			return
		}
		d, err := s.pipeline.Enqueue(p.ID, pipeline.EnqueueOpts{Trigger: "rollback", By: userOf(r), Commit: body.Commit,
			Message: "rollback to " + body.Commit[:7], Rollback: pipeline.RollbackRef + body.Commit})
		if err != nil {
			writeErr(w, http.StatusServiceUnavailable, err.Error())
			return
		}
		s.record(r, "project.rollback", p.Name, body.Commit)
		writeJSON(w, d)
		return
	}
	valid := false
	for _, img := range s.pipeline.Images(r.Context(), p) {
		if img == body.Image {
			valid = true
		}
	}
	if !valid {
		writeErr(w, http.StatusBadRequest, "unknown image for this project")
		return
	}
	d, err := s.pipeline.Enqueue(p.ID, pipeline.EnqueueOpts{Trigger: "rollback", By: userOf(r), Message: "rollback to " + body.Image, Rollback: body.Image})
	if err != nil {
		writeErr(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	s.record(r, "project.rollback", p.Name, body.Image)
	writeJSON(w, d)
}

func (s *Server) publicURL(r *http.Request) string {
	if s.cfg.HooksDomain != "" {
		return "https://" + s.cfg.HooksDomain
	}
	if s.cfg.PublicURL != "" {
		return s.cfg.PublicURL
	}
	scheme := "http"
	if r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" {
		scheme = "https"
	}
	return scheme + "://" + r.Host
}

func (s *Server) projectWebhook(w http.ResponseWriter, r *http.Request) {
	p, err := s.store.Project(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "project not found")
		return
	}
	s.record(r, "project.webhook.reveal", p.Name, "")
	writeJSON(w, map[string]string{
		"url": s.publicURL(r) + "/hooks/github/" + p.ID, "secret": p.WebhookKey, "contentType": "application/json",
	})
}

// projectEnv reveals a project's env values (audited, like the webhook secret).
func (s *Server) projectEnv(w http.ResponseWriter, r *http.Request) {
	p, err := s.store.Project(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "project not found")
		return
	}
	s.record(r, "project.env.reveal", p.Name, "")
	env := p.Env
	if env == nil {
		env = map[string]string{}
	}
	writeJSON(w, env)
}

// patchProjectEnv merges changes into a project's env: Set adds or overwrites keys, Unset
// removes them. Untouched variables stay as they are.
func (s *Server) patchProjectEnv(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Set   map[string]string `json:"set"`
		Unset []string          `json:"unset"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	for k := range in.Set {
		if !templates.ValidEnvKey(k) {
			writeErr(w, http.StatusBadRequest, fmt.Sprintf("invalid env var name %q", k))
			return
		}
	}
	id := r.PathValue("id")
	err := s.store.UpdateProject(id, func(p *store.Project) {
		env := map[string]string{}
		for k, v := range p.Env {
			env[k] = v
		}
		for _, k := range in.Unset {
			delete(env, k)
		}
		for k, v := range in.Set {
			env[k] = v
		}
		p.Env = env
	})
	if err != nil {
		writeErr(w, http.StatusNotFound, "project not found")
		return
	}
	p, _ := s.store.Project(id)
	var keys []string
	for k := range in.Set {
		keys = append(keys, "+"+k)
	}
	for _, k := range in.Unset {
		keys = append(keys, "-"+k)
	}
	sort.Strings(keys)
	s.record(r, "project.env", p.Name, strings.Join(keys, " "))
	writeJSON(w, view(p))
}

func (s *Server) listDeployments(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, s.store.Deployments(r.URL.Query().Get("project"), 50))
}

func (s *Server) deploymentLog(w http.ResponseWriter, r *http.Request) {
	d, err := s.store.Deployment(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "deployment not found")
		return
	}
	var offset int64
	fmt.Sscan(r.URL.Query().Get("offset"), &offset)
	if st := r.URL.Query().Get("stage"); st != "" {
		var idx int
		if _, err := fmt.Sscan(st, &idx); err != nil || idx < 0 || idx >= len(d.Stages) {
			writeErr(w, http.StatusBadRequest, "bad stage")
			return
		}
		sg := d.Stages[idx]
		to := sg.To
		if sg.Status == "running" || to < sg.From {
			if fi, err := os.Stat(s.pipeline.LogPath(d.ID)); err == nil {
				to = fi.Size()
			}
		}
		text := ""
		if f, err := os.Open(s.pipeline.LogPath(d.ID)); err == nil {
			defer f.Close()
			if to > sg.From {
				n := to - sg.From
				if n > 512*1024 {
					n = 512 * 1024
				}
				buf := make([]byte, n)
				if k, err := f.ReadAt(buf, sg.From); err == nil || err == io.EOF {
					text = string(buf[:k])
				}
			}
		}
		writeJSON(w, map[string]any{"stage": sg, "text": text})
		return
	}
	f, err := os.Open(s.pipeline.LogPath(d.ID))
	chunk := ""
	if err == nil {
		defer f.Close()
		if _, err := f.Seek(offset, io.SeekStart); err == nil {
			b, _ := io.ReadAll(io.LimitReader(f, 256*1024))
			chunk = string(b)
			offset += int64(len(b))
		}
	}
	writeJSON(w, map[string]any{"deployment": d, "chunk": chunk, "offset": offset,
		"done": d.Status == "success" || d.Status == "failed"})
}

func (s *Server) cancelDeployment(w http.ResponseWriter, r *http.Request) {
	ok := s.pipeline.Cancel(r.PathValue("id"))
	s.record(r, "deployment.cancel", r.PathValue("id"), "")
	writeJSON(w, map[string]bool{"cancelled": ok})
}

// ---------- webhook ----------

func (s *Server) githubHook(w http.ResponseWriter, r *http.Request) {
	p, err := s.store.Project(r.PathValue("id"))
	if err != nil {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 5<<20))
	if err != nil {
		http.Error(w, "bad body", http.StatusBadRequest)
		return
	}
	if !secure.VerifyGitHubSignature(p.WebhookKey, body, r.Header.Get("X-Hub-Signature-256")) {
		s.audit.Write(audit.Entry{User: "github", IP: clientIP(r), Action: "webhook.bad_signature", Target: p.Name})
		http.Error(w, "bad signature", http.StatusUnauthorized)
		return
	}
	switch r.Header.Get("X-GitHub-Event") {
	case "ping":
		writeJSON(w, map[string]string{"msg": "Veronica online."})
		return
	case "push":
	default:
		writeJSON(w, map[string]string{"msg": "ignored event"})
		return
	}
	var ev struct {
		Ref        string `json:"ref"`
		After      string `json:"after"`
		Deleted    bool   `json:"deleted"`
		HeadCommit *struct {
			Message string `json:"message"`
		} `json:"head_commit"`
	}
	if err := json.Unmarshal(body, &ev); err != nil {
		http.Error(w, "bad json", http.StatusBadRequest)
		return
	}
	if ev.Deleted || ev.Ref != "refs/heads/"+p.Branch {
		writeJSON(w, map[string]string{"msg": "not the deploy branch"})
		return
	}
	if !p.AutoDeploy {
		writeJSON(w, map[string]string{"msg": "auto-deploy is off"})
		return
	}
	msg := ""
	if ev.HeadCommit != nil {
		msg = strings.SplitN(ev.HeadCommit.Message, "\n", 2)[0]
	}
	d, err := s.pipeline.Enqueue(p.ID, pipeline.EnqueueOpts{Trigger: "webhook", By: "github", Commit: ev.After, Message: msg})
	if err != nil {
		http.Error(w, err.Error(), http.StatusServiceUnavailable)
		return
	}
	s.audit.Write(audit.Entry{User: "github", IP: clientIP(r), Action: "project.deploy", Target: p.Name, Detail: d.ID})
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusAccepted)
	_ = json.NewEncoder(w).Encode(map[string]string{"deployment": d.ID})
}

// ---------- misc ----------

func (s *Server) listAudit(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.audit.Recent(200)) }

func (s *Server) reapplyRoutes(w http.ResponseWriter, r *http.Request) {
	if err := s.ApplyRoutes(r.Context()); err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	s.record(r, "routes.apply", "", "")
	writeJSON(w, map[string]bool{"ok": true})
}

func decode(r *http.Request, v any) error {
	dec := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	if err := dec.Decode(v); err != nil {
		return fmt.Errorf("invalid JSON: %v", err)
	}
	return nil
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

func tail(s string, n int) string {
	if len(s) > n {
		return "…" + s[len(s)-n:]
	}
	return s
}

func serverLabel(id string) string {
	if id == "" {
		return "local"
	}
	return "server " + id
}

// deployedCommits lists commits that were live and healthy (successful
// deploys, plus whatever ran before the first deploy), newest first.
func deployedCommits(deps []store.Deployment) []map[string]string {
	seen := map[string]bool{}
	var out []map[string]string
	add := func(c, msg string, at time.Time) {
		if len(c) < 7 || seen[c] {
			return
		}
		seen[c] = true
		out = append(out, map[string]string{"commit": c, "message": msg, "at": at.Format(time.RFC3339)})
	}
	for _, d := range deps {
		if d.Status == "success" {
			add(d.Commit, d.Message, d.CreatedAt)
		}
	}
	// The commit that was live before Veronica's first deploy is a safe target too.
	if n := len(deps); n > 0 && deps[n-1].PrevCommit != "" {
		add(deps[n-1].PrevCommit, "(before Veronica's first deploy)", deps[n-1].CreatedAt)
	}
	if out == nil {
		out = []map[string]string{}
	}
	return out
}
