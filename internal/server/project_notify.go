package server

import (
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/OmkarLande/veronica/internal/store"
)

// projectNotifyKinds are the events that belong to a project and can be set per project.
var projectNotifyKinds = []string{"build_started", "deploy_ok", "deploy_failed", "down", "recovered"}

// setProjectNotify replaces a project's notification settings. An empty body goes back
// to the global settings.
func (s *Server) setProjectNotify(w http.ResponseWriter, r *http.Request) {
	var in store.ProjectNotify
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.checkProjectNotify(&in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	id := r.PathValue("id")
	var name string
	if err := s.store.UpdateProject(id, func(p *store.Project) { p.Notify = in; name = p.Name }); err != nil {
		writeErr(w, http.StatusNotFound, "project not found")
		return
	}
	s.record(r, "project.notify", name, fmt.Sprintf("channels=%d events=%d template=%v", len(in.Channels), len(in.Events), in.Template != ""))
	p, _ := s.store.Project(id)
	writeJSON(w, view(p))
}

// checkProjectNotify validates and normalizes in: known notification channels only (by id or name),
// project event kinds only, and a template of at most 2000 characters.
func (s *Server) checkProjectNotify(in *store.ProjectNotify) error {
	var chans []string
	for _, c := range in.Channels { // id or name; stored as id
		a, ok := s.store.ResolveAccount("notify", strings.TrimSpace(c))
		if strings.TrimSpace(c) == "" || !ok {
			return fmt.Errorf("unknown notification channel %q", c)
		}
		if !slices.Contains(chans, a.ID) {
			chans = append(chans, a.ID)
		}
	}
	in.Channels = chans
	for k := range in.Events {
		if !slices.Contains(projectNotifyKinds, k) {
			return fmt.Errorf("event %q can't be set per project (allowed: %s)", k, strings.Join(projectNotifyKinds, ", "))
		}
	}
	if len(in.Events) == 0 {
		in.Events = nil
	}
	if in.Template = strings.TrimSpace(in.Template); len(in.Template) > 2000 {
		return errors.New("template: at most 2000 characters")
	}
	return nil
}
