package server

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/OmkarLande/veronica/internal/dockerx"
	"github.com/OmkarLande/veronica/internal/notify"
	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/servers"
	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/internal/team"
	"github.com/OmkarLande/veronica/internal/vercel"
)

var (
	hostRe   = regexp.MustCompile(`^[A-Za-z0-9.-]{1,253}$`)
	dbNameRe = regexp.MustCompile(`^[A-Za-z0-9_$.-]{1,64}$`)
	vercelID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,80}$`)
)

func (s *Server) registerIntegrations(api *apiMux) {
	api.route("GET /api/settings", need(team.InfraManage, global), s.getSettings)
	api.route("PUT /api/settings", need(team.InfraManage, global), s.putSettings)
	s.registerAccounts(api)
	s.registerNotifications(api)
	s.registerStorage(api)
	s.registerCloud(api)

	api.route("GET /api/databases", anyone, s.listDBs)
	api.route("POST /api/databases", need(team.DBAdmin, global), s.createDB)
	api.route("POST /api/databases/from-container", need(team.DBAdmin, global), s.dbFromContainer)
	api.route("POST /api/services/{id}/add-database", need(team.DBAdmin, global), s.dbFromService)
	api.route("PUT /api/databases/{id}", need(team.DBAdmin, byDB), s.updateDB)
	api.route("DELETE /api/databases/{id}", need(team.DBAdmin, byDB), s.deleteDB)
	api.route("POST /api/databases/{id}/test", needRead(team.DBRead, byDB), s.testDB)
	api.route("GET /api/databases/{id}/schema", need(team.DBRead, byDB), s.dbSchema)
	api.route("POST /api/databases/{id}/query", needRead(team.DBRead, byDB), s.dbQuery)
	api.route("POST /api/databases/{id}/backup", need(team.DBWrite, byDB), s.dbBackup)
	api.route("GET /api/databases/{id}/backups", need(team.DBRead, byDB), s.dbBackups)
	api.route("GET /api/backups/{id}/download", need(team.DBWrite, byBackup), s.downloadBackup)

	api.route("GET /api/vercel/projects", need(team.InfraManage, global), s.vercelProjects)
	api.route("GET /api/vercel/projects/{pid}/deployments", need(team.InfraManage, global), s.vercelDeployments)
	api.route("POST /api/vercel/deployments/{did}/redeploy", need(team.InfraManage, global), s.vercelRedeploy)
	api.route("POST /api/vercel/projects/{pid}/rollback/{did}", need(team.InfraManage, global), s.vercelRollback)
	api.route("POST /api/vercel/projects/{pid}/promote/{did}", need(team.InfraManage, global), s.vercelPromote)
	api.route("GET /api/vercel/deployments/{did}/events", need(team.InfraManage, global), s.vercelEvents)
}

// ---------- settings ----------

func (s *Server) getSettings(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, map[string]any{"hasGitToken": s.store.Settings().GitToken != ""})
}

// The GitHub token is the only plain setting; Vercel, Render and buckets are accounts.
func (s *Server) putSettings(w http.ResponseWriter, r *http.Request) {
	var in struct {
		GitToken *string `json:"gitToken"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	err := s.store.UpdateSettings(func(st *store.Settings) {
		if in.GitToken != nil {
			st.GitToken = strings.TrimSpace(*in.GitToken)
		}
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.record(r, "settings.update", "", "")
	s.getSettings(w, r)
}

// ---------- databases ----------

type dbInput struct {
	Name           string  `json:"name"`
	Kind           string  `json:"kind"`
	Host           string  `json:"host"`
	Port           int     `json:"port"`
	User           string  `json:"user"`
	Database       string  `json:"database"`
	SSLMode        string  `json:"sslMode"`
	ReadOnly       bool    `json:"readOnly"`
	BackupSchedule string  `json:"backupSchedule"`
	BackupHour     int     `json:"backupHour"`
	BackupKeep     int     `json:"backupKeep"`
	ServerID       string  `json:"serverId"`
	Network        string  `json:"network"`
	Password       *string `json:"password"`
	BackupAccount  string  `json:"backupAccount"` // backup bucket account id; "" = the first one
}

func (in *dbInput) validate() error {
	in.Name = strings.ToLower(strings.TrimSpace(in.Name))
	in.Host = strings.TrimSpace(in.Host)
	if !nameRe.MatchString(in.Name) {
		return errors.New("name: 3–32 chars, lowercase letters, digits and dashes")
	}
	if in.Kind != "postgres" && in.Kind != "mysql" {
		return errors.New("kind must be postgres or mysql")
	}
	if !hostRe.MatchString(in.Host) || strings.HasPrefix(in.Host, "-") {
		return errors.New("host looks invalid")
	}
	if in.Port < 0 || in.Port > 65535 {
		return errors.New("invalid port")
	}
	if in.User == "" || strings.ContainsAny(in.User, "\n\r\"") || len(in.User) > 128 {
		return errors.New("user looks invalid")
	}
	if !dbNameRe.MatchString(in.Database) {
		return errors.New("database name looks invalid")
	}
	switch in.SSLMode {
	case "", "disable", "allow", "prefer", "require", "verify-ca", "verify-full":
	default:
		return errors.New("invalid SSL mode")
	}
	switch in.BackupSchedule {
	case "":
		in.BackupSchedule = "off"
	case "off", "daily", "weekly":
	default:
		return errors.New("backup schedule must be off, daily or weekly")
	}
	if in.BackupHour < 0 || in.BackupHour > 23 {
		return errors.New("backup hour must be 0–23")
	}
	if in.BackupKeep < 0 || in.BackupKeep > 365 {
		return errors.New("keep must be 0–365")
	}
	if in.Password != nil && strings.ContainsAny(*in.Password, "\n\r") {
		return errors.New("password may not contain newlines")
	}
	if in.ServerID == "local" {
		in.ServerID = ""
	}
	if in.Network != "" && !networkRe.MatchString(in.Network) {
		return errors.New("network name looks invalid")
	}
	return nil
}

func applyDB(c *store.DBConn, in dbInput) {
	c.Name, c.Kind, c.Host, c.Port, c.User, c.Database = in.Name, in.Kind, in.Host, in.Port, in.User, in.Database
	c.SSLMode, c.ReadOnly, c.BackupSchedule, c.BackupHour, c.BackupKeep = in.SSLMode, in.ReadOnly, in.BackupSchedule, in.BackupHour, in.BackupKeep
	c.ServerID, c.Network = in.ServerID, in.Network
	c.BackupAccount = strings.TrimSpace(in.BackupAccount)
	if in.Password != nil {
		c.Password = *in.Password
	}
}

type dbView struct {
	store.DBConn
	HasPassword bool `json:"hasPassword"`
}

func (s *Server) listDBs(w http.ResponseWriter, r *http.Request) {
	out := []dbView{}
	for _, c := range s.dbsFor(r) {
		out = append(out, dbView{DBConn: c, HasPassword: c.Password != ""})
	}
	writeJSON(w, map[string]any{"databases": out, "s3": len(s.store.Accounts("backup")) > 0})
}

func (s *Server) createDB(w http.ResponseWriter, r *http.Request) {
	var in dbInput
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := in.validate(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if _, err := s.serverCtx(r.Context(), in.ServerID); err != nil {
		writeErr(w, http.StatusBadRequest, "unknown server")
		return
	}
	if s.store.DBConnNameTaken(in.Name, "") {
		writeErr(w, http.StatusConflict, "a connection with that name exists")
		return
	}
	c := store.DBConn{ID: secure.RandomToken(6), CreatedAt: time.Now().UTC()}
	applyDB(&c, in)
	if err := s.store.AddDBConn(c, actorOf(r).User.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.record(r, "db.create", c.Name, c.Kind+"://"+c.Host)
	writeJSON(w, dbView{DBConn: c, HasPassword: c.Password != ""})
}

// dbFromService registers a Postgres/MySQL service installed by Veronica,
// reading its credentials from the service's .env file.
func (s *Server) dbFromService(w http.ResponseWriter, r *http.Request) {
	sv, err := s.store.Service(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "service not found")
		return
	}
	env, err := readEnvFile(filepath.Join(s.serviceDir(sv.Name), ".env"))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	in := dbInput{Name: sv.Name, Host: sv.Container, BackupSchedule: "daily", BackupHour: 3, BackupKeep: 7,
		ServerID: sv.ServerID, Network: env["VERO_NETWORK"]}
	var pw string
	switch sv.Template {
	case "postgres":
		in.Kind, in.Port, in.User, in.Database, in.SSLMode = "postgres", 5432, env["POSTGRES_USER"], env["POSTGRES_DB"], "disable"
		pw = env["POSTGRES_PASSWORD"]
	case "mysql":
		in.Kind, in.Port, in.User, in.Database = "mysql", 3306, env["MYSQL_USER"], env["MYSQL_DATABASE"]
		pw = env["MYSQL_PASSWORD"]
	default:
		writeErr(w, http.StatusBadRequest, "only Postgres and MySQL services can be added")
		return
	}
	in.Password = &pw
	if s.store.DBConnNameTaken(in.Name, "") {
		writeErr(w, http.StatusConflict, "already added")
		return
	}
	if err := in.validate(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	c := store.DBConn{ID: secure.RandomToken(6), CreatedAt: time.Now().UTC()}
	applyDB(&c, in)
	if err := s.store.AddDBConn(c, actorOf(r).User.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.record(r, "db.create", c.Name, "from service")
	writeJSON(w, dbView{DBConn: c, HasPassword: true})
}

// dbFromContainer registers a Postgres/MySQL container Veronica didn't install (e.g. an
// app's own compose database). Credentials come from the container's environment on its
// server, so they never pass through the client. Read-only by default: these are live DBs.
func (s *Server) dbFromContainer(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ServerID  string `json:"serverId"`
		Container string `json:"container"`
		Name      string `json:"name"`
		Network   string `json:"network"`
		Database  string `json:"database"` // one server can hold several databases
	}
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if !containerNameRe.MatchString(body.Container) {
		writeErr(w, http.StatusBadRequest, "invalid container name")
		return
	}
	if body.ServerID == servers.LocalID {
		body.ServerID = ""
	}
	sctx, err := s.serverCtx(r.Context(), body.ServerID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "unknown server")
		return
	}
	ctx, cancel := context.WithTimeout(sctx, 30*time.Second)
	defer cancel()
	out, err := dockerx.Run(ctx, "inspect", "--format", "{{json .Config.Env}}\n{{json .NetworkSettings.Networks}}", body.Container)
	if err != nil {
		writeErr(w, http.StatusNotFound, "container not found on that server")
		return
	}
	in, err := dbFromInspect(out)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	in.Name = strings.ToLower(strings.TrimSpace(body.Name))
	if in.Name == "" {
		in.Name = strings.ToLower(body.Container)
	}
	if body.Network != "" {
		in.Network = body.Network
	}
	if body.Database != "" {
		in.Database = body.Database
	}
	if in.Network == "" {
		writeErr(w, http.StatusBadRequest, "the container is on no user network; pass network")
		return
	}
	in.Host, in.ServerID, in.ReadOnly = body.Container, body.ServerID, true
	in.BackupSchedule, in.BackupHour, in.BackupKeep = "daily", 3, 7
	if s.store.DBConnNameTaken(in.Name, "") {
		writeErr(w, http.StatusConflict, "a connection with that name exists")
		return
	}
	if err := in.validate(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	c := store.DBConn{ID: secure.RandomToken(6), CreatedAt: time.Now().UTC()}
	applyDB(&c, in)
	if err := s.store.AddDBConn(c, actorOf(r).User.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.record(r, "db.create", c.Name, "from container "+serverLabel(c.ServerID)+"/"+body.Container)
	writeJSON(w, dbView{DBConn: c, HasPassword: true})
}

// dbFromInspect reads kind, credentials and network from `docker inspect` output: the
// container's env (JSON list) on the first line, its networks (JSON object) on the second.
func dbFromInspect(out string) (dbInput, error) {
	var in dbInput
	lines := strings.SplitN(strings.TrimSpace(out), "\n", 2)
	if len(lines) != 2 {
		return in, errors.New("unexpected docker inspect output")
	}
	var envList []string
	var nets map[string]json.RawMessage
	if json.Unmarshal([]byte(lines[0]), &envList) != nil || json.Unmarshal([]byte(lines[1]), &nets) != nil {
		return in, errors.New("unexpected docker inspect output")
	}
	env := map[string]string{}
	for _, kv := range envList {
		if k, v, ok := strings.Cut(kv, "="); ok {
			env[k] = v
		}
	}
	or := func(v, def string) string {
		if v != "" {
			return v
		}
		return def
	}
	var pw string
	switch {
	case env["POSTGRES_PASSWORD"] != "":
		in.Kind, in.Port, in.SSLMode = "postgres", 5432, "prefer" // prefer: SSL if the server has it
		in.User = or(env["POSTGRES_USER"], "postgres")
		in.Database = or(env["POSTGRES_DB"], in.User)
		pw = env["POSTGRES_PASSWORD"]
	case env["MYSQL_USER"] != "" && env["MYSQL_PASSWORD"] != "":
		in.Kind, in.Port, in.User, in.Database = "mysql", 3306, env["MYSQL_USER"], or(env["MYSQL_DATABASE"], "mysql")
		pw = env["MYSQL_PASSWORD"]
	case env["MYSQL_ROOT_PASSWORD"] != "":
		in.Kind, in.Port, in.User, in.Database = "mysql", 3306, "root", or(env["MYSQL_DATABASE"], "mysql")
		pw = env["MYSQL_ROOT_PASSWORD"]
	default:
		return in, errors.New("no POSTGRES_PASSWORD or MYSQL_* password in the container's environment (secrets read from files aren't supported)")
	}
	in.Password = &pw
	var names []string
	for n := range nets {
		if n != "bridge" && n != "host" && n != "none" {
			names = append(names, n)
		}
	}
	sort.Strings(names)
	if len(names) > 0 {
		in.Network = names[0]
	}
	return in, nil
}

func readEnvFile(path string) (map[string]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	out := map[string]string{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		k, v, ok := strings.Cut(sc.Text(), "=")
		if !ok {
			continue
		}
		out[k] = strings.TrimSuffix(strings.TrimPrefix(v, "'"), "'")
	}
	return out, sc.Err()
}

func (s *Server) updateDB(w http.ResponseWriter, r *http.Request) {
	var in dbInput
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := in.validate(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if _, err := s.serverCtx(r.Context(), in.ServerID); err != nil {
		writeErr(w, http.StatusBadRequest, "unknown server")
		return
	}
	id := r.PathValue("id")
	if s.store.DBConnNameTaken(in.Name, id) {
		writeErr(w, http.StatusConflict, "a connection with that name exists")
		return
	}
	if err := s.store.UpdateDBConn(id, func(c *store.DBConn) { applyDB(c, in) }); err != nil {
		writeErr(w, http.StatusNotFound, "connection not found")
		return
	}
	s.record(r, "db.update", in.Name, "")
	c, _ := s.store.DBConn(id)
	writeJSON(w, dbView{DBConn: c, HasPassword: c.Password != ""})
}

func (s *Server) deleteDB(w http.ResponseWriter, r *http.Request) {
	c, err := s.store.DBConn(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "connection not found")
		return
	}
	_ = s.store.DeleteDBConn(c.ID)
	if err := s.team.DropGrants(team.Database, c.ID); err != nil {
		log.Printf("removing access to %s: %v", c.Name, err)
	}
	s.record(r, "db.delete", c.Name, "backups are kept")
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) conn(w http.ResponseWriter, r *http.Request) (store.DBConn, bool) {
	c, err := s.store.DBConn(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "connection not found")
		return c, false
	}
	return c, true
}

func (s *Server) testDB(w http.ResponseWriter, r *http.Request) {
	c, ok := s.conn(w, r)
	if !ok {
		return
	}
	ping := s.dbx.Ping
	if s.onlyReader(r, c) {
		ping = s.dbx.CheckReader
	}
	if err := ping(r.Context(), c); err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, map[string]string{"msg": "Connected to " + c.Name})
}

// onlyReader is true for someone who may only read c. SQL can switch the read-only mode
// off, so for them the database user itself must be unable to write.
func (s *Server) onlyReader(r *http.Request, c store.DBConn) bool {
	return !actorOf(r).User.Can(team.DBWrite, c.ID)
}

func (s *Server) dbSchema(w http.ResponseWriter, r *http.Request) {
	c, ok := s.conn(w, r)
	if !ok {
		return
	}
	res, err := s.dbx.Schema(r.Context(), c, s.onlyReader(r, c))
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeRaw(w, res)
}

func (s *Server) dbQuery(w http.ResponseWriter, r *http.Request) {
	c, ok := s.conn(w, r)
	if !ok {
		return
	}
	var in struct {
		SQL   string `json:"sql"`
		Write bool   `json:"write"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	in.SQL = strings.TrimSpace(in.SQL)
	if in.SQL == "" || len(in.SQL) > 100_000 {
		writeErr(w, http.StatusBadRequest, "query is empty or too long")
		return
	}
	if in.Write {
		if s.deny(w, r, team.DBWrite, c.ID, c.Name) {
			return
		}
		if !actorOf(r).Write {
			writeErr(w, http.StatusForbidden, readOnlyMsg)
			return
		}
	}
	readOnly := c.ReadOnly || !in.Write
	res, err := s.dbx.Query(r.Context(), c, in.SQL, readOnly, s.onlyReader(r, c))
	detail := in.SQL
	if len(detail) > 300 {
		detail = detail[:300] + "…"
	}
	if !readOnly {
		// Writes are always audited with the statement.
		s.record(r, "db.write", c.Name, detail)
		s.notify(notify.Event{Kind: "db_write", Name: c.Name, Detail: detail, Title: "✏️ Write on " + c.Name + " by " + actorOf(r).Label(), Body: detail})
	}
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeRaw(w, res)
}

func (s *Server) dbBackup(w http.ResponseWriter, r *http.Request) {
	c, ok := s.conn(w, r)
	if !ok {
		return
	}
	b, err := s.backups.Start(c.ID, "manual")
	if err != nil {
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	s.record(r, "backup.start", c.Name, b.ID)
	writeJSON(w, b)
}

func (s *Server) dbBackups(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, s.store.Backups(r.PathValue("id"), 30))
}

func (s *Server) downloadBackup(w http.ResponseWriter, r *http.Request) {
	b, err := s.store.Backup(r.PathValue("id"))
	if err != nil || b.Location != "local" || b.Status != "success" {
		writeErr(w, http.StatusNotFound, "no local file for this backup (S3 backups are downloaded from your bucket)")
		return
	}
	// Only serve files inside the backups dir.
	root := filepath.Join(s.cfg.DataDir, "backups") + string(os.PathSeparator)
	if !strings.HasPrefix(filepath.Clean(b.Key), root) {
		writeErr(w, http.StatusForbidden, "bad path")
		return
	}
	s.record(r, "backup.download", b.ConnID, filepath.Base(b.Key))
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", filepath.Base(b.Key)))
	w.Header().Set("Content-Type", "application/gzip")
	http.ServeFile(w, r, b.Key)
}

// ---------- vercel ----------

func (s *Server) vercelErr(w http.ResponseWriter, err error) {
	code := http.StatusBadGateway
	if errors.Is(err, vercel.ErrNoToken) {
		code = http.StatusPreconditionFailed
	}
	writeErr(w, code, err.Error())
}

func (s *Server) vercelProjects(w http.ResponseWriter, r *http.Request) {
	ps, err := s.vercelClient(r).Projects(r.Context())
	if err != nil {
		s.vercelErr(w, err)
		return
	}
	writeJSON(w, ps)
}

func (s *Server) vercelDeployments(w http.ResponseWriter, r *http.Request) {
	pid := r.PathValue("pid")
	if !vercelID.MatchString(pid) {
		writeErr(w, http.StatusBadRequest, "bad project id")
		return
	}
	ds, err := s.vercelClient(r).Deployments(r.Context(), pid, 20)
	if err != nil {
		s.vercelErr(w, err)
		return
	}
	writeJSON(w, ds)
}

func (s *Server) vercelRedeploy(w http.ResponseWriter, r *http.Request) {
	did := r.PathValue("did")
	var in struct {
		Name       string `json:"name"`
		Production bool   `json:"production"`
	}
	if err := decode(r, &in); err != nil || !vercelID.MatchString(did) || in.Name == "" {
		writeErr(w, http.StatusBadRequest, "deployment id and project name required")
		return
	}
	id, err := s.vercelClient(r).Redeploy(r.Context(), did, in.Name, in.Production)
	if err != nil {
		s.vercelErr(w, err)
		return
	}
	s.record(r, "vercel.redeploy", in.Name, did+" → "+id)
	writeJSON(w, map[string]string{"id": id})
}

func (s *Server) vercelRollback(w http.ResponseWriter, r *http.Request) {
	pid, did := r.PathValue("pid"), r.PathValue("did")
	if !vercelID.MatchString(pid) || !vercelID.MatchString(did) {
		writeErr(w, http.StatusBadRequest, "bad id")
		return
	}
	if err := s.vercelClient(r).Rollback(r.Context(), pid, did); err != nil {
		s.vercelErr(w, err)
		return
	}
	s.record(r, "vercel.rollback", pid, did)
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) vercelPromote(w http.ResponseWriter, r *http.Request) {
	pid, did := r.PathValue("pid"), r.PathValue("did")
	if !vercelID.MatchString(pid) || !vercelID.MatchString(did) {
		writeErr(w, http.StatusBadRequest, "bad id")
		return
	}
	if err := s.vercelClient(r).Promote(r.Context(), pid, did); err != nil {
		s.vercelErr(w, err)
		return
	}
	s.record(r, "vercel.promote", pid, did)
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) vercelEvents(w http.ResponseWriter, r *http.Request) {
	did := r.PathValue("did")
	if !vercelID.MatchString(did) {
		writeErr(w, http.StatusBadRequest, "bad id")
		return
	}
	ev, err := s.vercelClient(r).Events(r.Context(), did)
	if err != nil {
		s.vercelErr(w, err)
		return
	}
	writeJSON(w, ev)
}

func writeRaw(w http.ResponseWriter, b []byte) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(b)
}
