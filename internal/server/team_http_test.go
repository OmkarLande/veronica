package server

import (
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/OmkarLande/veronica/internal/oauth"
	"github.com/OmkarLande/veronica/internal/team"
)

const newPass = "a brand new password"

func (s *testServer) as(u team.User) string {
	u, _ = s.team.Get(u.ID)
	return s.cookieFor(u, time.Now())
}

func (s *testServer) accept(token, name, pw string) *httptest.ResponseRecorder {
	return s.do("", "POST", "/api/invite/accept", map[string]string{"token": token, "username": name, "password": pw})
}

func access(role string, grants ...grantInput) map[string]any {
	return map[string]any{"name": "Raj", "role": role, "grants": grants}
}

// change sends a full update for someone, based on how they look now.
func (s *testServer) change(by, who team.User, role string, disabled bool, grants ...grantInput) *httptest.ResponseRecorder {
	who, _ = s.team.Get(who.ID)
	return s.do(s.as(by), "PUT", "/api/team/members/"+who.ID, map[string]any{"role": role, "grants": grants, "disabled": disabled, "updatedAt": who.UpdatedAt})
}

func TestInviteGivesExactlyWhatWasInvited(t *testing.T) {
	s, users := withTeam(t)
	s.want(s.do(s.cookieFor(users["owner"], time.Now().Add(-time.Hour)), "POST", "/api/team/invites", access("member")), 403, "confirm")
	in := access("member", grantInput{"project", "mine", "deploy"})
	in["email"] = "Raj <raj@example.com>"
	s.want(s.do(s.as(users["boss"]), "POST", "/api/team/invites", in), 400, "email")
	in["email"] = " raj@example.com "
	w := s.do(s.as(users["boss"]), "POST", "/api/team/invites", in)
	s.want(w, 200, "token")
	tok := field(w, "token")

	if b, _ := os.ReadFile(filepath.Join(s.cfg.DataDir, "team.json")); strings.Contains(string(b), tok) {
		t.Error("the link's token is stored")
	}
	if b, _ := os.ReadFile(filepath.Join(s.cfg.DataDir, "audit.log")); strings.Contains(string(b), tok) || !strings.Contains(string(b), "mine deploy") {
		t.Errorf("audit log: %s", b)
	}
	s.want(s.do(s.as(users["boss"]), "GET", "/api/team", nil), 200, `"name":"Raj"`)
	s.want(s.do("", "POST", "/api/invite/check", map[string]string{"token": tok}), 200, `"kind":"join"`)
	s.want(s.accept(tok, "raj", "short"), 400, "12 characters")
	s.want(s.accept(tok, "Omkar", newPass), 400, "taken")
	s.want(s.accept(tok, "veronica", newPass), 400, "taken")
	s.want(s.accept(tok, "no spaces", newPass), 400, "lowercase")
	w = s.accept(tok, " Raj ", newPass)
	s.want(w, 200, `"signedIn":true`)
	raj, _ := s.team.ByName("raj")
	if raj.Role != team.Member || len(raj.Grants) != 1 || raj.Level(team.Project, "mine") != "deploy" || raj.CreatedBy != users["boss"].ID || raj.Email != "raj@example.com" {
		t.Errorf("account = %+v", raj)
	}
	s.want(s.do(cookieOf(w), "GET", "/api/me", nil), 200, `"grants":[{"kind":"project","id":"mine","level":"deploy"}]`)
	s.want(s.accept(tok, "raj2", newPass), 410, "already used")
	s.want(s.do("", "POST", "/api/login", map[string]string{"username": "raj", "password": newPass}), 200, "raj")

	// Expired and cancelled links don't work.
	link := func() string {
		return field(s.do(s.as(users["owner"]), "POST", "/api/team/invites", access("member")), "token")
	}
	old := link()
	s.team.Invites[len(s.team.Invites)-1].ExpiresAt = time.Now().Add(-time.Minute)
	s.want(s.accept(old, "late", newPass), 410, "")
	gone := link()
	s.want(s.do(s.as(users["owner"]), "DELETE", "/api/team/invites/"+s.team.OpenInvites()[0].ID, nil), 200, "")
	s.want(s.accept(gone, "late", newPass), 410, "")
}

func TestOnlyTheOwnerHandlesAdmins(t *testing.T) {
	s, users := withTeam(t)
	boss, owner := users["boss"], users["owner"]
	s.team.Users = append(s.team.Users, team.User{ID: "u_boss2", Username: "boss2", Role: team.Admin})
	boss2, _ := s.team.Get("u_boss2")

	s.want(s.do(s.as(boss), "POST", "/api/team/invites", access("admin")), 403, "Only the owner")
	s.want(s.change(boss, users["viewer"], "admin", false), 403, "Only the owner")
	s.want(s.change(boss, boss2, "member", false), 403, "Only the owner")
	s.want(s.do(s.as(boss), "DELETE", "/api/team/members/u_boss2", nil), 403, "Only the owner")
	s.want(s.do(s.as(boss), "POST", "/api/team/members/u_boss2/reset", map[string]any{}), 403, "Only the owner")
	s.want(s.change(boss, boss, "admin", false), 403, "your own access")
	for _, by := range []team.User{boss, owner} {
		s.want(s.change(by, owner, "member", true), 403, "owner can't be changed")
		s.want(s.do(s.as(by), "DELETE", "/api/team/members/"+owner.ID, nil), 403, "owner can't be changed")
		s.want(s.do(s.as(by), "POST", "/api/team/members/"+owner.ID+"/reset", map[string]any{}), 403, "owner can't be changed")
	}
	s.want(s.change(owner, users["viewer"], "owner", false), 400, "")
	s.want(s.do(s.as(owner), "POST", "/api/team/invites", access("admin")), 200, "token")
	inv := s.team.OpenInvites()[0]
	s.want(s.do(s.as(boss), "DELETE", "/api/team/invites/"+inv.ID, nil), 403, "Only the owner")

	// A link made for a member doesn't open the account once it is an admin.
	tok := field(s.do(s.as(boss), "POST", "/api/team/members/"+users["viewer"].ID+"/reset", map[string]any{}), "token")
	s.want(s.change(owner, users["viewer"], "admin", false), 200, "")
	s.want(s.accept(tok, "", newPass), 410, "")

	// Someone who loses admin rights keeps no link back in.
	tok = field(s.do(s.as(boss), "POST", "/api/team/invites", access("member")), "token")
	s.want(s.change(owner, boss, "member", false), 200, "")
	s.want(s.accept(tok, "backdoor", newPass), 410, "")
	s.want(s.do(s.as(boss), "GET", "/api/team", nil), 403, "Needs an admin")
}

func TestChangingAccess(t *testing.T) {
	s, users := withTeam(t)
	owner, viewer := users["owner"], users["viewer"]
	s.want(s.change(owner, viewer, "member", false, grantInput{"project", "mine", "manage"}, grantInput{"database", "minedb", "write"}), 200, "")
	s.want(s.do(s.as(viewer), "GET", "/api/projects/mine/env", nil), 200, "")
	s.want(s.change(owner, viewer, "member", false, grantInput{"project", "mine", "admin"}), 400, "level")
	s.want(s.change(owner, viewer, "member", false, grantInput{"project", "nope", "view"}), 400, "not found")
	s.want(s.change(owner, viewer, "member", false, grantInput{"project", "mine", "view"}, grantInput{"project", "mine", "manage"}), 400, "level")
	s.want(s.do(s.as(owner), "PUT", "/api/team/members/"+viewer.ID, map[string]any{"role": "member", "updatedAt": viewer.UpdatedAt.Add(-time.Hour)}), 409, "Reload")

	// Read needs a database user that can't write; it is only checked when given.
	fail := true
	s.dbx.Exec = func([]byte) (json.RawMessage, error) {
		if fail {
			return nil, errors.New("this user can write")
		}
		return json.RawMessage(`{"ok":true}`), nil
	}
	read := grantInput{"database", "minedb", "read"}
	s.want(s.change(owner, viewer, "member", false, read), 400, "Can't give Read on minedb")
	s.want(s.do(s.as(owner), "POST", "/api/team/invites", access("member", read)), 400, "Can't give Read on minedb")
	fail = false
	s.want(s.change(owner, viewer, "member", false, read), 200, "")
	fail = true
	s.want(s.change(owner, viewer, "member", false, read, grantInput{"project", "mine", "view"}), 200, "")
}

func TestDisableAndRemove(t *testing.T) {
	s, users := withTeam(t)
	owner := users["owner"]
	for _, name := range []string{"viewer", "manager"} {
		u := users[name]
		c, tok := s.as(u), s.connect(u.ID, oauth.ScopeRead)
		s.want(s.mcp(tok, "whoami", nil), 200, name)
		if name == "viewer" {
			s.want(s.change(owner, u, "member", true), 200, "")
		} else {
			s.want(s.do(s.as(owner), "DELETE", "/api/team/members/"+u.ID, nil), 200, "")
		}
		s.want(s.do(c, "GET", "/api/projects", nil), 401, "")
		s.want(s.mcp(tok, "whoami", nil), 401, "")
		for _, x := range s.oauth.Tokens {
			if x.User == u.ID {
				t.Errorf("%s still has a token", name)
			}
		}
	}
	// Turning the account back on doesn't revive old sessions.
	old := s.cookieFor(users["viewer"], time.Now())
	s.want(s.change(owner, users["viewer"], "member", false), 200, "")
	s.want(s.do(old, "GET", "/api/projects", nil), 401, "")
}

func TestPasswords(t *testing.T) {
	s, users := withTeam(t)
	u, owner := users["deployer"], users["owner"]
	reset := func(body map[string]any) string {
		w := s.do(s.as(owner), "POST", "/api/team/members/"+u.ID+"/reset", body)
		s.want(w, 200, "token")
		return field(w, "token")
	}
	first := reset(map[string]any{})
	tok := reset(map[string]any{})
	s.want(s.accept(first, "", newPass), 410, "") // only the newest link works
	before := s.as(u)
	s.want(s.accept(tok, "ignored", newPass), 200, `"signedIn":true`)
	s.want(s.do(before, "GET", "/api/me", nil), 401, "")
	s.want(s.do("", "POST", "/api/login", map[string]string{"username": "deployer", "password": newPass}), 200, "deployer")

	// A new password doesn't skip two-factor login, unless the link says the phone is lost.
	s.twoFactor(u)
	s.want(s.accept(reset(map[string]any{}), "", newPass), 200, `"signedIn":false`)
	s.want(s.accept(reset(map[string]any{"twoFactor": true}), "", newPass), 200, `"signedIn":true`)

	c := s.as(u)
	set := func(c, cur, next string) *httptest.ResponseRecorder {
		return s.do(c, "PUT", "/api/me/password", map[string]string{"current": cur, "new": next})
	}
	s.want(set(c, "wrong password", newPass+"!"), 403, "wrong")
	s.want(set(c, newPass, "short"), 400, "12 characters")
	w := set(c, newPass, newPass+"!")
	s.want(w, 200, "")
	s.want(s.do(c, "GET", "/api/me", nil), 401, "")
	s.want(s.do(cookieOf(w), "GET", "/api/me", nil), 200, "deployer")
	s.want(set(s.as(owner), testPassword, newPass), 403, "deploy/.env")
}
