package server

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/OmkarLande/veronica/internal/netguard"
	"github.com/OmkarLande/veronica/internal/notify"
	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/internal/team"
)

// Notification channels and event switches, for one project or global. The same handlers
// serve both: a global route has no {id}, so the project ID is empty.

func (s *Server) registerNotifications(api *apiMux) {
	for prefix, ru := range map[string]rule{
		"/api/projects/{id}/channels": need(team.ProjectEdit, byProject),
		"/api/notifications/channels": need(team.InfraManage, global),
	} {
		api.route("GET "+prefix, ru, s.channelList)
		api.route("POST "+prefix, ru, s.channelSave)
		api.route("PUT "+prefix+"/{cid}", ru, s.channelSave)
		api.route("DELETE "+prefix+"/{cid}", ru, s.channelDelete)
		api.route("POST "+prefix+"/{cid}/test", ru, s.channelTest)
	}
	api.route("PUT /api/projects/{id}/notify", need(team.ProjectEdit, byProject), s.setProjectNotify)
	api.route("GET /api/notifications/settings", need(team.InfraManage, global), s.notifySettings)
	api.route("PUT /api/notifications/settings", need(team.InfraManage, global), s.setNotifySettings)
}

// channelView never carries the address or secret, only that they are set.
type channelView struct {
	notify.Channel
	HasEndpoint bool `json:"hasEndpoint"`
	HasSecret   bool `json:"hasSecret"`
}

func viewChannel(c notify.Channel) channelView {
	return channelView{c, c.Endpoint != "", c.Secret != ""}
}

func (s *Server) channelList(w http.ResponseWriter, r *http.Request) {
	out := []channelView{}
	for _, c := range s.notes.Channels(r.PathValue("id")) {
		out = append(out, viewChannel(c))
	}
	writeJSON(w, out)
}

type channelIn struct {
	Name     string  `json:"name"`
	Type     string  `json:"type"`
	Endpoint *string `json:"endpoint"` // nil = keep
	Secret   *string `json:"secret"`   // nil = keep
	Username string  `json:"username"`
	Sender   string  `json:"sender"`
	Target   string  `json:"target"`
	Template string  `json:"template"`
}

// apply validates in and returns old with the changes.
func (in channelIn) apply(ctx context.Context, old notify.Channel) (notify.Channel, error) {
	c := old
	c.Name, c.Type, c.Template = strings.TrimSpace(in.Name), in.Type, strings.TrimSpace(in.Template)
	c.Username, c.Sender, c.Target = strings.TrimSpace(in.Username), strings.TrimSpace(in.Sender), strings.TrimSpace(in.Target)
	if c.Name == "" || len(c.Name) > 40 {
		return c, errors.New("name: 1–40 characters")
	}
	if len(c.Template) > 2000 {
		return c, errors.New("template: at most 2000 characters")
	}
	if c.Type != old.Type {
		c.Endpoint, c.Secret = "", ""
	}
	if in.Endpoint != nil {
		if c.Endpoint = strings.TrimSpace(*in.Endpoint); c.Endpoint != old.Endpoint {
			// The saved secret must not follow to a new address: whoever changes the
			// address may not be the person who knows the secret.
			if c.Secret != "" && in.Secret == nil {
				return c, errors.New("enter the secret again: it isn't sent to a new address by itself")
			}
		}
	}
	if in.Secret != nil {
		c.Secret = strings.TrimSpace(*in.Secret)
	}
	switch c.Type {
	case "webhook", "discord":
		c.Username, c.Sender, c.Target = "", "", ""
		if c.Type == "discord" {
			c.Secret = ""
		}
		if !strings.HasPrefix(c.Endpoint, "https://") && !strings.HasPrefix(c.Endpoint, "http://") {
			return c, errors.New("webhook URL must start with https://")
		}
		return c, netguard.CheckURL(ctx, c.Endpoint, c.Scope())
	case "telegram":
		c.Endpoint, c.Username, c.Sender = "", "", ""
		if c.Secret == "" || c.Target == "" {
			return c, errors.New("telegram needs a bot token and a chat id")
		}
		return c, nil
	case "email":
		host, _, err := net.SplitHostPort(c.Endpoint)
		if err != nil || !strings.Contains(c.Target, "@") || !strings.Contains(c.Sender, "@") || strings.ContainsAny(c.Target+c.Sender, "\r\n") {
			return c, errors.New("email needs an SMTP server (host:port), a sender and a recipient address")
		}
		return c, netguard.CheckHost(ctx, host, c.Scope())
	}
	return c, errors.New("type must be webhook, discord, telegram or email")
}

// channelSave creates a channel, or changes the one in {cid}.
func (s *Server) channelSave(w http.ResponseWriter, r *http.Request) {
	var in channelIn
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	old, action := notify.Channel{ProjectID: r.PathValue("id")}, "channel.create"
	if r.PathValue("cid") != "" {
		var ok bool
		if old, ok = s.channel(w, r); !ok {
			return
		}
		action = "channel.update"
	}
	c, err := in.apply(r.Context(), old)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if c, err = s.notes.Save(c, actorOf(r).User.ID); err != nil {
		code := http.StatusInternalServerError
		if errors.Is(err, notify.ErrNameTaken) {
			code = http.StatusConflict
		}
		writeErr(w, code, err.Error())
		return
	}
	s.record(r, action, c.Name, s.channelOwner(c))
	writeJSON(w, viewChannel(c))
}

// channel loads {cid}, but only from the project (or the global list) the route is about.
func (s *Server) channel(w http.ResponseWriter, r *http.Request) (notify.Channel, bool) {
	c, err := s.notes.Channel(r.PathValue("id"), r.PathValue("cid"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "channel not found")
	}
	return c, err == nil
}

func (s *Server) channelOwner(c notify.Channel) string {
	if p, err := s.store.Project(c.ProjectID); err == nil {
		return "project " + p.Name
	}
	return "global"
}

func (s *Server) channelDelete(w http.ResponseWriter, r *http.Request) {
	c, ok := s.channel(w, r)
	if !ok {
		return
	}
	if err := s.notes.Delete(c.ProjectID, c.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.record(r, "channel.delete", c.Name, s.channelOwner(c))
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) channelTest(w http.ResponseWriter, r *http.Request) {
	c, ok := s.channel(w, r)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	text := "Notifications from " + c.Name + " work."
	if err := notify.Send(ctx, c, notify.Event{Kind: "test", Name: c.Name, Title: "Veronica test", Body: text, Detail: text}); err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, map[string]string{"msg": "Test message sent."})
}

// ---------- event switches ----------

func (s *Server) notifySettings(w http.ResponseWriter, r *http.Request) {
	on := map[string]bool{}
	for k := range notify.Kinds {
		on[k] = s.notes.Enabled("", k)
	}
	writeJSON(w, on)
}

// setNotifySettings changes only the events it names.
func (s *Server) setNotifySettings(w http.ResponseWriter, r *http.Request) {
	in := map[string]bool{}
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	for k := range in {
		if _, ok := notify.Kinds[k]; !ok {
			writeErr(w, http.StatusBadRequest, "unknown notification "+k)
			return
		}
	}
	if err := s.notes.SetSettings("", in, false, actorOf(r).User.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.record(r, "notifications.update", "global", "")
	s.notifySettings(w, r)
}

// setProjectNotify replaces a project's event switches and template. An empty body goes
// back to the global settings.
func (s *Server) setProjectNotify(w http.ResponseWriter, r *http.Request) {
	var in store.ProjectNotify
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := checkProjectNotify(&in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	id := r.PathValue("id")
	var name string
	if err := s.store.UpdateProject(id, func(p *store.Project) { p.Notify.Template = in.Template; name = p.Name }); err != nil {
		writeErr(w, http.StatusNotFound, "project not found")
		return
	}
	if err := s.notes.SetSettings(id, in.Events, true, actorOf(r).User.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.record(r, "project.notify", name, fmt.Sprintf("events=%d template=%v", len(in.Events), in.Template != ""))
	p, _ := s.store.Project(id)
	writeJSON(w, s.view(p))
}

// checkProjectNotify validates and normalizes in: project events only and a template of
// at most 2000 characters.
func checkProjectNotify(in *store.ProjectNotify) error {
	for k := range in.Events {
		if !notify.Kinds[k].Project {
			var ok []string
			for x, kind := range notify.Kinds {
				if kind.Project {
					ok = append(ok, x)
				}
			}
			slices.Sort(ok)
			return fmt.Errorf("event %q can't be set per project (allowed: %s)", k, strings.Join(ok, ", "))
		}
	}
	if in.Template = strings.TrimSpace(in.Template); len(in.Template) > 2000 {
		return errors.New("template: at most 2000 characters")
	}
	return nil
}
