package vercel

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestMigrationCalls(t *testing.T) {
	var calls []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.Path+"?"+r.URL.RawQuery)
		switch r.URL.Path {
		case "/v9/projects/prj_1":
			w.Write([]byte(`{"id":"prj_1","name":"site","framework":"nextjs","rootDirectory":null,"buildCommand":null,
			  "outputDirectory":"out","nodeVersion":"22.x","link":{"type":"github","org":"OmkarLande","repo":"site","productionBranch":"main"}}`))
		case "/v9/projects/prj_1/domains":
			w.Write([]byte(`{"domains":[{"name":"site.example.com"},{"name":"www.site.example.com","redirect":"site.example.com"},{"name":"site-x.vercel.app"}]}`))
		case "/v10/projects/prj_1/env":
			w.Write([]byte(`{"envs":[
			  {"key":"API_URL","value":"https://api.x","type":"encrypted","decrypted":true,"target":["production","preview"]},
			  {"key":"NEXT_PUBLIC_SITE","value":"site","type":"plain","target":"production"},
			  {"key":"DB_PASSWORD","value":"","type":"sensitive","target":["production"]},
			  {"key":"PREVIEW_ONLY","value":"p","type":"plain","target":["preview"]}]}`))
		default:
			w.Write([]byte(`{}`))
		}
	}))
	defer srv.Close()
	ctx := context.Background()
	c := &Client{Token: "tok", Base: srv.URL}

	d, err := c.Project(ctx, "prj_1")
	if err != nil || d.Framework != "nextjs" || d.Repo != "OmkarLande/site" || d.ProductionBranch != "main" || d.OutputDirectory != "out" || d.RootDirectory != "" {
		t.Fatalf("project: %+v %v", d, err)
	}
	doms, err := c.Domains(ctx, "prj_1")
	if err != nil || len(doms) != 1 || doms[0] != "site.example.com" {
		t.Fatalf("domains (redirects and vercel.app skipped): %v %v", doms, err)
	}
	envs, err := c.Env(ctx, "prj_1")
	if err != nil || len(envs) != 4 {
		t.Fatalf("env: %+v %v", envs, err)
	}
	if !envs[0].Readable || envs[0].Value != "https://api.x" || !envs[0].ForTarget("production") {
		t.Errorf("decrypted var: %+v", envs[0])
	}
	if !envs[1].Readable || len(envs[1].Targets) != 1 || envs[1].Targets[0] != "production" {
		t.Errorf("string target: %+v", envs[1])
	}
	if envs[2].Readable || envs[2].Value != "" {
		t.Errorf("sensitive var must not be readable: %+v", envs[2])
	}
	if envs[3].ForTarget("production") {
		t.Error("preview-only var applies to production")
	}

	calls = nil
	if c.Pause(ctx, "prj_1") != nil || c.Unpause(ctx, "prj_1") != nil || c.Cancel(ctx, "dpl_9") != nil || c.Delete(ctx, "prj_1") != nil {
		t.Fatal("pause/unpause/cancel/delete failed")
	}
	want := []string{"POST /v1/projects/prj_1/pause?", "POST /v1/projects/prj_1/unpause?", "PATCH /v12/deployments/dpl_9/cancel?", "DELETE /v9/projects/prj_1?"}
	for i, w := range want {
		if i >= len(calls) || calls[i] != w {
			t.Fatalf("calls = %v, want %v", calls, want)
		}
	}
}
