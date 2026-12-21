package server

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/OmkarLande/veronica/internal/notify"
	"github.com/OmkarLande/veronica/internal/render"
	"github.com/OmkarLande/veronica/internal/s3"
	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/internal/vercel"
)

// Accounts: several Vercel / Render accounts, storage-browser buckets and
// backup buckets. Requests pick one with ?account=<id or name>; without it the
// oldest account of that kind is used.

var (
	accountKinds = map[string]bool{"vercel": true, "render": true, "storage": true, "backup": true, "notify": true}
	bucketRe     = regexp.MustCompile(`^[A-Za-z0-9._-]{3,63}$`)
)

// acctCtxKey carries an MCP tool's `account` argument down to s.call.
type acctCtxKey struct{}

func (s *Server) registerAccounts(api *http.ServeMux) {
	api.HandleFunc("GET /api/accounts", s.accountList)
	api.HandleFunc("POST /api/accounts", s.accountCreate)
	api.HandleFunc("PUT /api/accounts/{id}", s.accountUpdate)
	api.HandleFunc("DELETE /api/accounts/{id}", s.accountDelete)
	api.HandleFunc("POST /api/accounts/{id}/test", s.accountTest)
}

// account resolves ?account= for a kind; the zero Account means "none connected".
func (s *Server) account(r *http.Request, kind string) store.Account {
	a, _ := s.store.ResolveAccount(kind, r.URL.Query().Get("account"))
	return a
}

func (s *Server) vercelClient(r *http.Request) *vercel.Client {
	a := s.account(r, "vercel")
	return &vercel.Client{Token: a.Secret, TeamID: a.TeamID}
}

func (s *Server) renderClient(r *http.Request) *render.Client {
	return &render.Client{Token: s.account(r, "render").Secret}
}

func s3Client(a store.Account) *s3.Client {
	return &s3.Client{Endpoint: a.Endpoint, Region: a.Region, Bucket: a.Bucket, AccessKey: a.AccessKey, SecretKey: a.Secret}
}

type accountView struct {
	store.Account
	HasSecret bool `json:"hasSecret"`
}

func viewOf(a store.Account) accountView { return accountView{a, a.Secret != ""} }

func (s *Server) accountList(w http.ResponseWriter, r *http.Request) {
	out := []accountView{}
	project := r.URL.Query().Get("project") // empty = global accounts only
	for _, a := range s.store.Accounts(r.URL.Query().Get("kind")) {
		if a.Project != project {
			continue
		}
		out = append(out, viewOf(a))
	}
	writeJSON(w, out)
}

type accountIn struct {
	Kind      string  `json:"kind"`
	Name      string  `json:"name"`
	Endpoint  string  `json:"endpoint"`
	Region    string  `json:"region"`
	Bucket    string  `json:"bucket"`
	Prefix    string  `json:"prefix"`
	AccessKey string  `json:"accessKey"`
	TeamID    string  `json:"teamId"`
	Type      string  `json:"type"`     // notify: webhook | discord | telegram | email
	Target    string  `json:"target"`   // notify: telegram chat id / email recipient
	From      string  `json:"from"`     // notify email: sender
	Template  string  `json:"template"` // notify: message template
	Secret    *string `json:"secret"`   // nil = keep (update)
	Project   string  `json:"project"`  // notify, create only: the project this channel belongs to
}

// apply validates in and writes it into a, leaving fields that don't belong to a's kind empty.
func (in accountIn) apply(a *store.Account, taken func(name string) bool) string {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len(in.Name) > 40 {
		return "name: 1–40 characters"
	}
	if taken(in.Name) {
		return "you already have a " + a.Kind + " account called " + in.Name
	}
	*a = store.Account{ID: a.ID, Kind: a.Kind, Name: in.Name, CreatedAt: a.CreatedAt, Secret: a.Secret, Project: a.Project}
	switch a.Kind {
	case "storage", "backup":
		a.Endpoint = strings.TrimRight(strings.TrimSpace(in.Endpoint), "/")
		if a.Endpoint != "" && !strings.HasPrefix(a.Endpoint, "https://") && !strings.HasPrefix(a.Endpoint, "http://") {
			return "endpoint must start with https://"
		}
		a.Region, a.Bucket, a.AccessKey = strings.TrimSpace(in.Region), strings.TrimSpace(in.Bucket), strings.TrimSpace(in.AccessKey)
		if !bucketRe.MatchString(a.Bucket) {
			return "bucket: 3–63 characters (letters, digits, . - _)"
		}
		if a.Kind == "backup" {
			a.Prefix = strings.Trim(strings.TrimSpace(in.Prefix), "/")
		}
	case "vercel":
		a.TeamID = strings.TrimSpace(in.TeamID)
		if a.TeamID != "" && !vercelID.MatchString(a.TeamID) {
			return "Vercel team ID looks invalid"
		}
	}
	if in.Secret != nil {
		a.Secret = strings.TrimSpace(*in.Secret)
	}
	if a.Kind == "notify" {
		return in.applyNotify(a)
	}
	if a.Secret == "" {
		return "the secret / token is required"
	}
	if (a.Kind == "storage" || a.Kind == "backup") && a.AccessKey == "" {
		return "access key ID is required"
	}
	return ""
}

// applyNotify validates a notification channel; the secret is a bot token / SMTP
// password / webhook bearer token, required only where the channel can't work without it.
func (in accountIn) applyNotify(a *store.Account) string {
	a.Type = strings.TrimSpace(in.Type)
	a.Endpoint, a.Target = strings.TrimSpace(in.Endpoint), strings.TrimSpace(in.Target)
	a.AccessKey, a.From = strings.TrimSpace(in.AccessKey), strings.TrimSpace(in.From)
	if a.Template = strings.TrimSpace(in.Template); len(a.Template) > 2000 {
		return "template: at most 2000 characters"
	}
	switch a.Type {
	case "webhook", "discord":
		if !strings.HasPrefix(a.Endpoint, "https://") && !strings.HasPrefix(a.Endpoint, "http://") {
			return "webhook URL must start with https://"
		}
		a.Target, a.AccessKey, a.From = "", "", ""
	case "telegram":
		if a.Secret == "" || a.Target == "" {
			return "telegram needs a bot token and a chat id"
		}
		a.Endpoint, a.AccessKey, a.From = "", "", ""
	case "email":
		if !strings.Contains(a.Endpoint, ":") || !strings.Contains(a.Target, "@") || !strings.Contains(a.From, "@") {
			return "email needs an SMTP server (host:port), a sender and a recipient address"
		}
	default:
		return "type must be webhook, discord, telegram or email"
	}
	return ""
}

func (s *Server) accountByID(id string) (store.Account, bool) {
	for _, x := range s.store.Accounts("") {
		if x.ID == id {
			return x, true
		}
	}
	return store.Account{}, false
}

// nameTaken reports a clash among accounts of kind that belong to the same project
// ("" = global ones).
func (s *Server) nameTaken(kind, project, name, except string) bool {
	for _, x := range s.store.Accounts(kind) {
		if x.ID != except && x.Project == project && strings.EqualFold(x.Name, name) {
			return true
		}
	}
	return false
}

func (s *Server) accountCreate(w http.ResponseWriter, r *http.Request) {
	var in accountIn
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if !accountKinds[in.Kind] {
		writeErr(w, http.StatusBadRequest, "kind must be vercel, render, storage, backup or notify")
		return
	}
	a := store.Account{ID: secure.RandomToken(4), Kind: in.Kind, CreatedAt: time.Now().UTC(), Project: in.Project}
	if a.Project != "" {
		if a.Kind != "notify" {
			writeErr(w, http.StatusBadRequest, "only notification channels can belong to a project")
			return
		}
		if _, err := s.store.Project(a.Project); err != nil {
			writeErr(w, http.StatusBadRequest, "unknown project")
			return
		}
	}
	if msg := in.apply(&a, func(n string) bool { return s.nameTaken(a.Kind, a.Project, n, "") }); msg != "" {
		writeErr(w, http.StatusBadRequest, msg)
		return
	}
	if err := s.store.AddAccount(a); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.record(r, "account.create", a.Kind+": "+a.Name, "")
	writeJSON(w, viewOf(a))
}

func (s *Server) accountUpdate(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in accountIn
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	found, ok := s.accountByID(id)
	if !ok {
		writeErr(w, http.StatusNotFound, "no such account")
		return
	}
	next := found
	if msg := in.apply(&next, func(n string) bool { return s.nameTaken(found.Kind, found.Project, n, id) }); msg != "" {
		writeErr(w, http.StatusBadRequest, msg)
		return
	}
	if err := s.store.UpdateAccount(id, func(a *store.Account) { *a = next }); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.record(r, "account.update", next.Kind+": "+next.Name, "")
	writeJSON(w, viewOf(next))
}

func (s *Server) accountDelete(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	gone, _ := s.accountByID(id)
	if err := s.store.DeleteAccount(id); err != nil {
		if errors.Is(err, store.ErrInUse) {
			writeErr(w, http.StatusConflict, err.Error())
		} else {
			writeErr(w, http.StatusNotFound, "no such account")
		}
		return
	}
	s.record(r, "account.delete", gone.Kind+": "+gone.Name, "")
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) accountTest(w http.ResponseWriter, r *http.Request) {
	a, ok := s.accountByID(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "no such account")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	fail := func(err error) { writeErr(w, http.StatusBadGateway, err.Error()) }
	switch a.Kind {
	case "vercel":
		u, err := (&vercel.Client{Token: a.Secret, TeamID: a.TeamID}).User(ctx)
		if err != nil {
			fail(err)
			return
		}
		writeJSON(w, map[string]string{"msg": "Connected to Vercel as " + u})
	case "render":
		o, err := (&render.Client{Token: a.Secret}).Owner(ctx)
		if err != nil {
			fail(err)
			return
		}
		writeJSON(w, map[string]string{"msg": "Connected to Render as " + o})
	case "storage":
		if _, _, _, err := s3Client(a).ListPage(ctx, "", ""); err != nil {
			fail(err)
			return
		}
		writeJSON(w, map[string]string{"msg": "Bucket " + a.Bucket + " is readable."})
	case "backup":
		cl := s3Client(a)
		key := strings.Trim(a.Prefix+"/veronica/.veronica-test", "/")
		if err := cl.PutBytes(ctx, key, []byte("Veronica online.")); err != nil {
			writeErr(w, http.StatusBadGateway, "write failed: "+err.Error())
			return
		}
		if _, err := cl.List(ctx, key); err != nil {
			writeErr(w, http.StatusBadGateway, "list failed: "+err.Error())
			return
		}
		if err := cl.Delete(ctx, key); err != nil {
			writeErr(w, http.StatusBadGateway, "delete failed: "+err.Error())
			return
		}
		writeJSON(w, map[string]string{"msg": "Backup bucket works: write, list and delete all succeeded."})
	case "notify":
		if err := notify.Send(ctx, a, notify.Event{Kind: "test", Name: a.Name, Title: "Veronica test", Body: "Notifications from " + a.Name + " work.", Detail: "Notifications from " + a.Name + " work."}); err != nil {
			fail(err)
			return
		}
		writeJSON(w, map[string]string{"msg": "Test message sent."})
	}
}
