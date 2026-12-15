// Package vercel is a small client for the Vercel REST API: projects,
// deployments, redeploy, instant rollback, promote and build logs.
package vercel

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

var ErrNoToken = errors.New("Vercel is not connected (Settings → Accounts)")

type Client struct {
	Token  string
	TeamID string
	Base   string // default https://api.vercel.com (overridable for tests)
	HTTP   *http.Client
}

type Project struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Framework string `json:"framework"`
	Repo      string `json:"repo"`
	ProdURL   string `json:"prodUrl"`
	UpdatedAt int64  `json:"updatedAt"`
	Paused    bool   `json:"paused"` // paused via Pause: not serving until resumed
}

type Deployment struct {
	ID                string `json:"id"`
	Name              string `json:"name"`
	URL               string `json:"url"`
	State             string `json:"state"`
	Target            string `json:"target"`
	Created           int64  `json:"created"`
	Branch            string `json:"branch"`
	Commit            string `json:"commit"`
	Message           string `json:"message"`
	Creator           string `json:"creator"`
	InspectorURL      string `json:"inspectorUrl"`
	RollbackCandidate bool   `json:"rollbackCandidate"`
}

type Event struct {
	Created int64  `json:"created"`
	Type    string `json:"type"`
	Text    string `json:"text"`
}

func (c *Client) base() string {
	if c.Base != "" {
		return strings.TrimRight(c.Base, "/")
	}
	return "https://api.vercel.com"
}

func (c *Client) do(ctx context.Context, method, path string, q url.Values, body any, into any) error {
	if c.Token == "" {
		return ErrNoToken
	}
	if q == nil {
		q = url.Values{}
	}
	if c.TeamID != "" {
		q.Set("teamId", c.TeamID)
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
	req.Header.Set("Content-Type", "application/json")
	hc := c.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 30 * time.Second}
	}
	resp, err := hc.Do(req)
	if err != nil {
		return fmt.Errorf("vercel: %w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if resp.StatusCode >= 300 {
		var e struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal(raw, &e) == nil && e.Error.Message != "" {
			return fmt.Errorf("vercel %d: %s", resp.StatusCode, e.Error.Message)
		}
		return fmt.Errorf("vercel: HTTP %d", resp.StatusCode)
	}
	if into != nil && len(raw) > 0 {
		return json.Unmarshal(raw, into)
	}
	return nil
}

// User returns the token owner's username (used to test the connection).
func (c *Client) User(ctx context.Context) (string, error) {
	var r struct {
		User struct {
			Username string `json:"username"`
			Email    string `json:"email"`
		} `json:"user"`
	}
	if err := c.do(ctx, "GET", "/v2/user", nil, nil, &r); err != nil {
		return "", err
	}
	return r.User.Username, nil
}

func (c *Client) Projects(ctx context.Context) ([]Project, error) {
	var r struct {
		Projects []struct {
			ID        string `json:"id"`
			Name      string `json:"name"`
			Framework string `json:"framework"`
			UpdatedAt int64  `json:"updatedAt"`
			Paused    bool   `json:"paused"`
			Link      struct {
				Type string `json:"type"`
				Org  string `json:"org"`
				Repo string `json:"repo"`
			} `json:"link"`
			Targets map[string]struct {
				Alias []string `json:"alias"`
				URL   string   `json:"url"`
			} `json:"targets"`
		} `json:"projects"`
	}
	if err := c.do(ctx, "GET", "/v10/projects", url.Values{"limit": {"100"}}, nil, &r); err != nil {
		return nil, err
	}
	out := make([]Project, 0, len(r.Projects))
	for _, p := range r.Projects {
		pr := Project{ID: p.ID, Name: p.Name, Framework: p.Framework, UpdatedAt: p.UpdatedAt, Paused: p.Paused}
		if p.Link.Repo != "" {
			pr.Repo = strings.Trim(p.Link.Org+"/"+p.Link.Repo, "/")
		}
		if t, ok := p.Targets["production"]; ok {
			if len(t.Alias) > 0 {
				pr.ProdURL = t.Alias[0]
			} else {
				pr.ProdURL = t.URL
			}
		}
		out = append(out, pr)
	}
	return out, nil
}

func (c *Client) Deployments(ctx context.Context, projectID string, limit int) ([]Deployment, error) {
	var r struct {
		Deployments []struct {
			UID          string `json:"uid"`
			ID           string `json:"id"`
			Name         string `json:"name"`
			URL          string `json:"url"`
			State        string `json:"state"`
			ReadyState   string `json:"readyState"`
			Target       string `json:"target"`
			Created      int64  `json:"created"`
			CreatedAt    int64  `json:"createdAt"`
			InspectorURL string `json:"inspectorUrl"`
			IsRollback   bool   `json:"isRollbackCandidate"`
			Creator      struct {
				Username string `json:"username"`
			} `json:"creator"`
			Meta map[string]any `json:"meta"`
		} `json:"deployments"`
	}
	q := url.Values{"limit": {fmt.Sprint(limit)}}
	if projectID != "" { // empty: every project of the account
		q.Set("projectId", projectID)
	}
	if err := c.do(ctx, "GET", "/v6/deployments", q, nil, &r); err != nil {
		return nil, err
	}
	out := make([]Deployment, 0, len(r.Deployments))
	for _, d := range r.Deployments {
		dep := Deployment{
			ID: first(d.UID, d.ID), Name: d.Name, URL: d.URL, State: first(d.State, d.ReadyState),
			Target: d.Target, Created: d.Created, InspectorURL: d.InspectorURL, Creator: d.Creator.Username,
			RollbackCandidate: d.IsRollback,
		}
		if dep.Created == 0 {
			dep.Created = d.CreatedAt
		}
		if dep.Target == "" {
			dep.Target = "preview"
		}
		dep.Branch, _ = d.Meta["githubCommitRef"].(string)
		dep.Commit, _ = d.Meta["githubCommitSha"].(string)
		msg, _ := d.Meta["githubCommitMessage"].(string)
		dep.Message = strings.SplitN(msg, "\n", 2)[0]
		out = append(out, dep)
	}
	return out, nil
}

// Redeploy rebuilds an existing deployment (same commit, same settings).
func (c *Client) Redeploy(ctx context.Context, deploymentID, name string, production bool) (string, error) {
	body := map[string]any{"name": name, "deploymentId": deploymentID}
	if production {
		body["target"] = "production"
	}
	var r struct {
		ID string `json:"id"`
	}
	err := c.do(ctx, "POST", "/v13/deployments", url.Values{"forceNew": {"1"}}, body, &r)
	return r.ID, err
}

// Rollback points production traffic at a previous production deployment.
func (c *Client) Rollback(ctx context.Context, projectID, deploymentID string) error {
	return c.do(ctx, "POST", "/v1/projects/"+url.PathEscape(projectID)+"/rollback/"+url.PathEscape(deploymentID),
		url.Values{"description": {"Rolled back from Veronica"}}, nil, nil)
}

// Promote makes a deployment (e.g. a preview) the production deployment.
func (c *Client) Promote(ctx context.Context, projectID, deploymentID string) error {
	return c.do(ctx, "POST", "/v10/projects/"+url.PathEscape(projectID)+"/promote/"+url.PathEscape(deploymentID), nil, nil, nil)
}

// Pause stops serving the project (Vercel's "pause project"); Unpause resumes it.
func (c *Client) Pause(ctx context.Context, projectID string) error {
	return c.do(ctx, "POST", "/v1/projects/"+url.PathEscape(projectID)+"/pause", nil, map[string]any{}, nil)
}

func (c *Client) Unpause(ctx context.Context, projectID string) error {
	return c.do(ctx, "POST", "/v1/projects/"+url.PathEscape(projectID)+"/unpause", nil, map[string]any{}, nil)
}

// Delete permanently removes the project with its deployments, domains and env.
func (c *Client) Delete(ctx context.Context, projectID string) error {
	return c.do(ctx, "DELETE", "/v9/projects/"+url.PathEscape(projectID), nil, nil, nil)
}

// Cancel stops a deployment that is still queued or building.
func (c *Client) Cancel(ctx context.Context, deploymentID string) error {
	return c.do(ctx, "PATCH", "/v12/deployments/"+url.PathEscape(deploymentID)+"/cancel", nil, nil, nil)
}

// ProjectDetail is what a migration needs to rebuild the project elsewhere.
type ProjectDetail struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	Framework        string `json:"framework"`
	RootDirectory    string `json:"rootDirectory"`
	BuildCommand     string `json:"buildCommand"`
	InstallCommand   string `json:"installCommand"`
	OutputDirectory  string `json:"outputDirectory"`
	NodeVersion      string `json:"nodeVersion"`
	RepoType         string `json:"repoType"` // github | gitlab | bitbucket
	Repo             string `json:"repo"`     // org/repo
	ProductionBranch string `json:"productionBranch"`
}

func (c *Client) Project(ctx context.Context, projectID string) (ProjectDetail, error) {
	var r struct {
		ID              string  `json:"id"`
		Name            string  `json:"name"`
		Framework       *string `json:"framework"`
		RootDirectory   *string `json:"rootDirectory"`
		BuildCommand    *string `json:"buildCommand"`
		InstallCommand  *string `json:"installCommand"`
		OutputDirectory *string `json:"outputDirectory"`
		NodeVersion     string  `json:"nodeVersion"`
		Link            struct {
			Type             string `json:"type"`
			Org              string `json:"org"`
			Repo             string `json:"repo"`
			ProductionBranch string `json:"productionBranch"`
		} `json:"link"`
	}
	if err := c.do(ctx, "GET", "/v9/projects/"+url.PathEscape(projectID), nil, nil, &r); err != nil {
		return ProjectDetail{}, err
	}
	s := func(p *string) string {
		if p == nil {
			return ""
		}
		return *p
	}
	d := ProjectDetail{ID: r.ID, Name: r.Name, Framework: s(r.Framework), RootDirectory: s(r.RootDirectory),
		BuildCommand: s(r.BuildCommand), InstallCommand: s(r.InstallCommand), OutputDirectory: s(r.OutputDirectory),
		NodeVersion: r.NodeVersion, RepoType: r.Link.Type, ProductionBranch: r.Link.ProductionBranch}
	if r.Link.Repo != "" {
		d.Repo = strings.Trim(r.Link.Org+"/"+r.Link.Repo, "/")
	}
	return d, nil
}

// Domains lists the project's domains (redirect-only ones excluded).
func (c *Client) Domains(ctx context.Context, projectID string) ([]string, error) {
	var r struct {
		Domains []struct {
			Name     string `json:"name"`
			Redirect string `json:"redirect"`
		} `json:"domains"`
	}
	if err := c.do(ctx, "GET", "/v9/projects/"+url.PathEscape(projectID)+"/domains", nil, nil, &r); err != nil {
		return nil, err
	}
	var out []string
	for _, d := range r.Domains {
		if d.Redirect == "" && !strings.HasSuffix(d.Name, ".vercel.app") {
			out = append(out, d.Name)
		}
	}
	return out, nil
}

// EnvVar is one project variable. Value is empty when Vercel won't return it
// (type "sensitive", or a legacy secret); Readable says whether it came back.
type EnvVar struct {
	Key      string   `json:"key"`
	Value    string   `json:"-"`
	Type     string   `json:"type"`
	Targets  []string `json:"targets"`
	Readable bool     `json:"readable"`
}

// Env returns the project's variables, decrypted where Vercel allows it.
func (c *Client) Env(ctx context.Context, projectID string) ([]EnvVar, error) {
	var r struct {
		Envs []struct {
			Key       string          `json:"key"`
			Value     string          `json:"value"`
			Type      string          `json:"type"`
			Target    json.RawMessage `json:"target"`
			Decrypted bool            `json:"decrypted"`
		} `json:"envs"`
	}
	if err := c.do(ctx, "GET", "/v10/projects/"+url.PathEscape(projectID)+"/env", url.Values{"decrypt": {"true"}}, nil, &r); err != nil {
		return nil, err
	}
	out := make([]EnvVar, 0, len(r.Envs))
	for _, e := range r.Envs {
		v := EnvVar{Key: e.Key, Type: e.Type, Value: e.Value}
		var many []string
		var one string
		if json.Unmarshal(e.Target, &many) == nil {
			v.Targets = many
		} else if json.Unmarshal(e.Target, &one) == nil && one != "" {
			v.Targets = []string{one}
		}
		v.Readable = e.Type != "sensitive" && e.Type != "secret" && (e.Type == "plain" || e.Decrypted || e.Value != "")
		if !v.Readable {
			v.Value = ""
		}
		out = append(out, v)
	}
	return out, nil
}

// ForTarget reports whether the variable applies to target (no targets = all).
func (e EnvVar) ForTarget(target string) bool {
	if len(e.Targets) == 0 {
		return true
	}
	for _, t := range e.Targets {
		if t == target {
			return true
		}
	}
	return false
}

// Events returns build log lines for a deployment.
func (c *Client) Events(ctx context.Context, deploymentID string) ([]Event, error) {
	var raw []struct {
		Type    string `json:"type"`
		Created int64  `json:"created"`
		Text    string `json:"text"`
		Payload struct {
			Text string `json:"text"`
			Date int64  `json:"date"`
		} `json:"payload"`
	}
	q := url.Values{"builds": {"1"}, "limit": {"-1"}, "direction": {"forward"}}
	if err := c.do(ctx, "GET", "/v3/deployments/"+url.PathEscape(deploymentID)+"/events", q, nil, &raw); err != nil {
		return nil, err
	}
	out := make([]Event, 0, len(raw))
	for _, e := range raw {
		text := first(e.Text, e.Payload.Text)
		if text == "" {
			continue
		}
		created := e.Created
		if created == 0 {
			created = e.Payload.Date
		}
		out = append(out, Event{Created: created, Type: e.Type, Text: text})
	}
	return out, nil
}

func first(v ...string) string {
	for _, s := range v {
		if s != "" {
			return s
		}
	}
	return ""
}
