// Package render is a small client for the Render REST API (api.render.com/v1):
// services, deploys, trigger deploy, suspend/resume and rollback.
package render

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

var ErrNoToken = errors.New("Render is not connected (Settings → Accounts)")

type Client struct {
	Token string
	Base  string // default https://api.render.com/v1 (overridable for tests)
	HTTP  *http.Client
}

type Service struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Type      string `json:"type"` // web_service | static_site | private_service | background_worker | cron_job
	Repo      string `json:"repo"`
	Branch    string `json:"branch"`
	URL       string `json:"url"`
	Region    string `json:"region"`
	Runtime   string `json:"runtime"` // docker | node | python | ...
	Suspended bool   `json:"suspended"`
	UpdatedAt string `json:"updatedAt"`
	Dashboard string `json:"dashboardUrl"`
}

type Deploy struct {
	ID         string `json:"id"`
	Status     string `json:"status"` // created | build_in_progress | update_in_progress | live | deactivated | build_failed | update_failed | canceled
	Trigger    string `json:"trigger"`
	Commit     string `json:"commit"`
	Message    string `json:"message"`
	CreatedAt  string `json:"createdAt"`
	FinishedAt string `json:"finishedAt"`
}

func (c *Client) base() string {
	if c.Base != "" {
		return strings.TrimRight(c.Base, "/")
	}
	return "https://api.render.com/v1"
}

func (c *Client) do(ctx context.Context, method, path string, q url.Values, body any, into any) error {
	if c.Token == "" {
		return ErrNoToken
	}
	u := c.base() + path
	if len(q) > 0 {
		u += "?" + q.Encode()
	}
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, u, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	hc := c.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 30 * time.Second}
	}
	resp, err := hc.Do(req)
	if err != nil {
		return fmt.Errorf("render: %w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if resp.StatusCode >= 300 {
		var e struct {
			Message string `json:"message"`
		}
		if json.Unmarshal(raw, &e) == nil && e.Message != "" {
			return fmt.Errorf("render %d: %s", resp.StatusCode, e.Message)
		}
		return fmt.Errorf("render: HTTP %d", resp.StatusCode)
	}
	if into != nil && len(raw) > 0 {
		return json.Unmarshal(raw, into)
	}
	return nil
}

// Owner returns the account (user or team) name the key belongs to.
func (c *Client) Owner(ctx context.Context) (string, error) {
	var r []struct {
		Owner struct {
			Name  string `json:"name"`
			Email string `json:"email"`
		} `json:"owner"`
	}
	if err := c.do(ctx, "GET", "/owners", url.Values{"limit": {"1"}}, nil, &r); err != nil {
		return "", err
	}
	if len(r) == 0 {
		return "", errors.New("render: no workspace for this key")
	}
	if r[0].Owner.Email != "" {
		return r[0].Owner.Name + " (" + r[0].Owner.Email + ")", nil
	}
	return r[0].Owner.Name, nil
}

func (c *Client) Services(ctx context.Context) ([]Service, error) {
	var r []struct {
		Service struct {
			ID             string `json:"id"`
			Name           string `json:"name"`
			Type           string `json:"type"`
			Repo           string `json:"repo"`
			Branch         string `json:"branch"`
			Suspended      string `json:"suspended"`
			UpdatedAt      string `json:"updatedAt"`
			DashboardURL   string `json:"dashboardUrl"`
			ServiceDetails struct {
				URL     string `json:"url"`
				Region  string `json:"region"`
				Env     string `json:"env"`
				Runtime string `json:"runtime"`
			} `json:"serviceDetails"`
		} `json:"service"`
	}
	if err := c.do(ctx, "GET", "/services", url.Values{"limit": {"100"}}, nil, &r); err != nil {
		return nil, err
	}
	out := make([]Service, 0, len(r))
	for _, x := range r {
		s := x.Service
		out = append(out, Service{
			ID: s.ID, Name: s.Name, Type: s.Type, Repo: strings.TrimPrefix(s.Repo, "https://github.com/"), Branch: s.Branch,
			URL: s.ServiceDetails.URL, Region: s.ServiceDetails.Region, Runtime: first(s.ServiceDetails.Runtime, s.ServiceDetails.Env),
			Suspended: s.Suspended == "suspended", UpdatedAt: s.UpdatedAt, Dashboard: s.DashboardURL,
		})
	}
	return out, nil
}

func (c *Client) Deploys(ctx context.Context, serviceID string, limit int) ([]Deploy, error) {
	var r []struct {
		Deploy struct {
			ID         string `json:"id"`
			Status     string `json:"status"`
			Trigger    string `json:"trigger"`
			CreatedAt  string `json:"createdAt"`
			FinishedAt string `json:"finishedAt"`
			Commit     struct {
				ID      string `json:"id"`
				Message string `json:"message"`
			} `json:"commit"`
		} `json:"deploy"`
	}
	if err := c.do(ctx, "GET", "/services/"+url.PathEscape(serviceID)+"/deploys", url.Values{"limit": {fmt.Sprint(limit)}}, nil, &r); err != nil {
		return nil, err
	}
	out := make([]Deploy, 0, len(r))
	for _, x := range r {
		d := x.Deploy
		out = append(out, Deploy{ID: d.ID, Status: d.Status, Trigger: d.Trigger, Commit: d.Commit.ID,
			Message: strings.SplitN(d.Commit.Message, "\n", 2)[0], CreatedAt: d.CreatedAt, FinishedAt: d.FinishedAt})
	}
	return out, nil
}

// Deploy triggers a new deploy of the service's branch head.
func (c *Client) Deploy(ctx context.Context, serviceID string) (string, error) {
	var r struct {
		ID string `json:"id"`
	}
	err := c.do(ctx, "POST", "/services/"+url.PathEscape(serviceID)+"/deploys", nil, map[string]any{}, &r)
	return r.ID, err
}

func (c *Client) Suspend(ctx context.Context, serviceID string) error {
	return c.do(ctx, "POST", "/services/"+url.PathEscape(serviceID)+"/suspend", nil, nil, nil)
}

func (c *Client) Resume(ctx context.Context, serviceID string) error {
	return c.do(ctx, "POST", "/services/"+url.PathEscape(serviceID)+"/resume", nil, nil, nil)
}

// ServiceName returns a service's name (used to confirm a delete).
func (c *Client) ServiceName(ctx context.Context, serviceID string) (string, error) {
	var r struct {
		Name string `json:"name"`
	}
	if err := c.do(ctx, "GET", "/services/"+url.PathEscape(serviceID), nil, nil, &r); err != nil {
		return "", err
	}
	return r.Name, nil
}

// Delete permanently removes the service with its deploys and settings.
func (c *Client) Delete(ctx context.Context, serviceID string) error {
	return c.do(ctx, "DELETE", "/services/"+url.PathEscape(serviceID), nil, nil, nil)
}

// Rollback redeploys an earlier deploy of the service.
func (c *Client) Rollback(ctx context.Context, serviceID, deployID string) error {
	return c.do(ctx, "POST", "/services/"+url.PathEscape(serviceID)+"/rollback", nil, map[string]string{"deployId": deployID}, nil)
}

func first(v ...string) string {
	for _, s := range v {
		if s != "" {
			return s
		}
	}
	return ""
}
