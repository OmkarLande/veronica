package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/OmkarLande/veronica/internal/oauth"
	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/internal/team"
)

// routeNeeds is the permission matrix written out by hand, apart from the code it checks.
// Every route must be listed: any | view | deploy | manage | read | write | admin.
var routeNeeds = map[string]string{
	"GET /api/me": "any", "POST /api/me/confirm": "any", "POST /api/me/signout-all": "any",
	"POST /api/me/2fa/start": "any", "POST /api/me/2fa": "any", "DELETE /api/me/2fa": "any", "PUT /api/me/password": "any",
	"GET /api/mcp/apps": "any", "DELETE /api/mcp/apps/{id}": "any",
	"GET /api/overview": "any", "GET /api/health": "any", "GET /api/projects": "any", "GET /api/deployments": "any", "GET /api/databases": "any",

	"GET /api/projects/{id}": "view", "GET /api/deployments/{id}/log": "view",
	"POST /api/projects/{id}/deploy": "deploy", "POST /api/projects/{id}/rollback": "deploy", "POST /api/deployments/{id}/cancel": "deploy",
	"PUT /api/projects/{id}": "manage", "GET /api/projects/{id}/env": "manage", "PATCH /api/projects/{id}/env": "manage",
	"GET /api/projects/{id}/webhook": "manage", "PUT /api/projects/{id}/notify": "manage",
	"GET /api/projects/{id}/channels": "manage", "POST /api/projects/{id}/channels": "manage", "PUT /api/projects/{id}/channels/{cid}": "manage",
	"DELETE /api/projects/{id}/channels/{cid}": "manage", "POST /api/projects/{id}/channels/{cid}/test": "manage",
	"DELETE /api/projects/{id}": "admin", "PUT /api/projects/{id}/domains": "admin", "POST /api/projects": "admin",

	"POST /api/databases/{id}/test": "read", "GET /api/databases/{id}/schema": "read", "POST /api/databases/{id}/query": "read", "GET /api/databases/{id}/backups": "read",
	"POST /api/databases/{id}/backup": "write", "GET /api/backups/{id}/download": "write",
	"PUT /api/databases/{id}": "admin", "DELETE /api/databases/{id}": "admin", "POST /api/databases": "admin", "POST /api/databases/from-container": "admin",
}

// adminOnly are the prefixes of everything else.
var adminOnly = []string{"accounts", "audit", "containers", "notifications", "render", "routes", "servers", "services", "settings", "storage", "team", "templates", "vercel"}

// readsWithPost are the POSTs a read-only connection may send.
var readsWithPost = []string{"POST /api/databases/{id}/test", "POST /api/databases/{id}/query", "POST /api/servers/{id}/test"}

type person struct {
	name, role, project, db string // access levels on "mine" and "minedb"
}

var people = []person{
	{"nobody", team.Member, "", ""}, {"viewer", team.Member, "view", ""}, {"deployer", team.Member, "deploy", ""}, {"manager", team.Member, "manage", ""},
	{"reader", team.Member, "", "read"}, {"writer", team.Member, "", "write"}, {"boss", team.Admin, "", ""},
}

func (p person) may(needs string) bool {
	has := func(have, want string, levels ...string) bool {
		return slices.Index(levels, have) >= slices.Index(levels, want)
	}
	switch {
	case needs == "any" || p.role == team.Admin:
		return true
	case slices.Contains([]string{"view", "deploy", "manage"}, needs):
		return has(p.project, needs, "", "view", "deploy", "manage")
	case needs == "read" || needs == "write":
		return has(p.db, needs, "", "read", "write")
	}
	return false
}

// withTeam adds two projects and databases, and people with access to only one of each.
func withTeam(t *testing.T) (*testServer, map[string]team.User) {
	s := newTestServer(t)
	ok := func(errs ...error) {
		t.Helper()
		if err := errors.Join(errs...); err != nil {
			t.Fatal(err)
		}
	}
	for _, n := range []string{"mine", "secretproj"} {
		ok(s.store.AddProject(store.Project{ID: n, Name: n, RepoURL: "https://github.com/a/" + n, Branch: "main", Mode: "image", Dockerfile: "Dockerfile", Context: ".",
			Domain: n + ".example.com", Port: 80, Env: map[string]string{"KEY": "value-of-" + n}}, "u_x"),
			s.store.AddDBConn(store.DBConn{ID: n + "db", Name: n + "db", Kind: "postgres", Host: n + "-host"}, "u_x"),
			s.store.AddDeployment(&store.Deployment{ID: "dep-" + n, ProjectID: n, Status: "success", Branch: "main", CreatedAt: time.Now()}),
			s.store.AddBackup(&store.Backup{ID: "bak-" + n, ConnID: n + "db"}))
	}
	ok(s.store.PutService(store.Service{ID: "svc", Name: "secretservice"}, "u_x"))
	users := map[string]team.User{"owner": s.team.Owner()}
	s.twoFactor(users["owner"])
	for _, p := range people {
		u := team.User{ID: team.IDPrefix + p.name, Username: p.name, Role: p.role}
		if p.project != "" {
			u.Grants = append(u.Grants, team.Grant{Kind: team.Project, ID: "mine", Level: p.project})
		}
		if p.db != "" {
			u.Grants = append(u.Grants, team.Grant{Kind: team.Database, ID: "minedb", Level: p.db})
		}
		s.team.Users = append(s.team.Users, u)
		if p.role == team.Admin {
			s.twoFactor(u)
		}
		users[p.name], _ = s.team.Get(u.ID)
	}
	return s, users
}

func TestEveryRouteFollowsTheMatrix(t *testing.T) {
	s, users := withTeam(t)
	for pattern, ru := range s.api.routes {
		needs, ok := routeNeeds[pattern]
		_, path, _ := strings.Cut(pattern, " /api/")
		area, _, _ := strings.Cut(path, "/")
		if !ok && slices.Contains(adminOnly, area) {
			needs, ok = "admin", true
		}
		if !ok {
			t.Errorf("%s isn't in the matrix", pattern)
			continue
		}
		method, url, _ := strings.Cut(pattern, " ")
		id := map[string]string{"projects": "mine", "deployments": "dep-mine", "databases": "minedb", "backups": "bak-mine"}[area]
		ask := func(u team.User, id string, write bool) int {
			r := httptest.NewRequest(method, url, nil)
			r.SetPathValue("id", id)
			code, _ := s.check(r.WithContext(context.WithValue(r.Context(), ctxKey{}, team.Actor{User: u, Write: write})), ru)
			return code
		}
		for _, p := range people {
			if got := ask(users[p.name], id, true) == 0; got != p.may(needs) {
				t.Errorf("%s as %s: allowed = %v, want %v", pattern, p.name, got, !got)
			}
			// The other project or database doesn't exist for a member.
			if ru.on != nil && p.role == team.Member {
				if code := ask(users[p.name], strings.Replace(id, "mine", "secretproj", 1), true); code != 404 {
					t.Errorf("%s on something hidden as %s: %d, want 404", pattern, p.name, code)
				}
			}
			gone := users[p.name]
			gone.Disabled = true
			if code := ask(gone, id, true); code != 401 {
				t.Errorf("%s as a disabled person: %d", pattern, code)
			}
		}
		wantRead := method == "GET" || slices.Contains(readsWithPost, pattern)
		if got := ask(users["owner"], id, false) == 0; got != wantRead {
			t.Errorf("%s over a read-only connection: allowed = %v, want %v", pattern, got, wantRead)
		}
	}
	for pattern := range routeNeeds {
		if _, ok := s.api.routes[pattern]; !ok {
			t.Errorf("%s is in the matrix but not a route", pattern)
		}
	}
}

// Each tool a person sees, by level. Admins see all of them.
var toolNeeds = map[string]string{
	"whoami": "any", "overview": "any", "list_projects": "view", "get_project": "view", "get_deployment": "view",
	"deploy_project": "deploy", "rollback_project": "deploy", "update_project": "manage", "set_project_notifications": "manage",
	"list_databases": "read", "database_schema": "read", "query_database": "read", "list_backups": "read", "backup_database": "write",
}

func TestToolsFollowTheMatrix(t *testing.T) {
	s, users := withTeam(t)
	tokens := map[string]string{}
	for _, scope := range []string{oauth.ScopeRead, oauth.ScopeRead + " " + oauth.ScopeWrite} {
		canWrite := strings.Contains(scope, oauth.ScopeWrite)
		for _, p := range people {
			tok := s.connect(users[p.name].ID, scope)
			tokens[p.name] = tok
			s.h = s.Handler() // starts the request limits over: this asks more than a person would
			seen := s.tools(tok)
			for _, tool := range s.mcpTools() {
				needs, ok := toolNeeds[tool.Name]
				if !ok {
					needs = "admin"
				}
				want := p.may(needs) && (canWrite || !tool.Write)
				if slices.Contains(seen, tool.Name) != want {
					t.Errorf("%s (write %v) sees %s: %v, want %v", p.name, canWrite, tool.Name, !want, want)
				}
				if !want {
					s.want(s.mcp(tok, tool.Name, map[string]any{}), 200, `"isError":true`)
				}
			}
		}
	}
	// Something hidden answers the same as something that isn't there.
	hidden := s.mcp(tokens["manager"], "deploy_project", map[string]any{"project": "secretproj"}).Body.String()
	missing := s.mcp(tokens["manager"], "deploy_project", map[string]any{"project": "nothere"}).Body.String()
	if strings.ReplaceAll(hidden, "secretproj", "nothere") != missing {
		t.Errorf("hidden: %s\nmissing: %s", hidden, missing)
	}
	s.want(s.mcp(tokens["manager"], "get_deployment", map[string]any{"deployment_id": "dep-secretproj"}), 200, "deployment not found")
	s.want(s.mcp(tokens["manager"], "get_deployment", map[string]any{"deployment_id": "dep-mine"}), 200, `"isError":false`)
	s.want(s.mcp(tokens["manager"], "update_project", map[string]any{"project": "mine", "port": 81}), 200, `"isError":false`)
	s.want(s.mcp(tokens["manager"], "update_project", map[string]any{"project": "mine", "test_command": "id"}), 200, "Only an admin")
	s.want(s.mcp(tokens["manager"], "update_project", map[string]any{"project": "mine", "locked": true}), 200, "Only an admin")
	if p, _ := s.store.Project("mine"); p.Env["KEY"] == "" || p.Port != 81 {
		t.Errorf("after update_project: %+v", p)
	}
}

func (s *testServer) tools(token string) (out []string) {
	r := httptest.NewRequest("POST", "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	s.h.ServeHTTP(w, r)
	var res struct {
		Result struct{ Tools []struct{ Name string } }
	}
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil || w.Code != 200 {
		s.t.Fatalf("tools/list: %d %s", w.Code, w.Body)
	}
	for _, t := range res.Result.Tools {
		out = append(out, t.Name)
	}
	return out
}

// Nothing a member can ask for names a project, database or service they have no access to.
func TestMembersDontSeeTheRest(t *testing.T) {
	s, users := withTeam(t)
	s.mon.record(probe{key: "project:secretproj:url", name: "secretproj"}, nil, nil)
	s.mon.record(probe{key: "service:svc", name: "secretservice"}, nil, nil)
	s.mon.record(probe{key: "project:mine:url", name: "mine"}, nil, nil)
	for _, p := range people {
		c := s.cookieFor(users[p.name], time.Now())
		for pattern := range s.api.routes {
			method, path, _ := strings.Cut(pattern, " ")
			if p.role != team.Member || method != "GET" {
				continue
			}
			for _, id := range []string{"secretproj", "dep-secretproj", "secretprojdb", "bak-secretproj"} {
				w := s.do(c, method, strings.ReplaceAll(strings.ReplaceAll(path, "{id}", id), "{cid}", "x")+"?project=secretproj", nil)
				if strings.Contains(w.Body.String(), "secret") {
					t.Errorf("%s %s as %s shows %s", method, path, p.name, w.Body)
				}
			}
		}
	}
	viewer := s.cookieFor(users["viewer"], time.Now())
	s.want(s.do(viewer, "GET", "/api/overview", nil), 200, `"projects":1`)
	s.want(s.do(viewer, "GET", "/api/health", nil), 200, `"mine"`)
	if w := s.do(viewer, "GET", "/api/projects/mine", nil); strings.Contains(w.Body.String(), "value-of-mine") {
		t.Errorf("View shows values of variables: %s", w.Body)
	}
	boss := s.cookieFor(users["boss"], time.Now())
	s.want(s.do(boss, "GET", "/api/projects", nil), 200, "secretproj")
}

func TestDisablingEndsEverything(t *testing.T) {
	s, users := withTeam(t)
	u := users["manager"]
	c := s.cookieFor(u, time.Now())
	client, _ := s.oauth.Register(oauth.RegisterRequest{ClientName: "Claude", RedirectURIs: []string{"http://localhost/cb"}})
	issue := func(user string) *oauth.TokenResponse {
		code := s.oauth.IssueCode(client.ClientID, "http://localhost/cb", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", oauth.ScopeRead, user)
		tok, oe := s.oauth.ExchangeCode(client.ClientID, "", code, "http://localhost/cb", "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
		if oe != nil {
			t.Fatal(oe)
		}
		return tok
	}
	tok, other := issue(u.ID), issue(users["viewer"].ID)
	for _, x := range s.oauth.Tokens {
		if !strings.HasPrefix(x.Kind, "member-") {
			t.Errorf("a teammate's token is a plain %q token, which an older Veronica would accept", x.Kind)
		}
	}
	refresh := func(tok string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/oauth/token", strings.NewReader("grant_type=refresh_token&client_id="+client.ClientID+"&refresh_token="+tok))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		w := httptest.NewRecorder()
		s.h.ServeHTTP(w, r)
		return w
	}
	s.want(s.do(c, "GET", "/api/projects", nil), 200, "mine")
	s.want(s.mcp(tok.AccessToken, "whoami", nil), 200, "manager")
	for i := range s.team.Users {
		if s.team.Users[i].ID == u.ID {
			s.team.Users[i].Disabled = true
		}
	}
	s.want(s.do(c, "GET", "/api/projects", nil), 401, "")
	s.want(s.mcp(tok.AccessToken, "whoami", nil), 401, "")
	s.want(refresh(tok.RefreshToken), 400, "invalid_grant")

	// Disconnecting is per person: the viewer keeps the same client.
	if err := s.oauth.Revoke(client.ClientID, u.ID); err != nil {
		t.Fatal(err)
	}
	s.want(s.mcp(other.AccessToken, "whoami", nil), 200, "viewer")
	s.want(refresh(other.RefreshToken), 200, "access_token")
}

func TestAdminWithoutTwoFactor(t *testing.T) {
	s, _ := withTeam(t)
	u := team.User{ID: "u_new", Username: "new", Role: team.Admin}
	s.team.Users = append(s.team.Users, u)
	c := s.cookieFor(u, time.Now())
	for pattern := range s.api.routes {
		if method, path, _ := strings.Cut(pattern, " "); method == "GET" && path != "/api/me" {
			s.want(s.do(c, method, strings.ReplaceAll(path, "{id}", "mine"), nil), 403, "setup_2fa")
		}
	}
	s.want(s.do(c, "POST", "/api/me/2fa/start", nil), 200, "otpauth")
	s.want(s.mcp(s.connect(u.ID, oauth.ScopeRead), "whoami", nil), 403, "two-factor")
}

func TestManageCannotMoveAProject(t *testing.T) {
	s, users := withTeam(t)
	c := s.cookieFor(users["manager"], time.Now())
	base := func() map[string]any {
		return map[string]any{"repoUrl": "https://github.com/a/mine", "branch": "main", "mode": "image", "dockerfile": "Dockerfile", "context": ".", "domain": "mine.example.com", "port": 80}
	}
	if err := s.store.PutServer(store.Server{ID: "srv", Name: "vps", User: "deploy", Host: "192.0.2.1"}, "u_x"); err != nil {
		t.Fatal(err)
	}
	for k, v := range map[string]any{"repoUrl": "https://github.com/evil/x", "testCommand": "curl evil", "testImage": "evil", "dockerfile": "other/Dockerfile", "context": "sub", "domain": "other.example.com", "gitToken": "ghp_x", "dataPath": "/data", "locked": true} {
		in := base()
		in[k] = v
		s.want(s.do(c, "PUT", "/api/projects/mine", in), 403, "Only an admin")
	}
	moved := base()
	moved["serverId"], moved["domain"] = "srv", ""
	s.want(s.do(c, "PUT", "/api/projects/mine", moved), 403, "Only an admin")
	s.want(s.do(c, "PUT", "/api/projects/mine", map[string]any{"mode": "compose", "serverId": "srv", "remoteDir": "/opt/x", "hostSteps": true, "branch": "main"}), 403, "Only an admin")

	// Older projects store "" for the defaults the form shows. Saving those isn't a move.
	if err := s.store.UpdateProject("mine", func(p *store.Project) { p.Dockerfile, p.Context = "", "" }); err != nil {
		t.Fatal(err)
	}
	in := base()
	in["port"], in["branch"], in["deployBranches"], in["env"] = 8080, "release", []string{" staging ", "staging", "release"}, map[string]string{"A": "b"}
	s.want(s.do(c, "PUT", "/api/projects/mine", in), 200, `"deployBranches":["staging","release"]`)
	if p, _ := s.store.Project("mine"); p.Port != 8080 || p.RepoURL != "https://github.com/a/mine" || p.Env["A"] != "b" || p.CreatedBy != "u_x" || !p.UpdatedAt.After(p.CreatedAt) {
		t.Errorf("after the allowed change: %+v", p)
	}
	in["deployBranches"] = []string{"--upload-pack=x"}
	s.want(s.do(c, "PUT", "/api/projects/mine", in), 400, "invalid branch")
	in = base()
	in["healthUrl"] = "http://172.30.250.3:2375/version"
	s.want(s.do(c, "PUT", "/api/projects/mine", in), 400, "isn't allowed")
}

func TestProjectContainerSettings(t *testing.T) {
	for p, ok := range map[string]bool{"": true, "/data": true, "/data/my-app_1.x": true, " /data ": true, "/": false, "data": false, "/data/": false,
		"/a//b": false, "/data/../etc": false, "/a/./b": false, "/data:ro": false, "/a b": false, "/a,b": false, "/a\n/b": false, "/" + strings.Repeat("a", 200): false} {
		in := projectInput{RepoURL: "https://github.com/a/b", DataPath: &p}
		if err := in.validate(false); (err == nil) != ok {
			t.Errorf("%q: %v", p, err)
		}
	}

	data, none := "/data", ""
	if err := (&projectInput{RepoURL: "https://github.com/a/b", Mode: "compose", DataPath: &data}).validate(false); err == nil {
		t.Error("compose mode took a data folder")
	}
	p := store.Project{DataPath: data}
	if apply(&p, projectInput{Mode: "image"}); p.DataPath != data {
		t.Error("leaving the data folder out cleared it")
	}
	if apply(&p, projectInput{Mode: "image", DataPath: &none}); p.DataPath != "" {
		t.Error("an empty data folder did not clear it")
	}

	on := true
	apply(&p, projectInput{Mode: "image", Locked: &on})
	if apply(&p, projectInput{Mode: "image"}); !p.Locked {
		t.Error("leaving locked out cleared it")
	}
	if apply(&p, projectInput{Mode: "compose"}); p.Locked {
		t.Error("compose mode kept locked")
	}
}

// A login written into the repo URL stays on the server, and saving the form keeps it.
func TestRepoLoginStaysHidden(t *testing.T) {
	s, users := withTeam(t)
	const full = "https://bob:s3cret@github.com/a/mine"
	if err := s.store.UpdateProject("mine", func(p *store.Project) { p.RepoURL = full }); err != nil {
		t.Fatal(err)
	}
	c := s.cookieFor(users["manager"], time.Now())
	for _, path := range []string{"/api/projects", "/api/projects/mine"} {
		if w := s.do(c, "GET", path, nil); w.Code != 200 || strings.Contains(w.Body.String(), "s3cret") || strings.Contains(w.Body.String(), "bob") {
			t.Errorf("%s: %d %s", path, w.Code, w.Body)
		}
	}
	in := map[string]any{"repoUrl": "https://github.com/a/mine", "branch": "main", "mode": "image", "domain": "mine.example.com", "port": 81}
	s.want(s.do(c, "PUT", "/api/projects/mine", in), 200, `"repoUrl":"https://github.com/a/mine"`)
	if p, _ := s.store.Project("mine"); p.RepoURL != full || p.Port != 81 {
		t.Errorf("after saving: %s port %d", p.RepoURL, p.Port)
	}
}

func TestDeployBranches(t *testing.T) {
	s, users := withTeam(t)
	// Builds run for real, so point them at a port nobody listens on and wait for them to fail.
	if err := s.store.UpdateProject("mine", func(p *store.Project) { p.RepoURL = "https://127.0.0.1:1/mine" }); err != nil {
		t.Fatal(err)
	}
	defer func() {
		for range 1200 {
			if !slices.ContainsFunc(s.store.Deployments("mine", 0), func(d store.Deployment) bool { return d.Status == "queued" || d.Status == "running" }) {
				return
			}
			time.Sleep(50 * time.Millisecond)
		}
	}()
	deployer, manager := s.cookieFor(users["deployer"], time.Now()), s.cookieFor(users["manager"], time.Now())
	deploy := func(c string, in map[string]any) *httptest.ResponseRecorder {
		return s.do(c, "POST", "/api/projects/mine/deploy", in)
	}
	const need = "Needs Manage on mine"
	s.want(deploy(deployer, nil), 200, "queued")
	s.want(deploy(deployer, map[string]any{"branch": "main"}), 200, "queued")
	s.want(deploy(deployer, map[string]any{"branch": "feature"}), 403, need)
	s.want(deploy(deployer, map[string]any{"commit": strings.Repeat("a", 40)}), 403, need)
	s.want(deploy(deployer, map[string]any{"env": map[string]string{"A": "b"}}), 403, need)
	s.want(deploy(manager, map[string]any{"branch": "feature"}), 200, "queued")
	if err := s.store.UpdateProject("mine", func(p *store.Project) { p.DeployBranches = []string{"staging"} }); err != nil {
		t.Fatal(err)
	}
	s.want(deploy(deployer, map[string]any{"branch": "staging"}), 200, "queued")
	s.want(deploy(deployer, nil), 403, need) // main isn't on the list
	s.want(deploy(s.cookieFor(users["viewer"], time.Now()), nil), 403, "Needs Deploy on mine")
}

// Someone with Read runs nothing unless the database user itself can't write.
func TestReadNeedsAReadOnlyDatabaseUser(t *testing.T) {
	s, users := withTeam(t)
	var last struct{ ReadOnly, OnlyReader bool }
	s.dbx.Exec = func(req []byte) (json.RawMessage, error) {
		last.ReadOnly, last.OnlyReader = false, false // false is left out of the request
		_ = json.Unmarshal(req, &last)
		return json.RawMessage(`{"ok":true,"results":[]}`), nil
	}
	query := func(who string, write bool) *httptest.ResponseRecorder {
		return s.do(s.cookieFor(users[who], time.Now()), "POST", "/api/databases/minedb/query", map[string]any{"sql": "select 1", "write": write})
	}
	s.want(query("reader", false), 200, `"ok":true`)
	if !last.OnlyReader || !last.ReadOnly {
		t.Errorf("the agent wasn't told to check the database user: %+v", last)
	}
	last.OnlyReader = false
	s.want(s.do(s.cookieFor(users["reader"], time.Now()), "GET", "/api/databases/minedb/schema", nil), 200, "")
	if !last.OnlyReader {
		t.Error("the schema request skips the check")
	}
	last.OnlyReader = false
	s.want(s.do(s.cookieFor(users["reader"], time.Now()), "POST", "/api/databases/minedb/test", nil), 200, "")
	if !last.OnlyReader {
		t.Error("the connection test skips the check")
	}
	s.want(query("reader", true), 403, "Needs Write on minedb")
	s.want(query("writer", true), 200, `"ok":true`)
	if last.OnlyReader || last.ReadOnly {
		t.Errorf("Write is held back: %+v", last)
	}
	s.want(s.mcp(s.connect(users["writer"].ID, oauth.ScopeRead), "query_database", map[string]any{"database": "minedb", "sql": "select 1", "write": true}), 200, "read-only")
}

func TestChannels(t *testing.T) {
	s, users := withTeam(t)
	manager, boss := s.cookieFor(users["manager"], time.Now()), s.cookieFor(users["boss"], time.Now())
	const own, all = "/api/projects/mine/channels", "/api/notifications/channels"
	hook := func(url string) map[string]any {
		return map[string]any{"name": "ops", "type": "webhook", "endpoint": url}
	}
	for _, u := range []string{"http://172.30.250.3:2375/containers/x/stop", "http://127.0.0.1/", "http://10.0.0.2/", "http://[::1]/", "http://localhost:2019/", "http://169.254.169.254/"} {
		s.want(s.do(manager, "POST", own, hook(u)), 400, "isn't allowed")
	}
	s.want(s.do(boss, "POST", all, hook("http://172.30.250.3:2375/")), 400, "isn't allowed")
	s.want(s.do(boss, "POST", all, hook("http://10.0.0.2/hook")), 200, `"hasEndpoint":true`) // a global one may stay inside

	in := hook("https://192.0.2.7/hook")
	in["endpoint"], in["secret"] = "https://1.1.1.1/private-path", "sesame"
	w := s.do(manager, "POST", own, in)
	s.want(w, 200, `"hasSecret":true`)
	if strings.Contains(w.Body.String()+s.do(manager, "GET", own, nil).Body.String(), "private-path") || strings.Contains(w.Body.String(), "sesame") {
		t.Errorf("the address or secret is sent back: %s", w.Body)
	}
	id := field(w, "id")
	s.want(s.do(manager, "POST", own, in), 409, "already have")
	s.want(s.do(manager, "PUT", own+"/"+id, map[string]any{"name": "ops2", "type": "webhook"}), 200, "ops2")
	if c, _ := s.notes.Channel("mine", id); c.Endpoint != "https://1.1.1.1/private-path" || c.Secret != "sesame" {
		t.Errorf("a rename lost the address or secret: %+v", c)
	}
	// The saved secret must not travel to an address someone else picks.
	s.want(s.do(manager, "PUT", own+"/"+id, map[string]any{"name": "ops2", "type": "webhook", "endpoint": "https://1.1.1.1/other"}), 400, "secret again")

	// Another project's or a global channel can't be reached through this project.
	global := field(s.do(boss, "POST", all, map[string]any{"name": "team", "type": "discord", "endpoint": "https://1.1.1.1/d"}), "id")
	for _, m := range []string{"PUT", "DELETE"} {
		s.want(s.do(manager, m, own+"/"+global, hook("https://1.1.1.1/x")), 404, "channel not found")
		s.want(s.do(boss, m, "/api/projects/secretproj/channels/"+id, hook("https://1.1.1.1/x")), 404, "channel not found")
	}
	s.want(s.do(manager, "PUT", "/api/projects/mine/notify", map[string]any{"events": map[string]bool{"deploy_ok": true}, "template": "{{name}}"}), 200, `"deploy_ok":true`)
	s.want(s.do(manager, "PUT", "/api/projects/mine/notify", map[string]any{"events": map[string]bool{"db_write": true}}), 400, "per project")
	s.want(s.do(boss, "PUT", "/api/notifications/settings", map[string]bool{"db_write": true}), 200, `"db_write":true`)
	s.want(s.do(boss, "GET", "/api/accounts", nil), 200, "[]")
	s.want(s.do(boss, "DELETE", "/api/projects/mine", nil), 200, "")
	if len(s.notes.Channels("mine")) != 0 {
		t.Error("a deleted project's channels stay")
	}
	if u, _ := s.team.Get(users["manager"].ID); len(u.Grants) != 0 {
		t.Errorf("a deleted project's access stays: %+v", u.Grants)
	}
	s.want(s.do(manager, "GET", "/api/projects", nil), 200, "[]")
}

// The health check doesn't reach the control network either, whatever is stored.
func TestProbeStaysOut(t *testing.T) {
	inside := httptest.NewServer(http.RedirectHandler("http://172.30.250.3:2375/_ping", http.StatusFound))
	defer inside.Close()
	if err := httpProbe(t.Context(), inside.URL); err == nil || !strings.Contains(err.Error(), "isn't allowed") {
		t.Fatalf("probe through a redirect: %v", err)
	}
}
