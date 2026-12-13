package render

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestClient(t *testing.T) {
	var calls []string
	var lastBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer rnd_key" {
			w.WriteHeader(401)
			w.Write([]byte(`{"id":"unauthorized","message":"unauthorized"}`))
			return
		}
		b, _ := io.ReadAll(r.Body)
		lastBody = string(b)
		calls = append(calls, r.Method+" "+r.URL.Path)
		switch r.URL.Path {
		case "/owners":
			w.Write([]byte(`[{"owner":{"id":"tea_1","name":"Jane","email":"jane@example.com"},"cursor":"c"}]`))
		case "/services":
			w.Write([]byte(`[{"service":{"id":"srv-abc","name":"api","type":"web_service","repo":"https://github.com/OmkarLande/api",
			  "branch":"main","suspended":"suspended","updatedAt":"2026-11-01T10:00:00Z","dashboardUrl":"https://dashboard.render.com/web/srv-abc",
			  "serviceDetails":{"url":"https://api.onrender.com","region":"singapore","runtime":"node"}},"cursor":"c1"}]`))
		case "/services/srv-abc":
			w.Write([]byte(`{"id":"srv-abc","name":"api","type":"web_service"}`))
		case "/services/srv-abc/deploys":
			if r.Method == "POST" {
				w.Write([]byte(`{"id":"dep-new"}`))
				return
			}
			w.Write([]byte(`[{"deploy":{"id":"dep-1","status":"live","trigger":"new_commit","createdAt":"2026-11-01T10:00:00Z",
			  "commit":{"id":"8a540ba","message":"feat: reports\n\nbody"}},"cursor":"c"}]`))
		default:
			w.Write([]byte(`{}`))
		}
	}))
	defer srv.Close()
	ctx := context.Background()

	if _, err := (&Client{Token: "bad", Base: srv.URL}).Services(ctx); err == nil || err.Error() != "render 401: unauthorized" {
		t.Fatalf("want auth error, got %v", err)
	}
	if _, err := (&Client{}).Services(ctx); err != ErrNoToken {
		t.Fatal("want ErrNoToken")
	}

	c := &Client{Token: "rnd_key", Base: srv.URL}
	if o, err := c.Owner(ctx); err != nil || o != "Jane (jane@example.com)" {
		t.Fatalf("owner: %q %v", o, err)
	}
	ss, err := c.Services(ctx)
	if err != nil || len(ss) != 1 || !ss[0].Suspended || ss[0].Repo != "OmkarLande/api" || ss[0].URL != "https://api.onrender.com" || ss[0].Runtime != "node" {
		t.Fatalf("services: %+v %v", ss, err)
	}
	ds, err := c.Deploys(ctx, "srv-abc", 20)
	if err != nil || len(ds) != 1 || ds[0].Commit != "8a540ba" || ds[0].Message != "feat: reports" || ds[0].Status != "live" {
		t.Fatalf("deploys: %+v %v", ds, err)
	}
	if id, err := c.Deploy(ctx, "srv-abc"); err != nil || id != "dep-new" {
		t.Fatalf("deploy: %q %v", id, err)
	}

	if n, err := c.ServiceName(ctx, "srv-abc"); err != nil || n != "api" {
		t.Fatalf("service name: %q %v", n, err)
	}

	calls = nil
	if c.Suspend(ctx, "srv-abc") != nil || c.Resume(ctx, "srv-abc") != nil || c.Rollback(ctx, "srv-abc", "dep-1") != nil {
		t.Fatal("suspend/resume/rollback failed")
	}
	rollbackBody := lastBody
	if c.Delete(ctx, "srv-abc") != nil {
		t.Fatal("delete failed")
	}
	lastBody = rollbackBody
	want := []string{"POST /services/srv-abc/suspend", "POST /services/srv-abc/resume", "POST /services/srv-abc/rollback", "DELETE /services/srv-abc"}
	for i, w := range want {
		if i >= len(calls) || calls[i] != w {
			t.Fatalf("calls = %v, want %v", calls, want)
		}
	}
	if lastBody != `{"deployId":"dep-1"}` {
		t.Fatalf("rollback body = %s", lastBody)
	}
}
