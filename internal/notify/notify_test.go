package notify

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/store"
)

func TestWebhookAndDiscordPayloads(t *testing.T) {
	var got map[string]string
	var auth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth = r.Header.Get("Authorization")
		_ = json.NewDecoder(r.Body).Decode(&got)
	}))
	defer srv.Close()

	if err := Send(context.Background(), Channel{Type: "webhook", Endpoint: srv.URL, Secret: "tok"}, Event{Title: "T", Body: "B"}); err != nil {
		t.Fatal(err)
	}
	if got["title"] != "T" || got["message"] != "B" || auth != "Bearer tok" {
		t.Fatalf("webhook payload %v auth %q", got, auth)
	}
	if err := Send(context.Background(), Channel{Type: "discord", Endpoint: srv.URL}, Event{Title: "T", Body: "B"}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(got["content"], "**T**") {
		t.Fatalf("discord payload %v", got)
	}
}

func TestErrorsHideSecretURL(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "nope", 500) }))
	srv.Close() // refused connection: the error would normally echo the URL
	err := Send(context.Background(), Channel{Type: "discord", Endpoint: srv.URL + "/secret-token"}, Event{Title: "T", Body: "B"})
	if err == nil || strings.Contains(err.Error(), "secret-token") {
		t.Fatalf("expected scrubbed error, got %v", err)
	}
}

func TestTemplateReplacesMessage(t *testing.T) {
	var got map[string]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _ = json.NewDecoder(r.Body).Decode(&got) }))
	defer srv.Close()
	ev := Event{Kind: "down", Name: "donna-db", Detail: "timeout", Title: "T", Body: "B"}
	a := Channel{Type: "discord", Endpoint: srv.URL, Template: "[{{kind}}] {{name}}: {{detail}}"}
	if err := Send(context.Background(), a, ev); err != nil {
		t.Fatal(err)
	}
	if got["content"] != "[down] donna-db: timeout" {
		t.Fatalf("discord content %q", got["content"])
	}
}

func TestStore(t *testing.T) {
	dir, keys := t.TempDir(), secure.NewKeys(make([]byte, 32))
	st, err := store.Open(dir, keys)
	if err != nil {
		t.Fatal(err)
	}
	ok := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	// What an older version left behind is copied once.
	ok(st.AddAccount(store.Account{ID: "g", Kind: "notify", Type: "discord", Name: "team", Endpoint: "https://hook/secret"}, "u_1"))
	ok(st.AddAccount(store.Account{ID: "p", Kind: "notify", Type: "webhook", Name: "own", Endpoint: "https://own", Secret: "bearer", Project: "p1"}, "u_1"))
	ok(st.UpdateSettings(func(s *store.Settings) { s.Notify = map[string]bool{"down": false} }))
	ok(st.AddProject(store.Project{ID: "p1", Name: "one", Notify: store.ProjectNotify{Events: map[string]bool{"down": true}}}, "u_1"))
	n, err := Open(dir, keys, st, "u_1")
	ok(err)
	n, err = Open(dir, keys, st, "u_1") // and read back
	ok(err)
	raw, _ := os.ReadFile(filepath.Join(dir, "notifications.json"))
	if strings.Contains(string(raw), "https://") || strings.Contains(string(raw), "bearer") {
		t.Fatal("an address or secret is stored in the clear")
	}
	names := func(project, event string) (out string) {
		for _, c := range n.Route(project, "", event) {
			out += c.Name + " " + c.Endpoint + " " + c.Secret
		}
		return out
	}
	for _, c := range []struct{ project, event, want string }{
		{"p1", "down", "own https://own bearer"},         // the project's switch beats the global one
		{"p1", "recovered", "own https://own bearer"},    // on by default
		{"p1", "build_started", ""},                      // off by default
		{"p2", "recovered", "team https://hook/secret "}, // no channels of its own
		{"p2", "down", ""}, {"", "down", ""},             // switched off globally
		{"", "test", "team https://hook/secret "}, // not switchable
	} {
		if got := names(c.project, c.event); got != c.want {
			t.Errorf("%s/%s goes to %q, want %q", c.project, c.event, got, c.want)
		}
	}
	if got := n.Route("p1", "{{name}}", "down")[0].Template; got != "{{name}}" {
		t.Errorf("project template = %q", got)
	}
	if _, err := n.Channel("p2", "p"); err == nil {
		t.Error("a project can reach another project's channel")
	}
	if _, err := n.Save(Channel{ID: "p", ProjectID: "p2", Name: "stolen", Type: "webhook"}, "u_2"); err == nil {
		t.Error("a project can overwrite another project's channel")
	}
	if n.Delete("", "p") == nil {
		t.Error("the global list can delete a project's channel")
	}
	if _, err := n.Save(Channel{ProjectID: "p1", Name: "OWN"}, "u_1"); err != ErrNameTaken {
		t.Errorf("same name twice: %v", err)
	}
	ok(n.SetSettings("p1", map[string]bool{"deploy_ok": true}, true, "u_1"))
	if got := n.Settings("p1"); len(got) != 1 || !got["deploy_ok"] {
		t.Errorf("settings after replace: %v", got)
	}
	ok(n.DeleteProject("p1"))
	if len(n.Channels("p1"))+len(n.Settings("p1")) != 0 || len(n.Channels("")) != 1 {
		t.Error("deleting a project removed too little or too much")
	}
}
