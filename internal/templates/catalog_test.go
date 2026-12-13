package templates

import (
	"io/fs"
	"regexp"
	"strings"
	"testing"
)

var varRe = regexp.MustCompile(`\$\{([A-Z0-9_]+)`)

// Every template must be installable and only reference variables it defines.
func TestCatalogTemplatesAreConsistent(t *testing.T) {
	builtins := map[string]string{"VERO_CONTAINER": "vero-svc-x", "VERO_NETWORK": "veronica", "DOMAIN": "x.example.com"}
	entries, _ := fs.ReadDir(catalog, "catalog")
	if len(entries) < 20 {
		t.Fatalf("catalog looks truncated: %d templates", len(entries))
	}
	for _, e := range entries {
		id := e.Name()
		tpl, err := Get(id)
		if err != nil || tpl.Name == "" || tpl.Category == "" || tpl.Port <= 0 {
			t.Errorf("%s: bad meta %+v %v", id, tpl, err)
			continue
		}
		raw, err := catalog.ReadFile("catalog/" + id + "/compose.yml")
		if err != nil {
			t.Errorf("%s: %v", id, err)
			continue
		}
		compose := string(raw)
		for _, want := range []string{"container_name: ${VERO_CONTAINER}", "name: ${VERO_NETWORK}"} {
			if !strings.Contains(compose, want) {
				t.Errorf("%s: compose.yml lacks %q", id, want)
			}
		}
		known := map[string]bool{}
		for k := range builtins {
			known[k] = true
		}
		values := map[string]string{}
		for _, f := range tpl.Fields {
			known[f.Key] = true
			if f.Default == "" && !f.Generate {
				values[f.Key] = "x" // required field: the user would fill it in
			}
		}
		for _, m := range varRe.FindAllStringSubmatch(compose, -1) {
			if !known[m[1]] {
				t.Errorf("%s: compose.yml uses ${%s}, which is neither built in nor a field", id, m[1])
			}
		}
		if _, err := Install(id, t.TempDir(), builtins, values); err != nil {
			t.Errorf("%s: install with defaults failed: %v", id, err)
		}
	}
}
