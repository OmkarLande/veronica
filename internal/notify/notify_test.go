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

	if err := Send(context.Background(), store.Account{Type: "webhook", Endpoint: srv.URL, Secret: "tok"}, "T", "B"); err != nil {
		t.Fatal(err)
	}
	if got["title"] != "T" || got["message"] != "B" || auth != "Bearer tok" {
		t.Fatalf("webhook payload %v auth %q", got, auth)
	}
	if err := Send(context.Background(), store.Account{Type: "discord", Endpoint: srv.URL}, "T", "B"); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(got["content"], "**T**") {
		t.Fatalf("discord payload %v", got)
	}
}

func TestErrorsHideSecretURL(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "nope", 500) }))
	srv.Close() // refused connection: the error would normally echo the URL
	err := Send(context.Background(), store.Account{Type: "discord", Endpoint: srv.URL + "/secret-token"}, "T", "B")
	if err == nil || strings.Contains(err.Error(), "secret-token") {
		t.Fatalf("expected scrubbed error, got %v", err)
	}
}
