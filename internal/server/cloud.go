package server

import (
	"errors"
	"fmt"
	"net/http"
	"path"
	"regexp"
	"sort"
	"strings"

	"github.com/OmkarLande/veronica/internal/pipeline"
	"github.com/OmkarLande/veronica/internal/render"
	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/internal/team"
	"github.com/OmkarLande/veronica/internal/templates"
	"github.com/OmkarLande/veronica/internal/vercel"
)

var slugBadRe = regexp.MustCompile(`[^a-z0-9-]+`)

// Vercel controls, the Vercel -> VPS migration, and Render.
func (s *Server) registerCloud(api *apiMux) {
	api.route("POST /api/vercel/projects/{pid}/pause", need(team.InfraManage, global), s.vercelPause)
	api.route("POST /api/vercel/projects/{pid}/unpause", need(team.InfraManage, global), s.vercelPause)
	api.route("POST /api/vercel/deployments/{did}/cancel", need(team.InfraManage, global), s.vercelCancel)
	api.route("DELETE /api/vercel/projects/{pid}", need(team.InfraManage, global), s.vercelDelete) // dashboard only: no MCP tool on purpose
	api.route("GET /api/vercel/projects/{pid}/migration", need(team.InfraManage, global), s.vercelMigrationPlan)
	api.route("POST /api/vercel/projects/{pid}/migrate", need(team.InfraManage, global), s.vercelMigrate)

	api.route("GET /api/render/services", need(team.InfraManage, global), s.renderServices)
	api.route("GET /api/render/services/{id}/deploys", need(team.InfraManage, global), s.renderDeploys)
	api.route("POST /api/render/services/{id}/deploy", need(team.InfraManage, global), s.renderAction)
	api.route("POST /api/render/services/{id}/suspend", need(team.InfraManage, global), s.renderAction)
	api.route("POST /api/render/services/{id}/resume", need(team.InfraManage, global), s.renderAction)
	api.route("POST /api/render/services/{id}/rollback/{did}", need(team.InfraManage, global), s.renderAction)
	api.route("DELETE /api/render/services/{id}", need(team.InfraManage, global), s.renderDelete) // dashboard only: no MCP tool on purpose
}

// ---------- vercel controls ----------

func (s *Server) vercelPause(w http.ResponseWriter, r *http.Request) {
	pid := r.PathValue("pid")
	if !vercelID.MatchString(pid) {
		writeErr(w, http.StatusBadRequest, "bad project id")
		return
	}
	resume := strings.HasSuffix(r.URL.Path, "/unpause")
	var err error
	if resume {
		err = s.vercelClient(r).Unpause(r.Context(), pid)
	} else {
		err = s.vercelClient(r).Pause(r.Context(), pid)
	}
	if err != nil {
		s.vercelErr(w, err)
		return
	}
	action := "vercel.pause"
	if resume {
		action = "vercel.unpause"
	}
	s.record(r, action, pid, "")
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) vercelCancel(w http.ResponseWriter, r *http.Request) {
	did := r.PathValue("did")
	if !vercelID.MatchString(did) {
		writeErr(w, http.StatusBadRequest, "bad deployment id")
		return
	}
	if err := s.vercelClient(r).Cancel(r.Context(), did); err != nil {
		s.vercelErr(w, err)
		return
	}
	s.record(r, "vercel.cancel", did, "")
	writeJSON(w, map[string]bool{"ok": true})
}

// vercelDelete permanently deletes a Vercel project. The caller must send the
// project's exact name, checked here against Vercel, so a stray request (or a
// confirm dialog clicked through) can't delete the wrong one.
func (s *Server) vercelDelete(w http.ResponseWriter, r *http.Request) {
	pid := r.PathValue("pid")
	if !vercelID.MatchString(pid) {
		writeErr(w, http.StatusBadRequest, "bad project id")
		return
	}
	var in struct {
		ConfirmName string `json:"confirmName"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	vc := s.vercelClient(r)
	d, err := vc.Project(r.Context(), pid)
	if err != nil {
		s.vercelErr(w, err)
		return
	}
	if in.ConfirmName == "" || in.ConfirmName != d.Name {
		writeErr(w, http.StatusBadRequest, "type the project's exact name to delete it")
		return
	}
	if err := vc.Delete(r.Context(), pid); err != nil {
		s.vercelErr(w, err)
		return
	}
	s.record(r, "vercel.delete", d.Name, pid)
	writeJSON(w, map[string]bool{"ok": true})
}

// ---------- vercel -> VPS migration ----------

type migrationEnv struct {
	Key      string   `json:"key"`
	Targets  []string `json:"targets"`
	Readable bool     `json:"readable"` // false: Vercel won't return the value (sensitive); type it in
	Public   bool     `json:"public"`   // baked in at build time (NEXT_PUBLIC_*, VITE_*, ...)
}

type migrationPlan struct {
	vercel.ProjectDetail
	Name     string         `json:"suggestedName"`
	RepoURL  string         `json:"repoUrl"`
	Branch   string         `json:"branch"`
	Preset   string         `json:"preset"`
	Port     int            `json:"port"`
	Output   string         `json:"output"`
	Domains  []string       `json:"domains"`
	Env      []migrationEnv `json:"env"`
	Missing  []string       `json:"missingEnv"` // production vars without a readable value
	Warnings []string       `json:"warnings"`
}

func (s *Server) buildMigrationPlan(r *http.Request, pid string) (migrationPlan, []vercel.EnvVar, error) {
	vc := s.vercelClient(r)
	d, err := vc.Project(r.Context(), pid)
	if err != nil {
		return migrationPlan{}, nil, err
	}
	envs, err := vc.Env(r.Context(), pid)
	if err != nil {
		return migrationPlan{}, nil, err
	}
	doms, err := vc.Domains(r.Context(), pid)
	if err != nil {
		return migrationPlan{}, nil, err
	}
	p := migrationPlan{ProjectDetail: d, Domains: doms, Env: []migrationEnv{}, Missing: []string{}, Warnings: []string{}}
	p.Name = slugName(d.Name)
	p.Branch = first(d.ProductionBranch, "main")
	var note string
	p.Preset, p.Port, p.Output, note = pipeline.PresetFor(d.Framework)
	if d.OutputDirectory != "" && p.Preset == "static" {
		p.Output = d.OutputDirectory
	}
	if note != "" {
		p.Warnings = append(p.Warnings, note)
	}
	if d.RepoType == "github" && d.Repo != "" {
		p.RepoURL = "https://github.com/" + d.Repo
	} else {
		p.Warnings = append(p.Warnings, "Only GitHub-linked projects can be migrated (this one is "+first(d.RepoType, "not linked to git")+").")
	}
	for _, e := range envs {
		if !e.ForTarget("production") {
			continue
		}
		p.Env = append(p.Env, migrationEnv{Key: e.Key, Targets: e.Targets, Readable: e.Readable,
			Public: len(pipeline.PublicBuildArgs(map[string]string{e.Key: ""})) == 1})
		if !e.Readable {
			p.Missing = append(p.Missing, e.Key)
		}
	}
	if len(p.Missing) > 0 {
		p.Warnings = append(p.Warnings, fmt.Sprintf("%d variable(s) are marked sensitive on Vercel, which never returns their values: fill them in below.", len(p.Missing)))
	}
	if v := strings.TrimSuffix(d.NodeVersion, ".x"); v != "" && v != "22" {
		p.Warnings = append(p.Warnings, "Vercel builds this with Node "+d.NodeVersion+"; Veronica's presets use Node 22.")
	}
	p.Warnings = append(p.Warnings,
		"Vercel-only features don't carry over: serverless/edge functions run under a normal server, and Vercel Cron, KV/Blob/Postgres storage and VERCEL_* variables don't exist on a VPS.",
		"After the first deploy works, point the domain's DNS at the VPS, then pause the Vercel project.")
	return p, envs, nil
}

func (s *Server) vercelMigrationPlan(w http.ResponseWriter, r *http.Request) {
	pid := r.PathValue("pid")
	if !vercelID.MatchString(pid) {
		writeErr(w, http.StatusBadRequest, "bad project id")
		return
	}
	p, _, err := s.buildMigrationPlan(r, pid)
	if err != nil {
		s.vercelErr(w, err)
		return
	}
	writeJSON(w, p)
}

// vercelMigrate creates an image-mode Veronica project from a Vercel project.
// Env values are copied server-side straight from Vercel; only values Vercel
// won't return (sensitive) come from the request.
func (s *Server) vercelMigrate(w http.ResponseWriter, r *http.Request) {
	pid := r.PathValue("pid")
	if !vercelID.MatchString(pid) {
		writeErr(w, http.StatusBadRequest, "bad project id")
		return
	}
	var in struct {
		Name         string            `json:"name"`
		ServerID     string            `json:"serverId"`
		Preset       string            `json:"preset"`
		Port         int               `json:"port"`
		Domain       string            `json:"domain"`
		Branch       string            `json:"branch"`
		BuildCommand string            `json:"buildCommand"`
		OutputDir    string            `json:"outputDir"`
		Env          map[string]string `json:"env"` // values for vars Vercel won't return, or overrides
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	plan, envs, err := s.buildMigrationPlan(r, pid)
	if err != nil {
		s.vercelErr(w, err)
		return
	}
	if plan.RepoURL == "" {
		writeErr(w, http.StatusBadRequest, "only GitHub-linked Vercel projects can be migrated")
		return
	}
	in.BuildCommand = strings.TrimSpace(first(in.BuildCommand, plan.BuildCommand))
	in.OutputDir = strings.Trim(strings.TrimSpace(first(in.OutputDir, plan.Output)), "/")
	if in.Preset == "" {
		in.Preset = plan.Preset
	}
	if in.Preset != "static" {
		in.OutputDir = ""
	} else if in.OutputDir == "" {
		in.OutputDir = "."
	}
	if err := pipeline.ValidatePreset(in.Preset, in.BuildCommand, in.OutputDir); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if in.Port == 0 {
		in.Port = plan.Port
	}
	env := map[string]string{}
	for _, e := range envs {
		if e.Readable && e.ForTarget("production") {
			env[e.Key] = e.Value
		}
	}
	for k, v := range in.Env {
		if !templates.ValidEnvKey(k) {
			writeErr(w, http.StatusBadRequest, fmt.Sprintf("invalid env var name %q", k))
			return
		}
		if v != "" {
			env[k] = v
		}
	}
	missing := []string{}
	for _, k := range plan.Missing {
		if env[k] == "" {
			missing = append(missing, k)
		}
	}
	root := strings.Trim(plan.RootDirectory, "/")
	pin := projectInput{
		Name: first(in.Name, plan.Name), RepoURL: plan.RepoURL, Branch: first(in.Branch, plan.Branch),
		Context: first(root, "."), Dockerfile: path.Join(root, "Dockerfile"),
		Port: in.Port, Domain: in.Domain, ServerID: in.ServerID, Mode: "image", Env: env,
	}
	p, code, err := s.newProject(r, pin, func(p *store.Project) {
		p.Preset, p.BuildCmd, p.OutputDir = in.Preset, in.BuildCommand, in.OutputDir
	})
	if err != nil {
		writeErr(w, code, err.Error())
		return
	}
	s.record(r, "vercel.migrate", p.Name, fmt.Sprintf("from Vercel %s, preset %s, %d env vars copied", plan.ProjectDetail.Name, first(p.Preset, "repo Dockerfile"), len(env)))
	sort.Strings(missing)
	writeJSON(w, map[string]any{"project": s.view(p), "copiedEnv": len(env), "missingEnv": missing})
}

func slugName(name string) string {
	s := strings.Trim(slugBadRe.ReplaceAllString(strings.ToLower(name), "-"), "-")
	if len(s) > 32 {
		s = strings.Trim(s[:32], "-")
	}
	if !nameRe.MatchString(s) {
		return ""
	}
	return s
}

func first(v ...string) string {
	for _, s := range v {
		if s != "" {
			return s
		}
	}
	return ""
}

// ---------- render ----------

func (s *Server) renderErr(w http.ResponseWriter, err error) {
	code := http.StatusBadGateway
	if errors.Is(err, render.ErrNoToken) {
		code = http.StatusPreconditionFailed
	}
	writeErr(w, code, err.Error())
}

func (s *Server) renderServices(w http.ResponseWriter, r *http.Request) {
	ss, err := s.renderClient(r).Services(r.Context())
	if err != nil {
		s.renderErr(w, err)
		return
	}
	writeJSON(w, ss)
}

func (s *Server) renderDeploys(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !vercelID.MatchString(id) {
		writeErr(w, http.StatusBadRequest, "bad service id")
		return
	}
	ds, err := s.renderClient(r).Deploys(r.Context(), id, 20)
	if err != nil {
		s.renderErr(w, err)
		return
	}
	writeJSON(w, ds)
}

// renderDelete permanently deletes a Render service; like vercelDelete, the exact
// name must be sent and is checked against Render first.
func (s *Server) renderDelete(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !vercelID.MatchString(id) {
		writeErr(w, http.StatusBadRequest, "bad service id")
		return
	}
	var in struct {
		ConfirmName string `json:"confirmName"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	rc := s.renderClient(r)
	name, err := rc.ServiceName(r.Context(), id)
	if err != nil {
		s.renderErr(w, err)
		return
	}
	if in.ConfirmName == "" || in.ConfirmName != name {
		writeErr(w, http.StatusBadRequest, "type the service's exact name to delete it")
		return
	}
	if err := rc.Delete(r.Context(), id); err != nil {
		s.renderErr(w, err)
		return
	}
	s.record(r, "render.delete", name, id)
	writeJSON(w, map[string]bool{"ok": true})
}

// renderAction handles deploy, suspend, resume and rollback/{did}.
func (s *Server) renderAction(w http.ResponseWriter, r *http.Request) {
	id, did := r.PathValue("id"), r.PathValue("did")
	if !vercelID.MatchString(id) || (did != "" && !vercelID.MatchString(did)) {
		writeErr(w, http.StatusBadRequest, "bad id")
		return
	}
	rc := s.renderClient(r)
	var err error
	var action, detail string
	switch {
	case did != "":
		action, detail, err = "render.rollback", did, rc.Rollback(r.Context(), id, did)
	case strings.HasSuffix(r.URL.Path, "/deploy"):
		action = "render.deploy"
		detail, err = rc.Deploy(r.Context(), id)
	case strings.HasSuffix(r.URL.Path, "/suspend"):
		action, err = "render.suspend", rc.Suspend(r.Context(), id)
	default:
		action, err = "render.resume", rc.Resume(r.Context(), id)
	}
	if err != nil {
		s.renderErr(w, err)
		return
	}
	s.record(r, action, id, detail)
	writeJSON(w, map[string]any{"ok": true, "id": detail})
}
