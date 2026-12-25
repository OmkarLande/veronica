// Package config loads Veronica's settings from environment variables.
package config

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type Config struct {
	Addr              string // where the dashboard/API listens, e.g. ":7070"
	DataDir           string // must be the SAME absolute path on the host and in the container
	AdminUser         string
	AdminPasswordHash string
	SecretKey         []byte // 32 bytes, derived from VERONICA_SECRET_KEY
	CaddyAdmin        string // e.g. http://172.30.250.2:2019 ("" disables routing)
	DashboardDomain   string // optional: serve the dashboard through Caddy on this domain
	HooksDomain       string // optional: public domain that only exposes /hooks/*
	DashboardUpstream string // how Caddy reaches Veronica, e.g. veronica:7070
	ACMEEmail         string
	AppNetwork        string // docker network shared by Caddy and every app
	PublicURL         string // used to show webhook URLs, e.g. https://vero.example.com
	SecureCookie      bool
	AllowHTTPRepos    bool // dev/LAN only: allow http:// git URLs
	MaxBuilds         int  // how many builds may run at once
}

func Load() (*Config, error) {
	c := &Config{
		Addr:              env("VERONICA_ADDR", ":7070"),
		DataDir:           env("VERONICA_DATA", "/opt/veronica/data"),
		AdminUser:         env("VERONICA_ADMIN_USER", "admin"),
		AdminPasswordHash: os.Getenv("VERONICA_ADMIN_PASSWORD_HASH"),
		CaddyAdmin:        strings.TrimRight(os.Getenv("VERONICA_CADDY_ADMIN"), "/"),
		DashboardDomain:   os.Getenv("VERONICA_DOMAIN"),
		HooksDomain:       os.Getenv("VERONICA_HOOKS_DOMAIN"),
		DashboardUpstream: env("VERONICA_DASHBOARD_UPSTREAM", "veronica:7070"),
		ACMEEmail:         os.Getenv("VERONICA_ACME_EMAIL"),
		AppNetwork:        env("VERONICA_NETWORK", "veronica"),
		PublicURL:         strings.TrimRight(os.Getenv("VERONICA_PUBLIC_URL"), "/"),
		SecureCookie:      env("VERONICA_SECURE_COOKIE", "true") != "false",
		AllowHTTPRepos:    os.Getenv("VERONICA_ALLOW_HTTP_REPOS") == "true",
		MaxBuilds:         maxBuilds(os.Getenv("VERONICA_MAX_BUILDS")),
	}
	if c.AdminPasswordHash == "" {
		return nil, errors.New("VERONICA_ADMIN_PASSWORD_HASH is required (generate one with: veronica hash-password)")
	}
	raw := os.Getenv("VERONICA_SECRET_KEY")
	if raw == "" {
		return nil, errors.New("VERONICA_SECRET_KEY is required (generate one with: veronica gen-key)")
	}
	key, err := decodeKey(raw)
	if err != nil {
		return nil, err
	}
	c.SecretKey = key
	if !filepath.IsAbs(c.DataDir) {
		return nil, fmt.Errorf("VERONICA_DATA must be an absolute path, got %q", c.DataDir)
	}
	return c, nil
}

func maxBuilds(v string) int {
	if n, err := strconv.Atoi(v); err == nil && n > 0 {
		return n
	}
	return 2
}

func decodeKey(raw string) ([]byte, error) {
	if b, err := hex.DecodeString(raw); err == nil && len(b) >= 32 {
		return b[:32], nil
	}
	if b, err := base64.StdEncoding.DecodeString(raw); err == nil && len(b) >= 32 {
		return b[:32], nil
	}
	if len(raw) < 32 {
		return nil, errors.New("VERONICA_SECRET_KEY is too short; use `veronica gen-key`")
	}
	sum := sha256.Sum256([]byte(raw))
	return sum[:], nil
}

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}
