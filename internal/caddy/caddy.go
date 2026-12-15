// Package caddy pushes routes to Caddy's admin API. Veronica always sends the
// full config, so Caddy's state can never drift from Veronica's.
package caddy

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"time"
)

type Route struct {
	Host     string   // e.g. app.example.com
	Upstream string   // e.g. vero-api-1a2b3c:8080
	Paths    []string // optional: only these paths are proxied, the rest 404
}

type Client struct {
	Admin string // http://172.30.250.2:2019
	Email string
	http  *http.Client
}

func New(admin, email string) *Client {
	return &Client{Admin: admin, Email: email, http: &http.Client{Timeout: 15 * time.Second}}
}

func (c *Client) Enabled() bool { return c.Admin != "" }

// Apply replaces Caddy's config with one server holding these routes.
func (c *Client) Apply(ctx context.Context, routes []Route) error {
	if !c.Enabled() {
		return nil
	}
	cfg, err := c.build(routes)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.Admin+"/load", bytes.NewReader(cfg))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("caddy: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("caddy rejected config (%d): %s", resp.StatusCode, b)
	}
	return nil
}

func (c *Client) build(routes []Route) ([]byte, error) {
	u, err := url.Parse(c.Admin)
	if err != nil {
		return nil, err
	}
	sort.SliceStable(routes, func(i, j int) bool { return routes[i].Host < routes[j].Host })
	var rs []any
	for _, r := range routes {
		if r.Host == "" || r.Upstream == "" {
			continue
		}
		match := map[string]any{"host": []string{r.Host}}
		if len(r.Paths) > 0 {
			match["path"] = r.Paths
		}
		rs = append(rs, map[string]any{
			"match": []any{match},
			"handle": []any{
				// Compress text responses (HTML, JS, CSS, JSON); Caddy skips already-encoded ones.
				map[string]any{"handler": "encode", "encodings": map[string]any{"zstd": map[string]any{}, "gzip": map[string]any{}}, "prefer": []string{"zstd", "gzip"}},
				map[string]any{"handler": "reverse_proxy", "upstreams": []any{map[string]any{"dial": r.Upstream}}},
			},
			"terminal": true,
		})
		if len(r.Paths) > 0 {
			// Anything else on a path-restricted host is a 404.
			rs = append(rs, map[string]any{
				"match":    []any{map[string]any{"host": []string{r.Host}}},
				"handle":   []any{map[string]any{"handler": "static_response", "status_code": 404}},
				"terminal": true,
			})
		}
	}
	if rs == nil {
		rs = []any{}
	}
	issuer := map[string]any{"module": "acme"}
	if c.Email != "" {
		issuer["email"] = c.Email
	}
	cfg := map[string]any{
		// Keep the admin endpoint where it is, or we lose control of Caddy.
		"admin": map[string]any{"listen": u.Host},
		"apps": map[string]any{
			"http": map[string]any{"servers": map[string]any{
				"veronica": map[string]any{"listen": []string{":443", ":80"}, "routes": rs},
			}},
			"tls": map[string]any{"automation": map[string]any{
				"policies": []any{map[string]any{"issuers": []any{issuer}}},
			}},
		},
	}
	return json.Marshal(cfg)
}
