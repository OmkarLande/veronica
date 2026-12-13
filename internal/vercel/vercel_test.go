package vercel

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestClient(t *testing.T) {
	var lastMethod, lastPath, lastQuery string
	var lastBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok" {
			w.WriteHeader(403)
			w.Write([]byte(`{"error":{"code":"forbidden","message":"Not authorized"}}`))
			return
		}
		lastMethod, lastPath, lastQuery = r.Method, r.URL.Path, r.URL.RawQuery
		b, _ := io.ReadAll(r.Body)
		lastBody = nil
		json.Unmarshal(b, &lastBody)
		switch r.URL.Path {
		case "/v10/projects":
			w.Write([]byte(`{"projects":[{"id":"prj_1","name":"expense-tracker-backend","framework":null,"updatedAt":1795885699838,
			  "link":{"type":"github","org":"OmkarLande","repo":"ExpenseTracker-Backend"},
			  "targets":{"production":{"alias":["expense-api.vercel.app"],"url":"x.vercel.app"}}}]}`))
		case "/v6/deployments":
			w.Write([]byte(`{"deployments":[{"uid":"dpl_3y2X","name":"expense-tracker-backend","url":"e-k097.vercel.app","created":1795885699838,
			  "state":"BLOCKED","target":"production","creator":{"username":"jane"},"inspectorUrl":"https://vercel.com/x",
			  "meta":{"githubCommitRef":"main","githubCommitSha":"8a540ba8","githubCommitMessage":"feat: multiple report schedules\n\n- body"}}]}`))
		case "/v13/deployments":
			w.Write([]byte(`{"id":"dpl_new"}`))
		case "/v3/deployments/dpl_3y2X/events":
			w.Write([]byte(`[{"type":"stdout","created":1,"text":"Cloning github.com/OmkarLande/ExpenseTracker-Backend"},{"type":"stdout","created":2,"payload":{"text":"Build Completed","date":2}},{"type":"delimiter","created":3}]`))
		default:
			w.WriteHeader(200)
		}
	}))
	defer srv.Close()
	ctx := context.Background()

	bad := &Client{Token: "nope", Base: srv.URL}
	if _, err := bad.Projects(ctx); err == nil || err.Error() != "vercel 403: Not authorized" {
		t.Fatalf("want auth error, got %v", err)
	}
	if _, err := (&Client{}).Projects(ctx); err != ErrNoToken {
		t.Fatal("want ErrNoToken")
	}

	c := &Client{Token: "tok", TeamID: "team_abc", Base: srv.URL}
	ps, err := c.Projects(ctx)
	if err != nil || len(ps) != 1 || ps[0].Repo != "OmkarLande/ExpenseTracker-Backend" || ps[0].ProdURL != "expense-api.vercel.app" {
		t.Fatalf("projects: %+v %v", ps, err)
	}
	if lastQuery != "limit=100&teamId=team_abc" {
		t.Fatalf("team id not sent: %s", lastQuery)
	}
	ds, err := c.Deployments(ctx, "prj_1", 20)
	if err != nil || len(ds) != 1 || ds[0].ID != "dpl_3y2X" || ds[0].Message != "feat: multiple report schedules" || ds[0].Branch != "main" {
		t.Fatalf("deployments: %+v %v", ds, err)
	}
	id, err := c.Redeploy(ctx, "dpl_3y2X", "expense-tracker-backend", true)
	if err != nil || id != "dpl_new" || lastBody["deploymentId"] != "dpl_3y2X" || lastBody["target"] != "production" {
		t.Fatalf("redeploy: %s %v %v", id, err, lastBody)
	}
	if err := c.Rollback(ctx, "prj_1", "dpl_old"); err != nil || lastMethod != "POST" || lastPath != "/v1/projects/prj_1/rollback/dpl_old" {
		t.Fatalf("rollback: %v %s %s", err, lastMethod, lastPath)
	}
	if err := c.Promote(ctx, "prj_1", "dpl_prev"); err != nil || lastPath != "/v10/projects/prj_1/promote/dpl_prev" {
		t.Fatalf("promote: %v %s", err, lastPath)
	}
	ev, err := c.Events(ctx, "dpl_3y2X")
	if err != nil || len(ev) != 2 || ev[1].Text != "Build Completed" {
		t.Fatalf("events: %+v %v", ev, err)
	}
}
