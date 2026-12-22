package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"strings"

	"github.com/OmkarLande/veronica/internal/dockerx"
	"github.com/OmkarLande/veronica/internal/oauth"
	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/internal/team"
)

type mcpTool struct {
	Name, Title, Description string
	Schema                   map[string]any
	Write, Destructive       bool
	Run                      func(r *http.Request, g oauth.Grant, a args) (any, error)
}

// toolPerms is what each tool needs, on at least one project or database; the route behind
// it checks the exact one. Tools left out are about servers and accounts: admins only.
var toolPerms = map[string]team.Perm{
	"list_projects": team.ProjectView, "get_project": team.ProjectView, "get_deployment": team.ProjectView,
	"deploy_project": team.ProjectDeploy, "rollback_project": team.ProjectDeploy,
	"update_project": team.ProjectEdit, "set_project_notifications": team.ProjectEdit,
	"set_container_domain": team.ProjectPlace, "create_project": team.ProjectAdmin,
	"list_databases": team.DBRead, "database_schema": team.DBRead, "query_database": team.DBRead, "list_backups": team.DBRead,
	"backup_database": team.DBWrite, "add_database_from_service": team.DBAdmin, "add_database_from_container": team.DBAdmin,
	"audit_log": team.AuditView,
}

func toolPerm(name string) team.Perm {
	if p, ok := toolPerms[name]; ok {
		return p
	}
	return team.InfraManage
}

// mayUse reports whether the person has anything to use the tool on.
func mayUse(r *http.Request, name string) bool {
	return name == "whoami" || name == "overview" || actorOf(r).User.CanAny(toolPerm(name))
}

func obj(props map[string]any, required ...string) map[string]any {
	if required == nil {
		required = []string{}
	}
	return map[string]any{"type": "object", "properties": props, "required": required, "additionalProperties": false}
}
func str(desc string) map[string]any { return map[string]any{"type": "string", "description": desc} }
func integer(desc string) map[string]any {
	return map[string]any{"type": "integer", "description": desc}
}
func boolean(desc string) map[string]any {
	return map[string]any{"type": "boolean", "description": desc}
}
func enum(desc string, vals ...string) map[string]any {
	return map[string]any{"type": "string", "enum": vals, "description": desc}
}

func (s *Server) mcpTools() []mcpTool {
	none := obj(map[string]any{})
	tools := []mcpTool{
		// ---------------------------------------------------------------- general
		{Name: "whoami", Title: "Who am I", Description: "Who this connection acts as, its access level, Veronica's version, domains and whether Docker is reachable.",
			Schema: none, Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				access := "read-only"
				if g.CanWrite() {
					access = "read + make changes"
				}
				u := actorOf(r).User
				counts := map[string]int{"projects": len(s.projectsFor(r)), "databases": len(s.dbsFor(r))}
				if u.Can(team.InfraManage, "") {
					counts["services"] = len(s.servicesFor(r))
				}
				dockerOK := dockerx.Ping(r.Context()) == nil
				return map[string]any{
					"user": u.Username, "role": u.Role, "client": g.ClientName, "access": access, "scope": g.Scope,
					"veronica": s.Version, "dashboard": s.dashBase(r), "mcp": s.apiBase(r) + "/mcp",
					"dockerReachable": dockerOK, "routing": s.caddy.Enabled(),
					"counts": counts,
				}, nil
			}},
		{Name: "overview", Title: "Overview", Description: "Container counts, projects, services and the latest deployments.",
			Schema: none, Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "GET", "/api/overview", nil)
			}},
		{Name: "audit_log", Title: "Audit log", Description: "Recent actions: who did what, from where.",
			Schema: obj(map[string]any{"limit": integer("How many entries (default 30, max 200)")}),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				n := clamp(a.num("limit", 30), 1, 200)
				res, err := s.call(r, "GET", "/api/audit", nil)
				if list, ok := res.([]any); ok {
					return list[:min(len(list), n)], err
				}
				return res, err
			}},

		{Name: "list_accounts", Title: "List accounts", Description: "Connected Vercel and Render accounts, storage buckets and backup buckets (no secrets). Pass an account's name or id as `account` to the vercel_*, render_* and storage_* tools to pick one; without it the first is used.",
			Schema: obj(map[string]any{"kind": enum("Only this kind", "vercel", "render", "storage", "backup")}),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "GET", "/api/accounts?"+url.Values{"kind": {a.str("kind")}}.Encode(), nil)
			}},

		// ---------------------------------------------------------------- servers
		{Name: "list_servers", Title: "List servers", Description: "Servers Veronica manages (local + SSH servers) with address, pinned host key and default Docker network.",
			Schema: none, Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				res, err := s.call(r, "GET", "/api/servers", nil)
				if m, ok := res.(map[string]any); ok {
					delete(m, "authorize")
				}
				return res, err
			}},
		{Name: "test_server", Title: "Test server", Description: "Check SSH + Docker on a managed server.",
			Schema: obj(map[string]any{"server": str("Server name")}, "server"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				id, err := s.serverID(r, a.str("server"))
				if err != nil || id == "" {
					return nil, errors.New("pick a remote server from list_servers")
				}
				return s.call(r, "POST", "/api/servers/"+id+"/test", nil)
			}},
		{Name: "update_server", Title: "Update server", Write: true,
			Description: "Change a managed server's default Docker network (where services installed there join, e.g. its reverse proxy's network) and/or SSH user. Omitted fields keep their value.",
			Schema: obj(map[string]any{
				"server":  str("Server name"),
				"network": str("Default Docker network; see list_server_networks"),
				"user":    str("SSH user"),
			}, "server"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				id, err := s.serverID(r, a.str("server"))
				if err != nil || id == "" {
					return nil, errors.New("pick a remote server from list_servers")
				}
				sv, err := s.store.Server(id)
				if err != nil {
					return nil, err
				}
				network := a.str("network")
				if network == "" {
					network = sv.Network // the endpoint replaces the network, so keep it unless asked
				}
				return s.call(r, "PUT", "/api/servers/"+id, map[string]any{"network": network, "user": a.str("user")})
			}},
		{Name: "list_server_networks", Title: "Server networks", Description: "Docker networks on a managed server.",
			Schema: obj(map[string]any{"server": str("Server name")}, "server"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				id, err := s.serverID(r, a.str("server"))
				if err != nil || id == "" {
					return nil, errors.New("pick a remote server from list_servers")
				}
				return s.call(r, "GET", "/api/servers/"+id+"/networks", nil)
			}},

		// ---------------------------------------------------------------- containers
		{Name: "list_containers", Title: "List containers", Description: "Docker containers on a server with state, image, CPU and memory.",
			Schema: obj(map[string]any{"server": str("Server name (default: local, this server). See list_servers")}),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				id, err := s.serverID(r, a.str("server"))
				if err != nil {
					return nil, err
				}
				res, err := s.call(r, "GET", "/api/containers?server="+url.QueryEscape(id), nil)
				return trimContainers(res), err
			}},
		{Name: "container_logs", Title: "Container logs", Description: "Last log lines of a container.",
			Schema: obj(map[string]any{"name": str("Container name"), "tail": integer("Lines (default 100, max 500)"), "server": str("Server name (default: local, this server). See list_servers")}, "name"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				name, err := a.req("name")
				if err != nil {
					return nil, err
				}
				id, err := s.serverID(r, a.str("server"))
				if err != nil {
					return nil, err
				}
				res, err := s.call(r, "GET", "/api/containers/"+url.PathEscape(name)+"/logs?server="+url.QueryEscape(id), nil)
				if err != nil {
					return nil, err
				}
				logs, _ := res.(map[string]any)["logs"].(string)
				return tailString(logs, clamp(a.num("tail", 100), 1, 500)), nil
			}},
		{Name: "container_action", Title: "Start/stop/restart container", Description: "Start, stop or restart a container.", Write: true,
			Schema: obj(map[string]any{"name": str("Container name"), "action": enum("What to do", "start", "stop", "restart"), "server": str("Server name (default: local, this server). See list_servers")}, "name", "action"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				name, err := a.req("name")
				if err != nil {
					return nil, err
				}
				id, err := s.serverID(r, a.str("server"))
				if err != nil {
					return nil, err
				}
				return s.call(r, "POST", "/api/containers/"+url.PathEscape(name)+"/"+url.PathEscape(a.str("action"))+"?server="+url.QueryEscape(id), nil)
			}},

		// ---------------------------------------------------------------- services
		{Name: "list_service_templates", Title: "One-click catalog", Description: "Services that can be installed in one click (Postgres, MySQL, Redis, MongoDB, MinIO, n8n, Uptime Kuma, …) with their settings.",
			Schema: none, Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "GET", "/api/templates", nil)
			}},
		{Name: "list_services", Title: "List services", Description: "Installed one-click services with internal address (container:port) and domain.",
			Schema: none, Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "GET", "/api/services", nil)
			}},
		{Name: "install_service", Title: "Install service", Write: true,
			Description: "Install a one-click service. Fields not given use defaults; passwords are generated and returned once. May take a few minutes while the image downloads.",
			Schema: obj(map[string]any{
				"template": str("Template id from list_service_templates, e.g. postgres, redis, n8n"),
				"name":     str("Service name: 3–32 lowercase letters, digits, dashes"),
				"domain":   str("Optional public domain. Local server: Veronica's Caddy routes it (DNS must point here). Other servers: only the app's public URL; route it with that server's proxy"),
				"server":   str("Server name (default: local)"),
				"values":   map[string]any{"type": "object", "description": "Template fields, e.g. {\"POSTGRES_DB\":\"app\"}", "additionalProperties": map[string]any{"type": "string"}},
			}, "template", "name"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				vals := map[string]string{}
				if m, ok := a["values"].(map[string]any); ok {
					for k, v := range m {
						vals[k] = fmt.Sprint(v)
					}
				}
				id, err := s.serverID(r, a.str("server"))
				if err != nil {
					return nil, err
				}
				return s.call(r, "POST", "/api/services", map[string]any{"template": a.str("template"), "name": a.str("name"), "domain": a.str("domain"), "serverId": id, "values": vals})
			}},
		{Name: "service_action", Title: "Start/stop/restart/update service", Write: true,
			Description: "Control a one-click service. update pulls the latest image and recreates it.",
			Schema:      obj(map[string]any{"service": str("Service name"), "action": enum("What to do", "start", "stop", "restart", "update")}, "service", "action"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				sv, err := s.serviceByName(r, a.str("service"))
				if err != nil {
					return nil, err
				}
				return s.call(r, "POST", "/api/services/"+sv.ID+"/"+url.PathEscape(a.str("action")), nil)
			}},
		{Name: "service_logs", Title: "Service logs", Description: "Recent logs of a one-click service.",
			Schema: obj(map[string]any{"service": str("Service name"), "tail": integer("Lines (default 100, max 300)")}, "service"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				sv, err := s.serviceByName(r, a.str("service"))
				if err != nil {
					return nil, err
				}
				res, err := s.call(r, "GET", "/api/services/"+sv.ID+"/logs", nil)
				if err != nil {
					return nil, err
				}
				logs, _ := res.(map[string]any)["logs"].(string)
				return tailString(logs, clamp(a.num("tail", 100), 1, 300)), nil
			}},

		// ---------------------------------------------------------------- projects
		{Name: "list_projects", Title: "List projects", Description: "Git projects Veronica builds and deploys, with their live container, domain and settings.",
			Schema: none, Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "GET", "/api/projects", nil)
			}},
		{Name: "get_project", Title: "Project details", Description: "A project's settings, recent deployments and images available for rollback.",
			Schema: obj(map[string]any{"project": str("Project name")}, "project"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				p, err := s.projectByName(r, a.str("project"))
				if err != nil {
					return nil, err
				}
				return s.call(r, "GET", "/api/projects/"+p.ID, nil)
			}},
		{Name: "create_project", Title: "Create project", Write: true,
			Description: "Register a project. mode \"image\" (default): Veronica clones repo_url, builds the Dockerfile and runs it. mode \"compose\": an app already checked out on a remote server; deploy = git fetch/reset to the branch + docker compose up -d --build in remote_dir. Then call deploy_project.",
			Schema:      obj(projectProps(true), "name"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				sid, err := s.serverID(r, a.str("server"))
				if err != nil {
					return nil, err
				}
				in := map[string]any{"name": a.str("name"), "repoUrl": a.str("repo_url"), "branch": a.str("branch"), "port": a.num("port", 0),
					"serverId": sid, "mode": a.str("mode"), "remoteDir": a.str("remote_dir"), "composeFile": a.str("compose_file"), "services": a.str("services"),
					"domain": a.str("domain"), "dockerfile": a.str("dockerfile"), "context": a.str("context"),
					"testImage": a.str("test_image"), "testCommand": a.str("test_command"), "autoDeploy": !a.has("auto_deploy") || a.boolean("auto_deploy"),
					"gitToken": a.str("git_token"), "env": envArg(a["env"]), "deployBranches": a["deploy_branches"]}
				return s.call(r, "POST", "/api/projects", in)
			}},
		{Name: "update_project", Title: "Update project", Write: true,
			Description: "Change project settings. Only the fields you pass change. env_set adds/overwrites variables, env_unset removes them. Takes effect on the next deploy (domain/port routing updates immediately).",
			Schema: obj(func() map[string]any {
				p := projectProps(false)
				p["project"] = str("Project name")
				p["env_set"] = map[string]any{"type": "object", "description": "Variables to add or change", "additionalProperties": map[string]any{"type": "string"}}
				p["env_unset"] = map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Variable names to remove"}
				delete(p, "name")
				delete(p, "env")
				return p
			}(), "project"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				p, err := s.projectByName(r, a.str("project"))
				if err != nil {
					return nil, err
				}
				pick := func(k, cur string) string {
					if a.has(k) {
						return a.str(k)
					}
					return cur
				}
				// mode and server are in the schema, so honour them (they used to be ignored).
				serverID := p.ServerID
				if a.has("server") {
					if serverID, err = s.serverID(r, a.str("server")); err != nil {
						return nil, err
					}
				}
				in := map[string]any{"repoUrl": pick("repo_url", p.RepoURL), "branch": pick("branch", p.Branch), "port": a.num("port", p.Port),
					"serverId": serverID, "mode": pick("mode", p.Mode), "remoteDir": pick("remote_dir", p.RemoteDir), "composeFile": pick("compose_file", p.ComposeFile), "services": pick("services", p.Services),
					"domain": pick("domain", p.Domain), "dockerfile": pick("dockerfile", p.Dockerfile), "context": pick("context", p.Context),
					"testImage": pick("test_image", p.TestImage), "testCommand": pick("test_command", p.TestCommand),
					// Keep "Allow host steps": apply() resets it when it's missing from the input.
					"autoDeploy": p.AutoDeploy, "hostSteps": p.HostSteps, "healthUrl": p.HealthURL}
				if a.has("env_set") || a.has("env_unset") {
					env := map[string]string{}
					maps.Copy(env, p.Env)
					maps.Copy(env, envArg(a["env_set"]))
					if list, ok := a["env_unset"].([]any); ok {
						for _, k := range list {
							delete(env, fmt.Sprint(k))
						}
					}
					in["env"] = env
				}
				if a.has("deploy_branches") {
					in["deployBranches"] = a["deploy_branches"]
				}
				if a.has("auto_deploy") {
					in["autoDeploy"] = a.boolean("auto_deploy")
				}
				if a.has("git_token") {
					in["gitToken"] = a.str("git_token")
				}
				return s.call(r, "PUT", "/api/projects/"+p.ID, in)
			}},
		{Name: "set_container_domain", Title: "Set container domain", Write: true,
			Description: "Set or clear the public domain of one container (compose service) in a project, e.g. myapp-api -> myapp-api.example.com. It's shown and linked in the dashboard; the project's server routes it with its own proxy.",
			Schema: obj(map[string]any{
				"project": str("Project name"),
				"service": str("Compose service name, e.g. myapp-api (see get_project / list_containers)"),
				"domain":  str("Domain, or empty to clear it"),
			}, "project", "service"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				p, err := s.projectByName(r, a.str("project"))
				if err != nil {
					return nil, err
				}
				return s.call(r, "PUT", "/api/projects/"+p.ID+"/domains", map[string]any{
					"domains": map[string]string{a.str("service"): a.str("domain")}})
			}},
		{Name: "set_project_notifications", Title: "Set project notifications", Write: true,
			Description: "Choose which events a project notifies (builds, deploys, health) and its message template, overriding the global notification settings. Its own channels are added on the project page; without any it uses the global channels. Only the fields you pass change. Placeholders for template: {{kind}}, {{name}}, {{detail}}, {{title}}, {{body}}.",
			Schema: obj(map[string]any{
				"project":  str("Project name"),
				"events":   map[string]any{"type": "object", "description": "Event kind -> on/off: build_started, deploy_ok, deploy_failed, down, recovered. Kinds left out use the global switch", "additionalProperties": map[string]any{"type": "boolean"}},
				"template": str("Message template for this project; empty = each channel's own"),
			}, "project"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				p, err := s.projectByName(r, a.str("project"))
				if err != nil {
					return nil, err
				}
				n := store.ProjectNotify{Events: s.notes.Settings(p.ID), Template: p.Notify.Template}
				if m, ok := a["events"].(map[string]any); ok {
					n.Events = map[string]bool{}
					for k, v := range m {
						b, _ := v.(bool)
						n.Events[k] = b
					}
				}
				if a.has("template") {
					n.Template = a.str("template")
				}
				return s.call(r, "PUT", "/api/projects/"+p.ID+"/notify", n)
			}},
		{Name: "deploy_project", Title: "Deploy project", Write: true,
			Description: "Start a build (Jenkins-style stages: Checkout → [veronica.yml stages] → Build → Deploy → Health). Optional parameters: branch, commit (exact SHA), env (extra variables for this run). Returns the build; poll get_deployment.",
			Schema: obj(map[string]any{"project": str("Project name"), "branch": str("Branch to build (default: project branch)"), "commit": str("Exact commit SHA to build"),
				"env": map[string]any{"type": "object", "description": "Extra env vars for this run", "additionalProperties": map[string]any{"type": "string"}}}, "project"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				p, err := s.projectByName(r, a.str("project"))
				if err != nil {
					return nil, err
				}
				body := map[string]any{"branch": a.str("branch"), "commit": a.str("commit"), "env": envArg(a["env"])}
				return s.call(r, "POST", "/api/projects/"+p.ID+"/deploy", body)
			}},
		{Name: "get_deployment", Title: "Build status + log", Description: "A build's status, stages (name, status, duration, error) and the tail of its log.",
			Schema: obj(map[string]any{"deployment_id": str("Deployment id"), "log_lines": integer("Log lines to return (default 60, max 400)")}, "deployment_id"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				id, err := a.req("deployment_id")
				if err != nil {
					return nil, err
				}
				return s.call(r, "GET", fmt.Sprintf("/api/deployments/%s/log?tail=%d", url.PathEscape(id), clamp(a.num("log_lines", 60), 1, 400)), nil)
			}},
		{Name: "rollback_project", Title: "Roll back project", Write: true,
			Description: "Roll back. Image projects: pass image (from get_project → images), no rebuild. Compose projects: pass commit (from get_project → commits); resets the checkout and rebuilds.",
			Schema:      obj(map[string]any{"project": str("Project name"), "image": str("Image (image-mode projects)"), "commit": str("Commit SHA (compose-mode projects)")}, "project"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				p, err := s.projectByName(r, a.str("project"))
				if err != nil {
					return nil, err
				}
				return s.call(r, "POST", "/api/projects/"+p.ID+"/rollback", map[string]string{"image": a.str("image"), "commit": a.str("commit")})
			}},

		// ---------------------------------------------------------------- databases
		{Name: "list_databases", Title: "List databases", Description: "Database connections (Postgres/MySQL), their backup schedules and whether S3 is configured.",
			Schema: none, Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "GET", "/api/databases", nil)
			}},
		{Name: "add_database_from_service", Title: "Add service DB", Write: true,
			Description: "Register a Postgres/MySQL service installed by Veronica as a database connection (credentials read automatically, daily backups at 03:00).",
			Schema:      obj(map[string]any{"service": str("Service name")}, "service"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				sv, err := s.serviceByName(r, a.str("service"))
				if err != nil {
					return nil, err
				}
				return s.call(r, "POST", "/api/services/"+sv.ID+"/add-database", nil)
			}},
		{Name: "update_service", Title: "Update service", Write: true,
			Description: "Change a service's domain. Local server: Veronica's Caddy routes it. Other servers: it's the app's public URL; route it with that server's proxy. Templates that use the domain (e.g. n8n) pick it up on the next service_action update.",
			Schema: obj(map[string]any{
				"service": str("Service name"),
				"domain":  str("Domain, or empty to clear it"),
			}, "service"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				sv, err := s.serviceByName(r, a.str("service"))
				if err != nil {
					return nil, err
				}
				return s.call(r, "PUT", "/api/services/"+sv.ID, map[string]any{"domain": a.str("domain")})
			}},
		{Name: "add_database_from_container", Title: "Add container DB", Write: true,
			Description: "Register a running Postgres/MySQL container Veronica didn't install (e.g. an app's own database) as a read-only connection. Credentials are read from the container's environment on its server; daily backups at 03:00.",
			Schema: obj(map[string]any{
				"server":    str("Server name (default: local). See list_servers"),
				"container": str("Container name, e.g. myapp-db"),
				"name":      str("Connection name (default: the container name)"),
				"network":   str("Docker network to reach it on (default: the container's own network)"),
				"database":  str("Database to connect to (default: the container's POSTGRES_DB / MYSQL_DATABASE); one server can hold several"),
			}, "container"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				sid, err := s.serverID(r, a.str("server"))
				if err != nil {
					return nil, err
				}
				return s.call(r, "POST", "/api/databases/from-container", map[string]any{
					"serverId": sid, "container": a.str("container"), "name": a.str("name"), "network": a.str("network"), "database": a.str("database")})
			}},
		{Name: "database_schema", Title: "Database schema", Description: "Tables and views with columns, types, primary keys and row estimates.",
			Schema: obj(map[string]any{"database": str("Connection name")}, "database"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				c, err := s.dbByName(r, a.str("database"))
				if err != nil {
					return nil, err
				}
				return s.call(r, "GET", "/api/databases/"+c.ID+"/schema", nil)
			}},
		{Name: "query_database", Title: "Run SQL",
			Description: "Run one or more SQL statements. Read-only unless write is true (requires the \"make changes\" grant and is audited). Results are trimmed to max_rows per statement.",
			Schema: obj(map[string]any{
				"database": str("Connection name"), "sql": str("SQL; several statements may be separated by ;"),
				"write": boolean("Allow INSERT/UPDATE/DELETE/DDL (default false)"), "max_rows": integer("Rows per result (default 100, max 1000)"),
			}, "database", "sql"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				c, err := s.dbByName(r, a.str("database"))
				if err != nil {
					return nil, err
				}
				write := a.boolean("write")
				if write && !g.CanWrite() {
					return nil, errors.New("this connection is read-only; reconnect with \"Read + make changes\" to write")
				}
				res, err := s.call(r, "POST", "/api/databases/"+c.ID+"/query", map[string]any{"sql": a.str("sql"), "write": write})
				if err != nil {
					return nil, err
				}
				return trimQuery(res, clamp(a.num("max_rows", 100), 1, 1000)), nil
			}},
		{Name: "backup_database", Title: "Back up database", Write: true, Description: "Start a backup (pg_dump/mysqldump → S3, or local if S3 isn't set). Check list_backups.",
			Schema: obj(map[string]any{"database": str("Connection name")}, "database"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				c, err := s.dbByName(r, a.str("database"))
				if err != nil {
					return nil, err
				}
				return s.call(r, "POST", "/api/databases/"+c.ID+"/backup", nil)
			}},
		{Name: "list_backups", Title: "List backups", Description: "Recent backups of a database with status, location and size.",
			Schema: obj(map[string]any{"database": str("Connection name")}, "database"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				c, err := s.dbByName(r, a.str("database"))
				if err != nil {
					return nil, err
				}
				return s.call(r, "GET", "/api/databases/"+c.ID+"/backups", nil)
			}},

		// ---------------------------------------------------------------- vercel
		{Name: "vercel_list_projects", Title: "Vercel projects", Description: "Vercel projects with framework, repo and production URL.",
			Schema: none, Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "GET", "/api/vercel/projects", nil)
			}},
		{Name: "vercel_list_deployments", Title: "Vercel deployments", Description: "Recent deployments of a Vercel project (state, target, commit).",
			Schema: obj(map[string]any{"project_id": str("Vercel project id (prj_…) from vercel_list_projects")}, "project_id"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "GET", "/api/vercel/projects/"+url.PathEscape(a.str("project_id"))+"/deployments", nil)
			}},
		{Name: "vercel_build_logs", Title: "Vercel build logs", Description: "Build log lines of a Vercel deployment.",
			Schema: obj(map[string]any{"deployment_id": str("Deployment id (dpl_…)"), "tail": integer("Lines (default 150, max 600)")}, "deployment_id"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				res, err := s.call(r, "GET", "/api/vercel/deployments/"+url.PathEscape(a.str("deployment_id"))+"/events", nil)
				if err != nil {
					return nil, err
				}
				var lines []string
				if list, ok := res.([]any); ok {
					for _, e := range list {
						if m, ok := e.(map[string]any); ok {
							lines = append(lines, fmt.Sprint(m["text"]))
						}
					}
				}
				return tailString(strings.Join(lines, "\n"), clamp(a.num("tail", 150), 1, 600)), nil
			}},
		{Name: "vercel_redeploy", Title: "Vercel redeploy", Write: true, Description: "Rebuild an existing Vercel deployment (counts as a build).",
			Schema: obj(map[string]any{"deployment_id": str("Deployment to rebuild"), "project_name": str("Vercel project name"), "production": boolean("Target production (default true)")}, "deployment_id", "project_name"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				prod := !a.has("production") || a.boolean("production")
				return s.call(r, "POST", "/api/vercel/deployments/"+url.PathEscape(a.str("deployment_id"))+"/redeploy", map[string]any{"name": a.str("project_name"), "production": prod})
			}},
		{Name: "vercel_rollback", Title: "Vercel rollback", Write: true, Description: "Point production traffic at a previous production deployment (instant, no rebuild).",
			Schema: obj(map[string]any{"project_id": str("Vercel project id"), "deployment_id": str("Previous production deployment id")}, "project_id", "deployment_id"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "POST", "/api/vercel/projects/"+url.PathEscape(a.str("project_id"))+"/rollback/"+url.PathEscape(a.str("deployment_id")), nil)
			}},
		{Name: "vercel_promote", Title: "Vercel promote", Write: true, Description: "Promote a (preview) deployment to production without rebuilding.",
			Schema: obj(map[string]any{"project_id": str("Vercel project id"), "deployment_id": str("Deployment id")}, "project_id", "deployment_id"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "POST", "/api/vercel/projects/"+url.PathEscape(a.str("project_id"))+"/promote/"+url.PathEscape(a.str("deployment_id")), nil)
			}},
		{Name: "vercel_pause_project", Title: "Vercel pause", Write: true, Description: "Pause a Vercel project: it stops serving until unpaused. Nothing is deleted.",
			Schema: obj(map[string]any{"project_id": str("Vercel project id")}, "project_id"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "POST", "/api/vercel/projects/"+url.PathEscape(a.str("project_id"))+"/pause", nil)
			}},
		{Name: "vercel_unpause_project", Title: "Vercel resume", Write: true, Description: "Resume a paused Vercel project.",
			Schema: obj(map[string]any{"project_id": str("Vercel project id")}, "project_id"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "POST", "/api/vercel/projects/"+url.PathEscape(a.str("project_id"))+"/unpause", nil)
			}},
		{Name: "vercel_cancel_deployment", Title: "Vercel cancel", Write: true, Description: "Cancel a Vercel deployment that is still queued or building.",
			Schema: obj(map[string]any{"deployment_id": str("Deployment id")}, "deployment_id"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "POST", "/api/vercel/deployments/"+url.PathEscape(a.str("deployment_id"))+"/cancel", nil)
			}},
		{Name: "vercel_migration_plan", Title: "Vercel → VPS plan", Description: "What moving a Vercel project to a VPS involves: framework, repo, build settings, suggested preset and port, domains, env var names (and which are sensitive, so must be typed in), and warnings. Read-only.",
			Schema: obj(map[string]any{"project_id": str("Vercel project id")}, "project_id"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "GET", "/api/vercel/projects/"+url.PathEscape(a.str("project_id"))+"/migration", nil)
			}},
		{Name: "vercel_migrate", Title: "Vercel → VPS", Write: true,
			Description: "Create a Veronica project from a Vercel project (image mode). Env values are copied server-side from Vercel; pass env only for sensitive vars Vercel won't return (prefer the dashboard for secrets). Then call deploy_project. Doesn't touch Vercel: pause it with vercel_pause_project after DNS points at the VPS.",
			Schema: obj(map[string]any{
				"project_id":    str("Vercel project id"),
				"name":          str("Veronica project name (default: from the Vercel name)"),
				"server":        str("Server name (default: local, where Veronica's Caddy routes the domain)"),
				"preset":        enum("Dockerfile to generate if the repo has none (default: from the framework)", "nextjs", "static", "node"),
				"port":          integer("Port the app listens on (default: from the preset)"),
				"domain":        str("Domain to route to it (local server only)"),
				"branch":        str("Branch (default: Vercel's production branch)"),
				"build_command": str("Build command (default: Vercel's, else npm run build)"),
				"output_dir":    str("Static preset: build output folder"),
				"env":           map[string]any{"type": "object", "description": "Values for sensitive vars, or overrides", "additionalProperties": map[string]any{"type": "string"}},
			}, "project_id"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				sid, err := s.serverID(r, a.str("server"))
				if err != nil {
					return nil, err
				}
				return s.call(r, "POST", "/api/vercel/projects/"+url.PathEscape(a.str("project_id"))+"/migrate", map[string]any{
					"name": a.str("name"), "serverId": sid, "preset": a.str("preset"), "port": a.num("port", 0), "domain": a.str("domain"),
					"branch": a.str("branch"), "buildCommand": a.str("build_command"), "outputDir": a.str("output_dir"), "env": envArg(a["env"])})
			}},

		// ---------------------------------------------------------------- render
		{Name: "render_list_services", Title: "Render services", Description: "Render.com services (web services, static sites, workers, cron jobs) with type, repo, URL and whether suspended.",
			Schema: obj(map[string]any{}),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "GET", "/api/render/services", nil)
			}},
		{Name: "render_list_deploys", Title: "Render deploys", Description: "Recent deploys of a Render service (status, commit, trigger).",
			Schema: obj(map[string]any{"service_id": str("Render service id (srv-...)")}, "service_id"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "GET", "/api/render/services/"+url.PathEscape(a.str("service_id"))+"/deploys", nil)
			}},
		{Name: "render_service_action", Title: "Render action", Write: true,
			Description: "deploy (new deploy of the branch head), suspend, resume, or rollback (to deploy_id).",
			Schema: obj(map[string]any{
				"service_id": str("Render service id (srv-...)"),
				"action":     enum("What to do", "deploy", "suspend", "resume", "rollback"),
				"deploy_id":  str("rollback only: the deploy to go back to (dep-...)"),
			}, "service_id", "action"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				base := "/api/render/services/" + url.PathEscape(a.str("service_id"))
				switch a.str("action") {
				case "deploy", "suspend", "resume":
					return s.call(r, "POST", base+"/"+a.str("action"), nil)
				case "rollback":
					if a.str("deploy_id") == "" {
						return nil, errors.New("rollback needs deploy_id (see render_list_deploys)")
					}
					return s.call(r, "POST", base+"/rollback/"+url.PathEscape(a.str("deploy_id")), nil)
				}
				return nil, errors.New("action must be deploy, suspend, resume or rollback")
			}},

		// ---------------------------------------------------------------- storage bucket
		{Name: "storage_list", Title: "List storage", Description: "Browse the storage bucket (Settings → Storage): files and sub-folders directly under a folder. Returns next when there are more; pass it back as after.",
			Schema: obj(map[string]any{
				"prefix": str("Folder to list, ending in / (empty = bucket root)"),
				"after":  str("Page token from a previous result's next"),
			}), Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				q := url.Values{"prefix": {a.str("prefix")}, "after": {a.str("after")}}
				return s.call(r, "GET", "/api/storage?"+q.Encode(), nil)
			}},
		{Name: "storage_read", Title: "Read storage file", Description: "Read a text file from the storage bucket (UTF-8, up to 1 MB).",
			Schema: obj(map[string]any{"key": str("Object key, e.g. images/readme.md")}, "key"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "GET", "/api/storage/text?"+url.Values{"key": {a.str("key")}}.Encode(), nil)
			}},
		{Name: "storage_write", Title: "Write storage file", Write: true,
			Description: "Create or overwrite a text file in the storage bucket. To make an empty folder, use a key ending in / with empty content.",
			Schema: obj(map[string]any{
				"key":     str("Object key"),
				"content": str("Full new file content"),
			}, "key", "content"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				key := a.str("key")
				if strings.HasSuffix(key, "/") {
					if a.str("content") != "" {
						return nil, errors.New("a folder key (ending /) must have empty content")
					}
					return s.call(r, "PUT", "/api/storage/object?"+url.Values{"key": {key}}.Encode(), nil)
				}
				return s.call(r, "PUT", "/api/storage/text?"+url.Values{"key": {key}}.Encode(), map[string]any{"content": a.str("content")})
			}},
		{Name: "storage_size", Title: "Storage folder size", Description: "Total bytes and file count under a storage folder (slow on big folders).",
			Schema: obj(map[string]any{"prefix": str("Folder ending in /")}, "prefix"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "GET", "/api/storage/size?"+url.Values{"prefix": {a.str("prefix")}}.Encode(), nil)
			}},
		{Name: "storage_share", Title: "Share storage file", Write: true,
			Description: "Make a download link for a file. kind veronica (default): hosted by Veronica, expires_seconds 0 = never expires, revocable in the dashboard. kind s3: direct bucket link, 1 second to 7 days, cannot be revoked.",
			Schema: obj(map[string]any{
				"key":             str("File key"),
				"expires_seconds": integer("Seconds until the link stops working; 0 = never (veronica links only)"),
				"kind":            enum("Link type", "veronica", "s3"),
			}, "key"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				kind := a.str("kind")
				if kind == "" {
					kind = "veronica"
				}
				return s.call(r, "POST", "/api/storage/shares", map[string]any{"key": a.str("key"), "seconds": a.num("expires_seconds", 0), "kind": kind})
			}},
		{Name: "storage_move", Title: "Rename storage file", Write: true,
			Description: "Rename or move a file, or a whole folder (both keys end in /). Refuses to overwrite.",
			Schema: obj(map[string]any{
				"from": str("Current key (or folder ending in /)"),
				"to":   str("New key (or folder ending in /)"),
			}, "from", "to"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "POST", "/api/storage/move", map[string]any{"from": a.str("from"), "to": a.str("to")})
			}},
		{Name: "storage_delete", Title: "Delete storage file", Write: true, Destructive: true,
			Description: "Delete a file, or a folder and everything under it (key ending in /). Cannot be undone.",
			Schema:      obj(map[string]any{"key": str("Object key, or folder ending in /")}, "key"),
			Run: func(r *http.Request, g oauth.Grant, a args) (any, error) {
				return s.call(r, "DELETE", "/api/storage/object?"+url.Values{"key": {a.str("key")}}.Encode(), nil)
			}},
	}
	// vercel_*, render_* and storage_* tools take an optional `account`.
	for i := range tools {
		t := &tools[i]
		if !strings.HasPrefix(t.Name, "vercel_") && !strings.HasPrefix(t.Name, "render_") && !strings.HasPrefix(t.Name, "storage_") {
			continue
		}
		props := map[string]any{}
		for k, v := range t.Schema["properties"].(map[string]any) {
			props[k] = v
		}
		props["account"] = str("Account name or id (see list_accounts). Default: the first one")
		sch := map[string]any{}
		for k, v := range t.Schema {
			sch[k] = v
		}
		sch["properties"] = props
		t.Schema = sch
	}
	return tools
}

func projectProps(withName bool) map[string]any {
	p := map[string]any{
		"repo_url":        str("https:// git URL (image mode; optional for compose mode, needed only for tests)"),
		"branch":          str("Branch to deploy (default main)"),
		"port":            integer("Port the app listens on inside the container (needed for a domain)"),
		"domain":          str("Public domain; DNS must point at this server"),
		"dockerfile":      str("Dockerfile path (default Dockerfile)"),
		"context":         str("Build context (default .)"),
		"test_image":      str("Image for tests, e.g. golang:1.24 or node:22"),
		"test_command":    str("Test command, e.g. go test ./...; empty skips tests"),
		"auto_deploy":     boolean("Deploy on GitHub push (default true)"),
		"git_token":       str("Read-only GitHub token for private repos"),
		"env":             map[string]any{"type": "object", "description": "Environment variables (image mode)", "additionalProperties": map[string]any{"type": "string"}},
		"server":          str("Server name (default: local). Compose mode needs a remote server"),
		"mode":            enum("image (default) or compose", "image", "compose"),
		"remote_dir":      str("Compose mode: absolute path of the app's git checkout on the server"),
		"compose_file":    str("Compose mode: compose file inside remote_dir (default docker-compose.yml)"),
		"deploy_branches": map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Branches people with Deploy access may ship; empty = only branch"},
		"services":        str("Compose mode: optional space-separated services to rebuild"),
	}
	if withName {
		p["name"] = str("Project name: 3–32 lowercase letters, digits, dashes")
	}
	return p
}

func envArg(v any) map[string]string {
	out := map[string]string{}
	if m, ok := v.(map[string]any); ok {
		for k, val := range m {
			out[k] = fmt.Sprint(val)
		}
	}
	return out
}

func clamp(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// trimQuery keeps tool output small: max rows per result, long cells cut.
func trimQuery(res any, maxRows int) any {
	b, _ := json.Marshal(res)
	var q struct {
		OK      bool              `json:"ok"`
		Results []json.RawMessage `json:"results"`
		Notices []string          `json:"notices"`
		Error   json.RawMessage   `json:"error"`
		Ms      int               `json:"ms"`
	}
	if json.Unmarshal(b, &q) != nil {
		return res
	}
	out := map[string]any{"ok": q.OK, "ms": q.Ms}
	if len(q.Notices) > 0 {
		out["notices"] = q.Notices
	}
	if len(q.Error) > 0 && string(q.Error) != "null" {
		out["error"] = q.Error
	}
	var results []any
	for _, raw := range q.Results {
		var r map[string]any
		if json.Unmarshal(raw, &r) != nil {
			continue
		}
		if rows, ok := r["rows"].([]any); ok {
			if len(rows) > maxRows {
				r["rows"] = rows[:maxRows]
				r["note"] = fmt.Sprintf("showing %d of %d rows; add LIMIT/WHERE or raise max_rows", maxRows, len(rows))
			}
			for _, row := range r["rows"].([]any) {
				if cells, ok := row.([]any); ok {
					for i, c := range cells {
						if s, ok := c.(string); ok && len(s) > 500 {
							cells[i] = s[:500] + "…"
						}
					}
				}
			}
			// columns as "name type" pairs read better for a model
			if cols, ok := r["columns"].([]any); ok {
				names := make([]string, 0, len(cols))
				for _, c := range cols {
					if m, ok := c.(map[string]any); ok {
						names = append(names, fmt.Sprintf("%v (%v)", m["name"], m["type"]))
					}
				}
				r["columns"] = names
			}
		}
		results = append(results, r)
	}
	out["results"] = results
	return out
}

// serverID resolves a server name ("" / "local" = this machine).
func (s *Server) serverID(r *http.Request, name string) (string, error) {
	if name == "" || name == "local" {
		return "", nil
	}
	for _, sv := range s.serversFor(r) {
		if sv.Name == name || sv.ID == name {
			return sv.ID, nil
		}
	}
	return "", fmt.Errorf("no server named %q (use list_servers)", name)
}

// trimContainers drops noisy label lists from container listings.
func trimContainers(res any) any {
	list, ok := res.([]any)
	if !ok {
		return res
	}
	for _, c := range list {
		if m, ok := c.(map[string]any); ok {
			delete(m, "labels")
		}
	}
	return list
}
