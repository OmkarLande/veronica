package server

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/internal/team"
)

// Every API route is registered here with a rule saying who may use it. The dashboard and
// MCP tools both go through this mux, so a check here covers both.

// apiMux is the API's router. It has no way to add a route without a rule.
type apiMux struct {
	s      *Server
	mux    *http.ServeMux
	routes map[string]rule // pattern -> rule, for the tests
}

func (m *apiMux) ServeHTTP(w http.ResponseWriter, r *http.Request) { m.mux.ServeHTTP(w, r) }

func (m *apiMux) route(pattern string, ru rule, h http.HandlerFunc) {
	m.routes[pattern] = ru
	m.mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		if code, msg := m.s.check(r, ru); code != 0 {
			writeErr(w, code, msg)
			return
		}
		h(w, r)
	})
}

// rule is who may use a route. The zero value lets nobody in.
type rule struct {
	perm  team.Perm
	on    *target // nil = not about one project or database
	open  bool    // anyone signed in; the handler limits what they see
	reads bool    // a POST that changes nothing, fine for a read-only connection
}

func need(p team.Perm, on *target) rule { return rule{perm: p, on: on} }

// needRead is need for a POST that changes nothing.
func needRead(p team.Perm, on *target) rule { return rule{perm: p, on: on, reads: true} }

// anyone signed in may use the route: it is about their own account, or it lists only
// what they may see.
var anyone = rule{open: true}

// target finds the project or database a request is about.
type target struct {
	see     team.Perm // without this, the item doesn't exist for the person
	missing string    // the same answer for "hidden" and "really missing"
	find    func(s *Server, r *http.Request) (id, name string, ok bool)
}

var (
	global *target

	byProject = &target{team.ProjectView, "project not found", func(s *Server, r *http.Request) (string, string, bool) {
		return s.projectTarget(r.PathValue("id"))
	}}
	byDeployment = &target{team.ProjectView, "deployment not found", func(s *Server, r *http.Request) (string, string, bool) {
		d, err := s.store.Deployment(r.PathValue("id"))
		if err != nil {
			return "", "", false
		}
		return s.projectTarget(d.ProjectID)
	}}
	byDB = &target{team.DBRead, "connection not found", func(s *Server, r *http.Request) (string, string, bool) {
		c, err := s.store.DBConn(r.PathValue("id"))
		return c.ID, c.Name, err == nil
	}}
	byBackup = &target{team.DBRead, "backup not found", func(s *Server, r *http.Request) (string, string, bool) {
		b, err := s.store.Backup(r.PathValue("id"))
		if err != nil {
			return "", "", false
		}
		c, _ := s.store.DBConn(b.ConnID) // backups outlive their connection; then only admins reach them
		return b.ConnID, c.Name, true
	}}
)

func (s *Server) projectTarget(id string) (string, string, bool) {
	p, err := s.store.Project(id)
	return p.ID, p.Name, err == nil
}

// check applies a rule to a request; code 0 means go ahead.
func (s *Server) check(r *http.Request, ru rule) (code int, msg string) {
	a := actorOf(r)
	if a.User.ID == "" || a.User.Disabled {
		return http.StatusUnauthorized, "not logged in"
	}
	id, name := "", ""
	if ru.on != nil {
		var ok bool
		if id, name, ok = ru.on.find(s, r); !ok || !a.User.Can(ru.on.see, id) {
			return http.StatusNotFound, ru.on.missing
		}
	}
	if !ru.open && !a.User.Can(ru.perm, id) {
		return http.StatusForbidden, needsMsg(ru.perm, name)
	}
	if !a.Write && !ru.reads && r.Method != http.MethodGet {
		return http.StatusForbidden, readOnlyMsg
	}
	return 0, ""
}

const readOnlyMsg = `This connection is read-only. Reconnect Veronica and choose "Read + make changes" to allow this.`

// needsMsg says what is missing, like "Needs Deploy on donna".
func needsMsg(p team.Perm, name string) string {
	what := "an admin"
	if l := team.LevelFor(p); l != "" {
		what = strings.ToUpper(l[:1]) + l[1:]
	}
	if name == "" {
		return "Needs " + what
	}
	return fmt.Sprintf("Needs %s on %s", what, name)
}

// deny answers 403 and reports true if the person lacks p on an item they can see. For
// checks that depend on the request's body.
func (s *Server) deny(w http.ResponseWriter, r *http.Request, p team.Perm, id, name string) bool {
	if actorOf(r).User.Can(p, id) {
		return false
	}
	writeErr(w, http.StatusForbidden, needsMsg(p, name))
	return true
}

// ---------- what a person can see ----------

func (s *Server) projectsFor(r *http.Request) []store.Project {
	return visible(r, team.ProjectView, s.store.Projects(), func(p store.Project) string { return p.ID })
}

func (s *Server) dbsFor(r *http.Request) []store.DBConn {
	return visible(r, team.DBRead, s.store.DBConns(), func(c store.DBConn) string { return c.ID })
}

func (s *Server) servicesFor(r *http.Request) []store.Service {
	return visible(r, team.InfraManage, s.store.Services(), func(store.Service) string { return "" })
}

func (s *Server) serversFor(r *http.Request) []store.Server {
	return visible(r, team.InfraManage, s.store.Servers(), func(store.Server) string { return "" })
}

// deploymentsFor lists the newest deployments the person can see; projectID "" means all.
func (s *Server) deploymentsFor(r *http.Request, projectID string, limit int) []store.Deployment {
	ds := visible(r, team.ProjectView, s.store.Deployments(projectID, 0), func(d store.Deployment) string { return d.ProjectID })
	return ds[:min(len(ds), limit)]
}

func visible[T any](r *http.Request, p team.Perm, all []T, id func(T) string) []T {
	u, out := actorOf(r).User, []T{}
	for _, x := range all {
		if u.Can(p, id(x)) {
			out = append(out, x)
		}
	}
	return out
}

// seesCheck reports whether a health check is about something the person can see.
func seesCheck(u team.User, key string) bool {
	kind, rest, _ := strings.Cut(key, ":")
	switch kind {
	case "project":
		return u.Can(team.ProjectView, projectOfProbe(key))
	case "db":
		return u.Can(team.DBRead, rest)
	}
	return u.Can(team.InfraManage, "")
}
