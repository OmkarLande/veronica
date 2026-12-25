package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"

	"github.com/OmkarLande/veronica/internal/oauth"
	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/internal/team"
)

// MCP over Streamable HTTP (JSON responses, stateless). Tools call the same
// API handlers the dashboard uses, so validation and audit logging are shared.

var mcpProtocols = []string{"2025-11-25", "2025-06-18", "2025-03-26"}

const mcpInstructions = `Veronica is a self-hosted control panel for deploying apps, services and databases onto your own servers.
- Refer to projects, services, databases and servers by name. Tools that touch Docker take an optional server (default: local); see list_servers.
- Compose-mode projects deploy apps already on a server: git fetch/reset + docker compose up. Roll them back by commit.
- deploy_project and rollback_project are asynchronous: they return a deployment id; poll get_deployment until status is success, failed or cancelled.
- query_database is read-only unless you pass write: true (needs the "make changes" grant). Prefer SELECTs with LIMIT.
- Services installed by Veronica are reachable from apps at vero-svc-<name>:<port>.
- Changes are audited under the name of the person who connected you, with your client name. Deleting projects/services is only possible in the dashboard.`

type rpcReq struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcErr struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResp struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcErr         `json:"error,omitempty"`
}

type mcpCtxKey struct{}

func (s *Server) mcpAllowedOrigin(origin string) bool {
	if origin == "" {
		return true // server-to-server (Claude's cloud, Claude Code)
	}
	switch origin {
	case "https://claude.ai", "https://claude.com":
		return true
	}
	if s.cfg.DashboardDomain != "" && origin == "https://"+s.cfg.DashboardDomain {
		return true
	}
	if s.cfg.HooksDomain != "" && origin == "https://"+s.cfg.HooksDomain {
		return true
	}
	u, err := url.Parse(origin)
	return err == nil && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1")
}

func (s *Server) mcpUnauthorized(w http.ResponseWriter, r *http.Request, invalid bool) {
	v := fmt.Sprintf(`Bearer resource_metadata="%s/.well-known/oauth-protected-resource"`, s.apiBase(r))
	if invalid {
		v += `, error="invalid_token", error_description="token expired or revoked"`
	}
	w.Header().Set("WWW-Authenticate", v)
	writeErr(w, http.StatusUnauthorized, "authorization required")
}

func (s *Server) mcpHandler(w http.ResponseWriter, r *http.Request) {
	if !s.mcpAllowedOrigin(r.Header.Get("Origin")) {
		writeErr(w, http.StatusForbidden, "origin not allowed")
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeErr(w, http.StatusMethodNotAllowed, "this MCP server answers POST only (no SSE stream)")
		return
	}
	auth := r.Header.Get("Authorization")
	tok, ok := strings.CutPrefix(auth, "Bearer ")
	if !ok || tok == "" {
		s.mcpUnauthorized(w, r, false)
		return
	}
	grant, ok := s.oauth.Validate(strings.TrimSpace(tok))
	if !ok {
		s.mcpUnauthorized(w, r, true)
		return
	}
	user, ok := s.team.Get(grant.User)
	if !ok || user.Disabled {
		s.mcpUnauthorized(w, r, true)
		return
	}
	// The owner is let through so connections from before two-factor login keep working.
	if user.Role != team.Owner && user.MustSetUpTwoFactor() {
		writeErr(w, http.StatusForbidden, "set up two-factor login in Veronica first")
		return
	}
	s.team.Seen(user)
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4<<20))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "body too large")
		return
	}
	body = bytes.TrimSpace(body)
	ctx := context.WithValue(r.Context(), mcpCtxKey{}, grant)
	ctx = context.WithValue(ctx, ctxKey{}, team.Actor{User: user, Via: grant.ClientName, Write: grant.CanWrite()})
	r = r.WithContext(ctx)

	var out []rpcResp
	batch := len(body) > 0 && body[0] == '['
	var msgs []rpcReq
	if batch {
		if err := json.Unmarshal(body, &msgs); err != nil {
			s.rpcWrite(w, false, []rpcResp{{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcErr{-32700, "parse error"}}})
			return
		}
	} else {
		var m rpcReq
		if err := json.Unmarshal(body, &m); err != nil {
			s.rpcWrite(w, false, []rpcResp{{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcErr{-32700, "parse error"}}})
			return
		}
		msgs = []rpcReq{m}
	}
	for _, m := range msgs {
		if len(m.ID) == 0 { // notification or response: no reply
			continue
		}
		res, e := s.rpcDispatch(r, grant, m)
		resp := rpcResp{JSONRPC: "2.0", ID: m.ID}
		if e != nil {
			resp.Error = e
		} else {
			resp.Result = res
		}
		out = append(out, resp)
	}
	if len(out) == 0 {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	s.rpcWrite(w, batch, out)
}

func (s *Server) rpcWrite(w http.ResponseWriter, batch bool, out []rpcResp) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	if batch {
		_ = json.NewEncoder(w).Encode(out)
		return
	}
	_ = json.NewEncoder(w).Encode(out[0])
}

func (s *Server) rpcDispatch(r *http.Request, g oauth.Grant, m rpcReq) (any, *rpcErr) {
	switch m.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(m.Params, &p)
		ver := mcpProtocols[1]
		for _, v := range mcpProtocols {
			if v == p.ProtocolVersion {
				ver = v
			}
		}
		return map[string]any{
			"protocolVersion": ver,
			"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
			"serverInfo": map[string]any{
				"name": "veronica", "title": "Veronica", "version": s.Version,
				"websiteUrl": s.publicURL(r),
				// Clients (Claude included) show these as the connector's icon instead of guessing from the domain.
				"icons": []map[string]any{
					{"src": s.publicURL(r) + "/icon-512.png", "mimeType": "image/png", "sizes": []string{"512x512"}},
					{"src": s.publicURL(r) + "/icon-192.png", "mimeType": "image/png", "sizes": []string{"192x192"}},
					{"src": s.publicURL(r) + "/logo.svg", "mimeType": "image/svg+xml", "sizes": []string{"any"}},
				},
			},
			"instructions": mcpInstructions,
		}, nil
	case "ping":
		return map[string]any{}, nil
	case "tools/list":
		tools := []map[string]any{}
		for _, t := range s.mcpTools() {
			if t.Write && !g.CanWrite() || !mayUse(r, t.Name) {
				continue // people only see the tools they can use
			}
			tools = append(tools, map[string]any{
				"name": t.Name, "title": t.Title, "description": t.Description, "inputSchema": t.Schema,
				"annotations": map[string]any{"title": t.Title, "readOnlyHint": !t.Write, "destructiveHint": t.Destructive, "openWorldHint": false},
			})
		}
		return map[string]any{"tools": tools}, nil
	case "tools/call":
		var p struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(m.Params, &p); err != nil {
			return nil, &rpcErr{-32602, "invalid params"}
		}
		for _, t := range s.mcpTools() {
			if t.Name != p.Name {
				continue
			}
			if t.Write && !g.CanWrite() {
				return toolError(readOnlyMsg), nil
			}
			if !mayUse(r, t.Name) {
				return toolError(needsMsg(toolPerm(t.Name), "")), nil
			}
			if p.Arguments == nil {
				p.Arguments = map[string]any{}
			}
			a := args(p.Arguments)
			res, err := t.Run(r.WithContext(context.WithValue(r.Context(), acctCtxKey{}, a.str("account"))), g, a)
			if err != nil {
				return toolError(err.Error()), nil
			}
			return toolOK(res), nil
		}
		return nil, &rpcErr{-32602, "unknown tool: " + p.Name}
	}
	return nil, &rpcErr{-32601, "method not found: " + m.Method}
}

func toolOK(v any) map[string]any {
	var text string
	switch x := v.(type) {
	case string:
		text = x
	default:
		b, _ := json.MarshalIndent(v, "", "  ")
		text = string(b)
	}
	return map[string]any{"content": []any{map[string]any{"type": "text", "text": text}}, "isError": false}
}

func toolError(msg string) map[string]any {
	return map[string]any{"content": []any{map[string]any{"type": "text", "text": msg}}, "isError": true}
}

// ---------------------------------------------------------------- args

type args map[string]any

func (a args) str(k string) string {
	if v, ok := a[k].(string); ok {
		return strings.TrimSpace(v)
	}
	return ""
}

func (a args) req(k string) (string, error) {
	v := a.str(k)
	if v == "" {
		return "", fmt.Errorf("%s is required", k)
	}
	return v, nil
}

func (a args) num(k string, def int) int {
	if v, ok := a[k].(float64); ok {
		return int(v)
	}
	return def
}

func (a args) has(k string) bool { _, ok := a[k]; return ok }

func (a args) boolean(k string) bool { v, _ := a[k].(bool); return v }

// ---------------------------------------------------------------- calling the API

// call invokes the internal API as the MCP client (audited as the person, with the client name).
func (s *Server) call(r *http.Request, method, path string, body any) (any, error) {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		rd = bytes.NewReader(b)
	}
	if ref, _ := r.Context().Value(acctCtxKey{}).(string); ref != "" && accountScoped(path) {
		sep := "?"
		if strings.Contains(path, "?") {
			sep = "&"
		}
		path += sep + "account=" + url.QueryEscape(ref)
	}
	req := httptest.NewRequest(method, path, rd).WithContext(r.Context())
	req.RemoteAddr = r.RemoteAddr
	req.Header.Set("X-Veronica", "1")
	req.Header.Set("X-Forwarded-For", r.Header.Get("X-Forwarded-For"))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	s.api.ServeHTTP(rec, req)
	var out any
	if rec.Body.Len() > 0 {
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			out = rec.Body.String()
		}
	}
	if rec.Code >= 400 {
		if m, ok := out.(map[string]any); ok {
			if e, ok := m["error"].(string); ok {
				return nil, errors.New(e)
			}
		}
		return nil, fmt.Errorf("HTTP %d", rec.Code)
	}
	return out, nil
}

func (s *Server) projectByName(r *http.Request, name string) (store.Project, error) {
	for _, p := range s.projectsFor(r) {
		if p.Name == name || p.ID == name {
			return p, nil
		}
	}
	return store.Project{}, fmt.Errorf("no project named %q (use list_projects)", name)
}

func (s *Server) serviceByName(r *http.Request, name string) (store.Service, error) {
	for _, sv := range s.servicesFor(r) {
		if sv.Name == name || sv.ID == name || sv.Container == name {
			return sv, nil
		}
	}
	return store.Service{}, fmt.Errorf("no service named %q (use list_services)", name)
}

func (s *Server) dbByName(r *http.Request, name string) (store.DBConn, error) {
	for _, c := range s.dbsFor(r) {
		if c.Name == name || c.ID == name {
			return c, nil
		}
	}
	return store.DBConn{}, fmt.Errorf("no database connection named %q (use list_databases)", name)
}

// tailFile returns the last n lines of a file.
func tailFile(path string, n int) string {
	b, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	lines := strings.Split(strings.TrimRight(string(b), "\n"), "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "\n")
}

func tailString(s string, n int) string {
	lines := strings.Split(strings.TrimRight(s, "\n"), "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "\n")
}

// accountScoped reports whether an internal API path takes ?account=.
func accountScoped(path string) bool {
	for _, p := range []string{"/api/vercel/", "/api/render/", "/api/storage"} {
		if strings.HasPrefix(path, p) {
			return true
		}
	}
	return false
}
