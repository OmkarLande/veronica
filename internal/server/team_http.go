package server

import (
	"context"
	"errors"
	"net/http"
	"net/mail"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/OmkarLande/veronica/internal/audit"
	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/team"
)

const minPassword = 12

var errShortPassword = errors.New("Use at least 12 characters.")

func (s *Server) registerTeam(api *apiMux) {
	manage := need(team.TeamManage, global)
	change := func(h http.HandlerFunc) http.HandlerFunc { return dashboardOnly(s.sensitive(h)) }
	api.route("GET /api/team", manage, dashboardOnly(s.listTeam))
	api.route("POST /api/team/invites", manage, change(s.createInvite))
	api.route("DELETE /api/team/invites/{id}", manage, change(s.cancelInvite))
	api.route("PUT /api/team/members/{id}", manage, change(s.updateMember))
	api.route("DELETE /api/team/members/{id}", manage, change(s.removeMember))
	api.route("POST /api/team/members/{id}/reset", manage, change(s.resetMember))
	api.route("PUT /api/me/password", anyone, dashboardOnly(s.changePassword))
}

type grantInput struct {
	Kind  string `json:"kind"`
	ID    string `json:"id"`
	Level string `json:"level"`
}

func grantsOut(gs []team.Grant) []grantInput {
	out := []grantInput{}
	for _, g := range gs {
		out = append(out, grantInput{g.Kind, g.ID, g.Level})
	}
	return out
}

func (s *Server) listTeam(w http.ResponseWriter, r *http.Request) {
	type person struct {
		ID         string       `json:"id"`
		Username   string       `json:"username"`
		Email      string       `json:"email"`
		Role       string       `json:"role"`
		Grants     []grantInput `json:"grants"`
		Disabled   bool         `json:"disabled"`
		TwoFactor  bool         `json:"twoFactor"`
		CanChange  bool         `json:"canChange"`
		LastSeenAt time.Time    `json:"lastSeenAt"`
		CreatedAt  time.Time    `json:"createdAt"`
		UpdatedAt  time.Time    `json:"updatedAt"`
	}
	type invite struct {
		ID        string       `json:"id"`
		Name      string       `json:"name"`
		Email     string       `json:"email"`
		Kind      string       `json:"kind"`
		Role      string       `json:"role"`
		Grants    []grantInput `json:"grants"`
		CanCancel bool         `json:"canCancel"`
		CreatedBy string       `json:"createdBy"`
		ExpiresAt time.Time    `json:"expiresAt"`
	}
	me, names := actorOf(r).User, map[string]string{}
	out := struct {
		People  []person `json:"people"`
		Invites []invite `json:"invites"`
	}{[]person{}, []invite{}}
	for _, u := range s.team.People() {
		names[u.ID] = u.Username
		_, no := mayChange(me, u)
		out.People = append(out.People, person{u.ID, u.Username, u.Email, u.Role, grantsOut(u.Grants), u.Disabled, u.HasTwoFactor(), no == "", u.LastSeenAt, u.CreatedAt, u.UpdatedAt})
	}
	for _, i := range s.team.OpenInvites() {
		out.Invites = append(out.Invites, invite{i.ID, i.Name, i.Email, i.Kind, i.Role, grantsOut(i.Grants), mayInvite(me, i.Role), names[i.CreatedBy], i.ExpiresAt})
	}
	writeJSON(w, out)
}

// mayInvite: links for admins are the owner's business.
func mayInvite(me team.User, role string) bool {
	return role == team.Member || me.Can(team.TeamAdmins, "")
}

// mayChange answers why me can't change u; "" means it's fine.
func mayChange(me, u team.User) (code int, why string) {
	switch {
	case u.Role == team.Owner:
		return http.StatusForbidden, "The owner can't be changed here."
	case u.ID == me.ID:
		return http.StatusForbidden, "You can't change your own access."
	case !mayInvite(me, u.Role):
		return http.StatusForbidden, "Only the owner can change an admin."
	}
	return 0, ""
}

// memberFor finds the person a request changes, or answers why not.
func (s *Server) memberFor(w http.ResponseWriter, r *http.Request) (team.User, bool) {
	u, ok := s.team.Get(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "person not found")
		return u, false
	}
	if code, why := mayChange(actorOf(r).User, u); code != 0 {
		writeErr(w, code, why)
		return u, false
	}
	return u, true
}

// cleanAccess checks a role and grants, and describes them for the audit log. Read on a
// database is only given when the database user itself can't write; had is what the person
// already has, which isn't checked again.
func (s *Server) cleanAccess(ctx context.Context, me team.User, role string, in []grantInput, had []team.Grant) (grants []team.Grant, detail string, code int, err error) {
	if role != team.Member && role != team.Admin {
		return nil, "", http.StatusBadRequest, errors.New("role must be admin or member")
	}
	if !mayInvite(me, role) {
		return nil, "", http.StatusForbidden, errors.New("Only the owner can make someone an admin.")
	}
	if role == team.Admin {
		return nil, role, 0, nil
	}
	about := []string{role}
	for _, g := range in {
		if !team.ValidLevel(g.Kind, g.Level) || slices.ContainsFunc(grants, func(o team.Grant) bool { return o.Kind == g.Kind && o.ID == g.ID }) {
			return nil, "", http.StatusBadRequest, errors.New("bad access level")
		}
		name := ""
		if g.Kind == team.Project {
			p, err := s.store.Project(g.ID)
			if err != nil {
				return nil, "", http.StatusBadRequest, errors.New("project not found")
			}
			name = p.Name
		} else {
			c, err := s.store.DBConn(g.ID)
			if err != nil {
				return nil, "", http.StatusBadRequest, errors.New("connection not found")
			}
			name = c.Name
			has := team.User{Grants: had}.Level(g.Kind, g.ID)
			if g.Level == "read" && has != "read" {
				if err := s.dbx.CheckReader(ctx, c); err != nil {
					return nil, "", http.StatusBadRequest, errors.New("Can't give Read on " + name + ": " + err.Error())
				}
			}
		}
		grants = append(grants, team.Grant{Kind: g.Kind, ID: g.ID, Level: g.Level})
		about = append(about, name+" "+g.Level)
	}
	return grants, strings.Join(about, ", "), 0, nil
}

// cleanEmail accepts "" too: the address is optional and nothing is sent to it.
func cleanEmail(in string) (string, error) {
	in = strings.TrimSpace(in)
	if in == "" {
		return "", nil
	}
	if a, err := mail.ParseAddress(in); err != nil || a.Address != in || len(in) > 254 {
		return "", errors.New("That email address doesn't look right.")
	}
	return in, nil
}

func (s *Server) createInvite(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name   string       `json:"name"`
		Email  string       `json:"email"`
		Role   string       `json:"role"`
		Grants []grantInput `json:"grants"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	if n := utf8.RuneCountInString(in.Name); n == 0 || n > 40 {
		writeErr(w, http.StatusBadRequest, "Enter a name of up to 40 characters.")
		return
	}
	email, err := cleanEmail(in.Email)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	me := actorOf(r).User
	grants, detail, code, err := s.cleanAccess(r.Context(), me, in.Role, in.Grants, nil)
	if err != nil {
		writeErr(w, code, err.Error())
		return
	}
	token, err := s.team.AddInvite(team.Invite{Name: in.Name, Email: email, Kind: team.Join, Role: in.Role, Grants: grants}, me.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.record(r, "team.invite", in.Name, detail)
	writeJSON(w, map[string]string{"token": token})
}

func (s *Server) cancelInvite(w http.ResponseWriter, r *http.Request) {
	all := s.team.OpenInvites()
	i := slices.IndexFunc(all, func(i team.Invite) bool { return i.ID == r.PathValue("id") })
	if i < 0 {
		writeErr(w, http.StatusNotFound, "invite not found")
		return
	}
	if !mayInvite(actorOf(r).User, all[i].Role) {
		writeErr(w, http.StatusForbidden, "Only the owner can change an admin.")
		return
	}
	if err := s.team.CancelInvite(all[i].ID); err != nil {
		writeErr(w, teamStatus(err), err.Error())
		return
	}
	s.record(r, "team.invite.cancel", all[i].Name, all[i].Kind)
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) updateMember(w http.ResponseWriter, r *http.Request) {
	u, ok := s.memberFor(w, r)
	if !ok {
		return
	}
	in := struct {
		Role      string       `json:"role"`
		Email     string       `json:"email"`
		Grants    []grantInput `json:"grants"`
		Disabled  bool         `json:"disabled"`
		UpdatedAt time.Time    `json:"updatedAt"` // as last read, to notice someone else's change
	}{}
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	email, err := cleanEmail(in.Email)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	me := actorOf(r).User
	grants, detail, code, err := s.cleanAccess(r.Context(), me, in.Role, in.Grants, u.Grants)
	if err != nil {
		writeErr(w, code, err.Error())
		return
	}
	if err := s.team.SetAccess(u.ID, in.Role, email, grants, in.Disabled, in.UpdatedAt, me.ID); err != nil {
		writeErr(w, teamStatus(err), err.Error())
		return
	}
	if in.Disabled {
		detail = "disabled, " + detail
		if err := s.oauth.RevokeUser(u.ID); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	s.record(r, "team.change", u.Username, detail)
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) removeMember(w http.ResponseWriter, r *http.Request) {
	u, ok := s.memberFor(w, r)
	if !ok {
		return
	}
	if err := errors.Join(s.team.Remove(u.ID), s.oauth.RevokeUser(u.ID)); err != nil {
		writeErr(w, teamStatus(err), err.Error())
		return
	}
	s.record(r, "team.remove", u.Username, u.Role)
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) resetMember(w http.ResponseWriter, r *http.Request) {
	u, ok := s.memberFor(w, r)
	if !ok {
		return
	}
	var in struct {
		TwoFactor bool `json:"twoFactor"` // also turn two-factor login off, for a lost phone
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if u.Disabled {
		writeErr(w, http.StatusConflict, "Turn this account back on first.")
		return
	}
	token, err := s.team.AddInvite(team.Invite{Name: u.Username, Kind: team.Reset, UserID: u.ID, Role: u.Role, ClearTwoFactor: in.TwoFactor}, actorOf(r).User.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	detail := "password"
	if in.TwoFactor {
		detail += " and two-factor login"
	}
	s.record(r, "team.reset", u.Username, detail)
	writeJSON(w, map[string]string{"token": token})
}

func teamStatus(err error) int {
	switch {
	case errors.Is(err, team.ErrNotFound):
		return http.StatusNotFound
	case errors.Is(err, team.ErrStale):
		return http.StatusConflict
	case errors.Is(err, team.ErrInvite):
		return http.StatusGone
	case errors.Is(err, team.ErrUsername), errors.Is(err, team.ErrTaken):
		return http.StatusBadRequest
	}
	return http.StatusInternalServerError
}

func newPassword(pw string) (hash string, err error) {
	if utf8.RuneCountInString(pw) < minPassword {
		return "", errShortPassword
	}
	return secure.HashPassword(pw)
}

func (s *Server) changePassword(w http.ResponseWriter, r *http.Request) {
	var in struct{ Current, New string }
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	u := actorOf(r).User
	if u.Role == team.Owner {
		writeErr(w, http.StatusForbidden, "The owner's password is changed in deploy/.env on the server.")
		return
	}
	giveBack, ok := s.limiter.take(clientIP(r), u.Username)
	if !ok {
		writeErr(w, http.StatusTooManyRequests, errBlocked.Error())
		return
	}
	if _, ok := s.checkPassword(u.Username, in.Current); !ok {
		s.record(r, "confirm.failed", "", "")
		time.Sleep(500 * time.Millisecond)
		writeErr(w, http.StatusForbidden, "The current password is wrong.")
		return
	}
	giveBack()
	hash, err := newPassword(in.New)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if u, err = s.team.SetPassword(u.ID, hash); err != nil {
		writeErr(w, teamStatus(err), err.Error())
		return
	}
	s.setSession(w, u) // this browser stays signed in, the others don't
	s.record(r, "password.change", "", "")
	writeJSON(w, map[string]bool{"ok": true})
}

// ---------- one-time links, open to people who aren't signed in ----------

// openLink finds the link a request carries. The token is too long to guess; the limit per
// address only keeps the noise down.
func (s *Server) openLink(w http.ResponseWriter, r *http.Request, token string) (team.Invite, bool) {
	ip := clientIP(r)
	giveBack, ok := s.limiter.take(ip, "link "+ip)
	if !ok {
		writeErr(w, http.StatusTooManyRequests, errBlocked.Error())
		return team.Invite{}, false
	}
	inv, ok := s.team.Invite(token)
	if !ok {
		writeErr(w, http.StatusGone, team.ErrInvite.Error())
		return inv, false
	}
	giveBack()
	return inv, true
}

func (s *Server) checkInvite(w http.ResponseWriter, r *http.Request) {
	var in struct{ Token string }
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if inv, ok := s.openLink(w, r, in.Token); ok {
		writeJSON(w, map[string]string{"kind": inv.Kind, "name": inv.Name})
	}
}

func (s *Server) acceptInvite(w http.ResponseWriter, r *http.Request) {
	var in struct{ Token, Username, Password string }
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	inv, ok := s.openLink(w, r, in.Token)
	if !ok {
		return
	}
	name := strings.ToLower(strings.TrimSpace(in.Username))
	if inv.Kind == team.Join {
		if err := s.team.CheckUsername(name); err != nil {
			writeErrCode(w, http.StatusBadRequest, "username", err.Error())
			return
		}
	}
	hash, err := newPassword(in.Password)
	if err != nil {
		writeErrCode(w, http.StatusBadRequest, "password", err.Error())
		return
	}
	u, err := s.team.Accept(in.Token, name, hash)
	if err != nil {
		writeErr(w, teamStatus(err), err.Error())
		return
	}
	action := "invite.accept"
	if inv.Kind == team.Reset {
		action = "password.reset"
	}
	s.audit.Write(audit.Entry{User: u.Username, UserID: u.ID, IP: clientIP(r), Action: action, Target: inv.Name})
	// A new password alone doesn't get past two-factor login.
	signedIn := !u.HasTwoFactor()
	if signedIn {
		s.setSession(w, u)
	}
	writeJSON(w, map[string]bool{"signedIn": signedIn})
}
