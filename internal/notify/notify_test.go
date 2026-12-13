package notify

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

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

	if err := Send(context.Background(), store.Account{Type: "webhook", Endpoint: srv.URL, Secret: "tok"}, Event{Title: "T", Body: "B"}); err != nil {
		t.Fatal(err)
	}
	if got["title"] != "T" || got["message"] != "B" || auth != "Bearer tok" {
		t.Fatalf("webhook payload %v auth %q", got, auth)
	}
	if err := Send(context.Background(), store.Account{Type: "discord", Endpoint: srv.URL}, Event{Title: "T", Body: "B"}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(got["content"], "**T**") {
		t.Fatalf("discord payload %v", got)
	}
}

func TestErrorsHideSecretURL(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "nope", 500) }))
	srv.Close() // refused connection: the error would normally echo the URL
	err := Send(context.Background(), store.Account{Type: "discord", Endpoint: srv.URL + "/secret-token"}, Event{Title: "T", Body: "B"})
	if err == nil || strings.Contains(err.Error(), "secret-token") {
		t.Fatalf("expected scrubbed error, got %v", err)
	}
}

func TestTemplateReplacesMessage(t *testing.T) {
	var got map[string]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _ = json.NewDecoder(r.Body).Decode(&got) }))
	defer srv.Close()
	ev := Event{Kind: "down", Name: "donna-db", Detail: "timeout", Title: "T", Body: "B"}
	a := store.Account{Type: "discord", Endpoint: srv.URL, Template: "[{{kind}}] {{name}}: {{detail}}"}
	if err := Send(context.Background(), a, ev); err != nil {
		t.Fatal(err)
	}
	if got["content"] != "[down] donna-db: timeout" {
		t.Fatalf("discord content %q", got["content"])
	}
}
