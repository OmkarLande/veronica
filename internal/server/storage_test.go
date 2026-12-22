package server

import (
	"encoding/json"
	"encoding/xml"
	"io"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/OmkarLande/veronica/internal/audit"
	"github.com/OmkarLande/veronica/internal/config"
	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/web"
)

// fakeS3 is an in-memory bucket speaking just enough of the S3 API.
func fakeS3(objs map[string]string) *httptest.Server {
	var mu sync.Mutex
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		key := strings.TrimPrefix(r.URL.Path, "/bk/")
		switch {
		case r.Method == "GET" && r.URL.Query().Get("list-type") != "":
			p := r.URL.Query().Get("prefix")
			var keys []string
			for k := range objs {
				if strings.HasPrefix(k, p) {
					keys = append(keys, k)
				}
			}
			sort.Strings(keys)
			type c struct{ Key string }
			var res struct {
				XMLName  xml.Name `xml:"ListBucketResult"`
				Contents []c
			}
			for _, k := range keys {
				res.Contents = append(res.Contents, c{k})
			}
			xml.NewEncoder(w).Encode(res)
		case r.Method == "GET":
			io.WriteString(w, objs[key])
		case r.Method == "PUT" && r.Header.Get("X-Amz-Copy-Source") != "":
			objs[key] = objs[strings.TrimPrefix(r.Header.Get("X-Amz-Copy-Source"), "/bk/")]
			w.Write([]byte("<CopyObjectResult/>"))
		case r.Method == "PUT":
			b, _ := io.ReadAll(r.Body)
			objs[key] = string(b)
		case r.Method == "DELETE":
			delete(objs, key)
			w.WriteHeader(204)
		}
	}))
}

func TestStorageMoveAndDelete(t *testing.T) {
	objs := map[string]string{"a/": "", "a/x.txt": "X", "a/sub/y.txt": "Y", "b/keep.txt": "K"}
	fs := fakeS3(objs)
	defer fs.Close()

	dir := t.TempDir()
	keys := secure.NewKeys(make([]byte, 32))
	st, _ := store.Open(dir, keys)
	st.AddAccount(store.Account{ID: "a1", Kind: "storage", Name: "main", Endpoint: fs.URL, Bucket: "bk", AccessKey: "k", Secret: "s"}, "u_1")
	srv := New(&config.Config{DataDir: dir, AppNetwork: "veronica"}, keys, st, audit.Open(dir), web.FS())

	do := func(h http.HandlerFunc, method, target, body string) int {
		rec := httptest.NewRecorder()
		h(rec, httptest.NewRequest(method, target, strings.NewReader(body)))
		return rec.Code
	}
	// folder rename carries nested objects and removes the originals
	if c := do(srv.storageMove, "POST", "/", `{"from":"a/","to":"c/"}`); c != 200 {
		t.Fatal("move", c)
	}
	if objs["c/x.txt"] != "X" || objs["c/sub/y.txt"] != "Y" || len(objs["a/x.txt"]) != 0 || objs["a/"] != "" {
		t.Fatalf("after move: %v", objs)
	}
	if _, ok := objs["a/x.txt"]; ok {
		t.Fatal("original not deleted")
	}
	// never overwrite, never move into itself
	if c := do(srv.storageMove, "POST", "/", `{"from":"c/","to":"b/"}`); c != 409 {
		t.Fatal("clash should be 409, got", c)
	}
	if c := do(srv.storageMove, "POST", "/", `{"from":"c/","to":"c/in/"}`); c != 400 {
		t.Fatal("into itself should be 400, got", c)
	}
	// deleting a folder removes everything under it and nothing else
	if c := do(srv.storageDelete, "DELETE", "/?key=c/", ""); c != 200 {
		t.Fatal("delete", c)
	}
	if len(objs) != 1 || objs["b/keep.txt"] != "K" {
		t.Fatalf("after delete: %v", objs)
	}
}

func TestShareLinkLifecycle(t *testing.T) {
	fs := fakeS3(map[string]string{"docs/a.txt": "hello"})
	defer fs.Close()
	dir := t.TempDir()
	keys := secure.NewKeys(make([]byte, 32))
	st, _ := store.Open(dir, keys)
	st.AddAccount(store.Account{ID: "a1", Kind: "storage", Name: "main", Endpoint: fs.URL, Bucket: "bk", AccessKey: "k", Secret: "s"}, "u_1")
	srv := New(&config.Config{DataDir: dir, AppNetwork: "veronica"}, keys, st, audit.Open(dir), web.FS())
	h := srv.Handler()

	rec := httptest.NewRecorder()
	srv.shareCreate(rec, httptest.NewRequest("POST", "/", strings.NewReader(`{"key":"docs/a.txt","seconds":0,"kind":"veronica"}`)))
	tok := st.Shares()[0].Token
	if rec.Code != 200 {
		t.Fatal(rec.Code, rec.Body)
	}
	get := func() *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", "/s/"+tok, nil))
		return w
	}
	if w := get(); w.Code != 200 || w.Body.String() != "hello" || !strings.Contains(w.Header().Get("Content-Disposition"), "attachment") {
		t.Fatal("public download failed:", w.Code, w.Body)
	}
	// an expired link answers 404, and so does a revoked one
	st.AddShare(store.Share{Token: "old", Key: "docs/a.txt", ExpiresAt: time.Now().Add(-time.Minute)})
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/s/old", nil))
	if w.Code != 404 {
		t.Fatal("expired link served:", w.Code)
	}
	st.DeleteShare(tok)
	if w := get(); w.Code != 404 {
		t.Fatal("revoked link served:", w.Code)
	}
	// S3 links are capped at 7 days
	rec = httptest.NewRecorder()
	srv.shareCreate(rec, httptest.NewRequest("POST", "/", strings.NewReader(`{"key":"docs/a.txt","seconds":864000,"kind":"s3"}`)))
	if rec.Code != 400 {
		t.Fatal("10-day s3 link accepted:", rec.Code)
	}
}

func TestAccountsAPIAndSelection(t *testing.T) {
	fs := fakeS3(map[string]string{})
	defer fs.Close()
	dir := t.TempDir()
	keys := secure.NewKeys(make([]byte, 32))
	st, _ := store.Open(dir, keys)
	srv := New(&config.Config{DataDir: dir, AppNetwork: "veronica"}, keys, st, audit.Open(dir), web.FS())

	post := func(body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		srv.accountCreate(rec, httptest.NewRequest("POST", "/api/accounts", strings.NewReader(body)))
		return rec
	}
	mk := func(name, bucket string) string {
		return `{"kind":"storage","name":"` + name + `","endpoint":"` + fs.URL + `","bucket":"` + bucket + `","accessKey":"k","secret":"topsecret"}`
	}
	if rec := post(mk("assets", "bk-one")); rec.Code != 200 || strings.Contains(rec.Body.String(), "topsecret") {
		t.Fatal("create:", rec.Code, rec.Body)
	}
	if rec := post(mk("Assets", "bk-two")); rec.Code != 400 {
		t.Fatal("duplicate name (case-insensitive) accepted:", rec.Code)
	}
	if rec := post(`{"kind":"storage","name":"x","bucket":"bk-x","accessKey":"k"}`); rec.Code != 400 {
		t.Fatal("missing secret accepted:", rec.Code)
	}
	time.Sleep(30 * time.Millisecond) // a later creation time, also where the clock moves in 15 ms steps
	if rec := post(mk("media", "bk-two")); rec.Code != 200 {
		t.Fatal(rec.Code, rec.Body)
	}

	bucketOf := func(query string) string {
		rec := httptest.NewRecorder()
		srv.storageList(rec, httptest.NewRequest("GET", "/api/storage"+query, nil))
		var out struct{ Bucket string }
		json.Unmarshal(rec.Body.Bytes(), &out)
		return out.Bucket
	}
	if b := bucketOf(""); b != "bk-one" {
		t.Fatal("default should be the oldest account, got", b)
	}
	if b := bucketOf("?account=MEDIA"); b != "bk-two" {
		t.Fatal("pick by name failed, got", b)
	}
}
