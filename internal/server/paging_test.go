package server

import (
	"encoding/json"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/OmkarLande/veronica/internal/audit"
	"github.com/OmkarLande/veronica/internal/store"
)

func TestPaging(t *testing.T) {
	s, users := withTeam(t)
	at := time.Now()
	want := []string{"dep-mine"}
	for i := range 7 { // hidden ones in between, all created at the same time
		for _, p := range []string{"mine", "secretproj"} {
			id := fmt.Sprint(p, i)
			if err := s.store.AddDeployment(&store.Deployment{ID: id, ProjectID: p, Status: "success", CreatedAt: at}); err != nil {
				t.Fatal(err)
			}
			if p == "mine" {
				want = append(want, id)
			}
		}
		s.audit.Write(audit.Entry{Target: fmt.Sprint(i)})
	}
	slices.Reverse(want)

	// walk reads every page of path and returns that field of each row.
	walk := func(cookie, path, field string) (got []string) {
		t.Helper()
		for cursor := ""; ; {
			w := s.do(cookie, "GET", path+cursor, nil)
			s.want(w, 200, "[")
			var rows []map[string]any
			if err := json.Unmarshal(w.Body.Bytes(), &rows); err != nil || len(rows) > 3 {
				t.Fatalf("%d rows, %v", len(rows), err)
			}
			for _, row := range rows {
				got = append(got, fmt.Sprint(row[field]))
			}
			next := w.Header().Get(nextCursor)
			if next == "" {
				return got
			}
			cursor = "&before=" + next
		}
	}
	viewer, owner := s.cookieFor(users["viewer"], time.Now()), s.cookieFor(users["owner"], time.Now())
	if got := walk(viewer, "/api/deployments?limit=3", "id"); !slices.Equal(got, want) {
		t.Errorf("deployments: %v, want %v", got, want)
	}
	if got := walk(owner, "/api/audit?limit=3", "target"); !slices.Equal(got, []string{"6", "5", "4", "3", "2", "1", "0"}) {
		t.Errorf("audit: %v", got)
	}

	s.want(s.do(viewer, "GET", "/api/deployments?before=secretproj3", nil), 400, "start again") // not theirs to see
	for _, q := range []string{"limit=0", "limit=x", "limit="} {
		s.want(s.do(owner, "GET", "/api/deployments?"+q, nil), 400, "limit")
		s.want(s.do(owner, "GET", "/api/audit?"+q, nil), 400, "limit")
	}
	s.want(s.do(owner, "GET", "/api/audit?before=x", nil), 400, "before")
	s.want(s.do(owner, "GET", "/api/audit?limit=99999", nil), 200, "[")
}
