// Package templates holds the one-click service catalog. Each template is a
// docker compose file plus a small meta.json describing its settings.
package templates

import (
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/OmkarLande/veronica/internal/dockerx"
	"github.com/OmkarLande/veronica/internal/secure"
)

//go:embed catalog
var catalog embed.FS

type Field struct {
	Key      string `json:"key"`
	Label    string `json:"label"`
	Default  string `json:"default,omitempty"`
	Generate bool   `json:"generate,omitempty"`
	Secret   bool   `json:"secret,omitempty"`
}

type Template struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Description string  `json:"description"`
	Category    string  `json:"category"`
	Port        int     `json:"port"`
	Public      bool    `json:"public"` // sensible to put behind a domain
	Fields      []Field `json:"fields"`
}

func List() []Template {
	entries, _ := fs.ReadDir(catalog, "catalog")
	var out []Template
	for _, e := range entries {
		if t, err := Get(e.Name()); err == nil {
			out = append(out, t)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Category != out[j].Category {
			return out[i].Category < out[j].Category
		}
		return out[i].Name < out[j].Name
	})
	return out
}

func Get(id string) (Template, error) {
	if strings.ContainsAny(id, "/\\.") {
		return Template{}, fmt.Errorf("bad template id")
	}
	b, err := catalog.ReadFile("catalog/" + id + "/meta.json")
	if err != nil {
		return Template{}, fmt.Errorf("unknown template %q", id)
	}
	var t Template
	if err := json.Unmarshal(b, &t); err != nil {
		return Template{}, err
	}
	t.ID = id
	return t, nil
}

// Install writes compose.yml + .env into dir. values may be partial; defaults
// and generated secrets fill the rest. Returns the final values.
func Install(id, dir string, builtins, values map[string]string) (map[string]string, error) {
	t, err := Get(id)
	if err != nil {
		return nil, err
	}
	compose, err := catalog.ReadFile("catalog/" + id + "/compose.yml")
	if err != nil {
		return nil, err
	}
	final := map[string]string{}
	for k, v := range builtins {
		final[k] = v
	}
	for _, f := range t.Fields {
		v := strings.TrimSpace(values[f.Key])
		if v == "" {
			v = f.Default
		}
		if v == "" && f.Generate {
			v = secure.RandomToken(16)
		}
		if v == "" {
			return nil, fmt.Errorf("%s is required", f.Label)
		}
		final[f.Key] = v
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(dir, "compose.yml"), compose, 0o600); err != nil {
		return nil, err
	}
	if err := WriteEnvFile(filepath.Join(dir, ".env"), final); err != nil {
		return nil, err
	}
	return final, nil
}

// WriteEnvFile writes KEY='value' lines (0600). Values cannot contain
// newlines or single quotes.
func WriteEnvFile(path string, vals map[string]string) error {
	keys := make([]string, 0, len(vals))
	for k := range vals {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	for _, k := range keys {
		v := vals[k]
		if !validEnvKey(k) {
			return fmt.Errorf("invalid variable name %q", k)
		}
		if strings.ContainsAny(v, "\n\r'") {
			return fmt.Errorf("value of %s may not contain newlines or single quotes", k)
		}
		fmt.Fprintf(&b, "%s='%s'\n", k, v)
	}
	return os.WriteFile(path, []byte(b.String()), 0o600)
}

// WriteEnvFileRaw writes KEY=value lines for `docker run --env-file`, which
// takes values literally (no quoting). Values cannot contain newlines.
func WriteEnvFileRaw(path string, vals map[string]string) error {
	var b strings.Builder
	for k, v := range vals {
		if !validEnvKey(k) {
			return fmt.Errorf("invalid variable name %q", k)
		}
		if strings.ContainsAny(v, "\n\r") {
			return fmt.Errorf("value of %s may not contain newlines", k)
		}
		fmt.Fprintf(&b, "%s=%s\n", k, v)
	}
	return os.WriteFile(path, []byte(b.String()), 0o600)
}

// ValidEnvKey reports whether k is a usable environment variable name.
func ValidEnvKey(k string) bool { return validEnvKey(k) }

func validEnvKey(k string) bool {
	if k == "" {
		return false
	}
	for i, r := range k {
		ok := r == '_' || (r >= 'A' && r <= 'Z') || (r >= 'a' && r <= 'z') || (i > 0 && r >= '0' && r <= '9')
		if !ok {
			return false
		}
	}
	return true
}

// Compose runs `docker compose` for a service stack.
func Compose(ctx context.Context, w io.Writer, project, dir string, args ...string) error {
	full := append([]string{"compose", "-p", project, "-f", filepath.Join(dir, "compose.yml"), "--env-file", filepath.Join(dir, ".env")}, args...)
	return dockerx.Stream(ctx, w, dir, full...)
}
