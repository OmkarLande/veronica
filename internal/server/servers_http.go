package server

import (
	"context"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/OmkarLande/veronica/internal/dockerx"
	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/servers"
	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/internal/team"
)

var networkRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$`)

func (s *Server) registerServers(api *apiMux) {
	api.route("GET /api/servers", need(team.InfraManage, global), s.listServers)
	api.route("POST /api/servers/scan", need(team.InfraManage, global), s.scanServer)
	api.route("POST /api/servers", need(team.InfraManage, global), s.createServer)
	api.route("PUT /api/servers/{id}", need(team.InfraManage, global), s.updateServer)
	api.route("DELETE /api/servers/{id}", need(team.InfraManage, global), s.deleteServer)
	api.route("POST /api/servers/{id}/test", needRead(team.InfraManage, global), s.testServer)
	api.route("GET /api/servers/{id}/networks", need(team.InfraManage, global), s.serverNetworks)
}

// serverCtx binds a request context to a server's Docker daemon.
// id "" or "local" is this machine.
func (s *Server) serverCtx(ctx context.Context, id string) (context.Context, error) {
	if id == "" || id == servers.LocalID {
		return ctx, nil
	}
	if _, err := s.store.Server(id); err != nil {
		return nil, err
	}
	return dockerx.WithHost(ctx, servers.DockerHost(id)), nil
}

// serverOf resolves ?server= (or "" for local) and validates it.
func (s *Server) serverParam(w http.ResponseWriter, r *http.Request) (string, context.Context, bool) {
	id := r.URL.Query().Get("server")
	if id == servers.LocalID {
		id = ""
	}
	ctx, err := s.serverCtx(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "server not found")
		return "", nil, false
	}
	return id, ctx, true
}

type serverView struct {
	store.Server
	Local bool `json:"local"`
}

func (s *Server) listServers(w http.ResponseWriter, r *http.Request) {
	pub, err := s.servers.PublicKey()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	list := []serverView{{Server: store.Server{ID: servers.LocalID, Name: "local (this server)", Network: s.cfg.AppNetwork}, Local: true}}
	for _, sv := range s.store.Servers() {
		list = append(list, serverView{Server: sv})
	}
	writeJSON(w, map[string]any{
		"publicKey": pub,
		"servers":   list,
		"authorize": "mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '" + pub + "' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys",
	})
}

func (s *Server) scanServer(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Host string `json:"host"`
		Port int    `json:"port"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if in.Port == 0 {
		in.Port = 22
	}
	in.Host = strings.TrimSpace(in.Host)
	if !servers.ValidHost(in.Host) || in.Port < 1 || in.Port > 65535 {
		writeErr(w, http.StatusBadRequest, "host or port looks invalid")
		return
	}
	keys, err := servers.Scan(r.Context(), in.Host, in.Port)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, map[string]any{"keys": keys})
}

func (s *Server) createServer(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name         string   `json:"name"`
		Host         string   `json:"host"`
		Port         int      `json:"port"`
		User         string   `json:"user"`
		Network      string   `json:"network"`
		Fingerprints []string `json:"fingerprints"` // the ones the person confirmed
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	in.Name, in.Host, in.User = strings.ToLower(strings.TrimSpace(in.Name)), strings.TrimSpace(in.Host), strings.TrimSpace(in.User)
	if in.Port == 0 {
		in.Port = 22
	}
	switch {
	case !nameRe.MatchString(in.Name) || in.Name == servers.LocalID:
		writeErr(w, http.StatusBadRequest, "name: 3–32 lowercase letters, digits, dashes (not \"local\")")
		return
	case !servers.ValidHost(in.Host) || in.Port < 1 || in.Port > 65535:
		writeErr(w, http.StatusBadRequest, "host or port looks invalid")
		return
	case !servers.ValidUser(in.User):
		writeErr(w, http.StatusBadRequest, "user looks invalid")
		return
	case in.Network != "" && !networkRe.MatchString(in.Network):
		writeErr(w, http.StatusBadRequest, "network name looks invalid")
		return
	case len(in.Fingerprints) == 0:
		writeErr(w, http.StatusBadRequest, "confirm the server's host key fingerprint first")
		return
	}
	for _, sv := range s.store.Servers() {
		if sv.Name == in.Name {
			writeErr(w, http.StatusConflict, "a server with that name exists")
			return
		}
	}
	// Re-scan and pin only keys whose fingerprints were confirmed.
	keys, err := servers.Scan(r.Context(), in.Host, in.Port)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	confirmed := map[string]bool{}
	for _, f := range in.Fingerprints {
		confirmed[f] = true
	}
	sv := store.Server{ID: secure.RandomToken(4), Name: in.Name, Host: in.Host, Port: in.Port, User: in.User, Network: in.Network, CreatedAt: time.Now().UTC()}
	for _, k := range keys {
		if confirmed[k.Fingerprint] {
			sv.HostKeys = append(sv.HostKeys, k.Line)
			sv.Fingerprints = append(sv.Fingerprints, k.Type+" "+k.Fingerprint)
		}
	}
	if len(sv.HostKeys) == 0 {
		writeErr(w, http.StatusConflict, "the server's host key changed since you confirmed it — scan again and check carefully")
		return
	}
	if err := s.store.PutServer(sv, actorOf(r).User.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := s.servers.Sync(); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.record(r, "server.create", sv.Name, sv.User+"@"+sv.Host)
	writeJSON(w, sv)
}

func (s *Server) updateServer(w http.ResponseWriter, r *http.Request) {
	sv, err := s.store.Server(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "server not found")
		return
	}
	var in struct {
		Network string `json:"network"`
		User    string `json:"user"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if in.Network != "" && !networkRe.MatchString(in.Network) {
		writeErr(w, http.StatusBadRequest, "network name looks invalid")
		return
	}
	if in.User != "" {
		if !servers.ValidUser(in.User) {
			writeErr(w, http.StatusBadRequest, "user looks invalid")
			return
		}
		sv.User = in.User
	}
	sv.Network = in.Network
	if err := s.store.PutServer(sv, actorOf(r).User.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	_ = s.servers.Sync()
	s.record(r, "server.update", sv.Name, "")
	writeJSON(w, sv)
}

func (s *Server) deleteServer(w http.ResponseWriter, r *http.Request) {
	sv, err := s.store.Server(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "server not found")
		return
	}
	if uses := s.store.ServerInUse(sv.ID); len(uses) > 0 {
		writeErr(w, http.StatusConflict, "still used by: "+strings.Join(uses, ", "))
		return
	}
	_ = s.store.DeleteServer(sv.ID)
	_ = s.servers.Sync()
	s.record(r, "server.delete", sv.Name, "")
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) testServer(w http.ResponseWriter, r *http.Request) {
	sv, err := s.store.Server(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "server not found")
		return
	}
	ver, err := s.servers.Test(r.Context(), sv.ID)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, map[string]string{"msg": "Connected to " + sv.Name + ": Docker " + ver, "docker": ver})
}

func (s *Server) serverNetworks(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if id == servers.LocalID {
		id = ""
	}
	ctx, err := s.serverCtx(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "server not found")
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	nets, err := dockerx.Networks(ctx)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, nets)
}
