// Package oauth is Veronica's OAuth 2.1 authorization server for MCP clients
// (Claude.ai, Claude Desktop/mobile, Claude Code): Dynamic Client
// Registration (RFC 7591), authorization code + PKCE S256, refresh-token
// rotation. Tokens are stored only as SHA-256 hashes.
package oauth

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/OmkarLande/veronica/internal/secure"
)

const (
	ScopeRead  = "veronica:read"
	ScopeWrite = "veronica:write"

	AccessTTL  = time.Hour
	RefreshTTL = 30 * 24 * time.Hour
	CodeTTL    = 5 * time.Minute
	maxClients = 50
)

type Client struct {
	ID           string    `json:"id"`
	Name         string    `json:"name"`
	RedirectURIs []string  `json:"redirectUris"`
	SecretHash   string    `json:"secretHash,omitempty"`
	CreatedAt    time.Time `json:"createdAt"`
}

type token struct {
	Hash      string    `json:"hash"`
	Kind      string    `json:"kind"` // access | refresh; a teammate's start with memberKind
	ClientID  string    `json:"clientId"`
	User      string    `json:"user"` // user ID
	Scope     string    `json:"scope"`
	ExpiresAt time.Time `json:"expiresAt"`
	CreatedAt time.Time `json:"createdAt"`
}

// memberKind marks tokens of anyone but the owner. A Veronica from before teams treats
// every token it knows as a full admin, so after a downgrade it must not know these.
const memberKind = "member-"

func (t *token) is(kind string) bool { return t.Kind == kind || t.Kind == memberKind+kind }

type code struct {
	clientID, redirectURI, challenge, scope, user string
	expires                                       time.Time
}

// Grant is what a valid access token resolves to.
type Grant struct {
	ClientID   string
	ClientName string
	User       string
	Scope      string
}

func (g Grant) CanWrite() bool { return HasScope(g.Scope, ScopeWrite) }

type Server struct {
	mu      sync.Mutex
	path    string
	Clients map[string]*Client `json:"clients"`
	Tokens  []*token           `json:"tokens"`
	codes   map[string]*code
	extra   []string // extra allowed redirect URI prefixes
	owner   string   // the owner's user ID
}

func Open(dataDir string, extraRedirects []string) (*Server, error) {
	s := &Server{path: filepath.Join(dataDir, "oauth.json"), Clients: map[string]*Client{}, codes: map[string]*code{}, extra: extraRedirects}
	b, err := os.ReadFile(s.path)
	if err == nil {
		if err := json.Unmarshal(b, s); err != nil {
			return nil, err
		}
		if s.Clients == nil {
			s.Clients = map[string]*Client{}
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return s, nil
}

func (s *Server) save() error {
	// drop expired tokens while we're here
	now := time.Now()
	kept := s.Tokens[:0]
	for _, t := range s.Tokens {
		if t.ExpiresAt.After(now) {
			kept = append(kept, t)
		}
	}
	s.Tokens = kept
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func hash(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

// ---------------------------------------------------------------- redirect URIs

// AllowedRedirect: Claude's hosted callbacks, loopback (Claude Code / local
// clients), plus any configured extra prefixes.
func (s *Server) AllowedRedirect(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Fragment != "" || u.User != nil {
		return false
	}
	switch raw {
	case "https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback":
		return true
	}
	if u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1") {
		return true
	}
	for _, p := range s.extra {
		if p != "" && strings.HasPrefix(raw, p) {
			return true
		}
	}
	return false
}

// ---------------------------------------------------------------- registration

type RegisterRequest struct {
	ClientName              string   `json:"client_name"`
	RedirectURIs            []string `json:"redirect_uris"`
	TokenEndpointAuthMethod string   `json:"token_endpoint_auth_method"`
	GrantTypes              []string `json:"grant_types"`
	ResponseTypes           []string `json:"response_types"`
	Scope                   string   `json:"scope"`
}

type RegisterResponse struct {
	ClientID                string   `json:"client_id"`
	ClientSecret            string   `json:"client_secret,omitempty"`
	ClientIDIssuedAt        int64    `json:"client_id_issued_at"`
	ClientSecretExpiresAt   int64    `json:"client_secret_expires_at"`
	ClientName              string   `json:"client_name"`
	RedirectURIs            []string `json:"redirect_uris"`
	GrantTypes              []string `json:"grant_types"`
	ResponseTypes           []string `json:"response_types"`
	TokenEndpointAuthMethod string   `json:"token_endpoint_auth_method"`
	Scope                   string   `json:"scope"`
}

func (s *Server) Register(req RegisterRequest) (*RegisterResponse, error) {
	if len(req.RedirectURIs) == 0 || len(req.RedirectURIs) > 10 {
		return nil, errors.New("redirect_uris required")
	}
	for _, r := range req.RedirectURIs {
		if !s.AllowedRedirect(r) {
			return nil, errors.New("redirect_uri not allowed: " + r)
		}
	}
	name := strings.TrimSpace(req.ClientName)
	if name == "" {
		name = "MCP client"
	}
	if len(name) > 80 {
		name = name[:80]
	}
	method := req.TokenEndpointAuthMethod
	switch method {
	case "", "none":
		method = "none"
	case "client_secret_post", "client_secret_basic":
	default:
		return nil, errors.New("unsupported token_endpoint_auth_method")
	}
	c := &Client{ID: "vero_" + secure.RandomToken(12), Name: name, RedirectURIs: req.RedirectURIs, CreatedAt: time.Now().UTC()}
	resp := &RegisterResponse{
		ClientID: c.ID, ClientIDIssuedAt: c.CreatedAt.Unix(), ClientName: name, RedirectURIs: req.RedirectURIs,
		GrantTypes: []string{"authorization_code", "refresh_token"}, ResponseTypes: []string{"code"},
		TokenEndpointAuthMethod: method, Scope: ScopeRead + " " + ScopeWrite,
	}
	if method != "none" {
		secret := secure.RandomToken(24)
		c.SecretHash = hash(secret)
		resp.ClientSecret = secret
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneClients()
	s.Clients[c.ID] = c
	return resp, s.save()
}

// pruneClients removes the oldest registrations that never got a token, so
// open registration can't grow the file forever. Caller holds the lock.
func (s *Server) pruneClients() {
	if len(s.Clients) < maxClients {
		return
	}
	used := map[string]bool{}
	for _, t := range s.Tokens {
		used[t.ClientID] = true
	}
	var unused []*Client
	for _, c := range s.Clients {
		if !used[c.ID] {
			unused = append(unused, c)
		}
	}
	sort.Slice(unused, func(i, j int) bool { return unused[i].CreatedAt.Before(unused[j].CreatedAt) })
	for i := 0; i < len(unused) && len(s.Clients) >= maxClients; i++ {
		delete(s.Clients, unused[i].ID)
	}
}

func (s *Server) Client(id string) (*Client, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.Clients[id]
	if !ok {
		return nil, false
	}
	cp := *c
	return &cp, true
}

func (c *Client) HasRedirect(r string) bool {
	for _, x := range c.RedirectURIs {
		if x == r {
			return true
		}
	}
	return false
}

// ---------------------------------------------------------------- codes

func (s *Server) IssueCode(clientID, redirectURI, challenge, scope, user string) string {
	c := secure.RandomToken(24)
	s.mu.Lock()
	defer s.mu.Unlock()
	for k, v := range s.codes {
		if time.Now().After(v.expires) {
			delete(s.codes, k)
		}
	}
	s.codes[hash(c)] = &code{clientID: clientID, redirectURI: redirectURI, challenge: challenge, scope: scope, user: user, expires: time.Now().Add(CodeTTL)}
	return c
}

type TokenResponse struct {
	AccessToken  string `json:"access_token"`
	TokenType    string `json:"token_type"`
	ExpiresIn    int    `json:"expires_in"`
	RefreshToken string `json:"refresh_token"`
	Scope        string `json:"scope"`
}

// Error is an RFC 6749 token-endpoint error.
type Error struct{ Code, Description string }

func (e *Error) Error() string { return e.Code + ": " + e.Description }

func (s *Server) authClient(clientID, secret string) (*Client, *Error) {
	c, ok := s.Clients[clientID]
	if !ok {
		return nil, &Error{"invalid_client", "unknown client"}
	}
	if c.SecretHash != "" && subtle.ConstantTimeCompare([]byte(hash(secret)), []byte(c.SecretHash)) != 1 {
		return nil, &Error{"invalid_client", "bad client secret"}
	}
	return c, nil
}

// ExchangeCode redeems an authorization code (single use) with PKCE.
func (s *Server) ExchangeCode(clientID, secret, rawCode, redirectURI, verifier string) (*TokenResponse, *Error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, e := s.authClient(clientID, secret); e != nil {
		return nil, e
	}
	k := hash(rawCode)
	c, ok := s.codes[k]
	delete(s.codes, k) // single use, even on failure
	if !ok || time.Now().After(c.expires) {
		return nil, &Error{"invalid_grant", "code is invalid or expired"}
	}
	if c.clientID != clientID || c.redirectURI != redirectURI {
		return nil, &Error{"invalid_grant", "client or redirect_uri mismatch"}
	}
	if len(verifier) < 43 || len(verifier) > 128 {
		return nil, &Error{"invalid_grant", "code_verifier must be 43–128 chars"}
	}
	sum := sha256.Sum256([]byte(verifier))
	if base64.RawURLEncoding.EncodeToString(sum[:]) != c.challenge {
		return nil, &Error{"invalid_grant", "PKCE verification failed"}
	}
	return s.issue(clientID, c.user, c.scope)
}

// Refresh rotates a refresh token. active says whether a user ID may still sign in.
func (s *Server) Refresh(clientID, secret, refresh string, active func(user string) bool) (*TokenResponse, *Error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, e := s.authClient(clientID, secret); e != nil {
		return nil, e
	}
	h := hash(refresh)
	for i, t := range s.Tokens {
		if t.Hash == h && t.is("refresh") {
			if t.ClientID != clientID || time.Now().After(t.ExpiresAt) || !active(t.User) {
				return nil, &Error{"invalid_grant", "refresh token invalid"}
			}
			s.Tokens = append(s.Tokens[:i], s.Tokens[i+1:]...) // rotate: old one dies
			return s.issue(clientID, t.User, t.Scope)
		}
	}
	return nil, &Error{"invalid_grant", "refresh token invalid"}
}

// issue must be called with the lock held.
func (s *Server) issue(clientID, user, scope string) (*TokenResponse, *Error) {
	access, refresh := "vat_"+secure.RandomToken(32), "vrt_"+secure.RandomToken(32)
	now, prefix := time.Now().UTC(), ""
	if user != s.owner {
		prefix = memberKind
	}
	s.Tokens = append(s.Tokens,
		&token{Hash: hash(access), Kind: prefix + "access", ClientID: clientID, User: user, Scope: scope, ExpiresAt: now.Add(AccessTTL), CreatedAt: now},
		&token{Hash: hash(refresh), Kind: prefix + "refresh", ClientID: clientID, User: user, Scope: scope, ExpiresAt: now.Add(RefreshTTL), CreatedAt: now},
	)
	if err := s.save(); err != nil {
		return nil, &Error{"server_error", err.Error()}
	}
	return &TokenResponse{AccessToken: access, TokenType: "Bearer", ExpiresIn: int(AccessTTL.Seconds()), RefreshToken: refresh, Scope: scope}, nil
}

// AdoptLegacy gives tokens from before teams, which hold a username, to the owner. Only
// one person could sign in then. New tokens hold an ID starting with idPrefix. It must be
// called before tokens are issued: it also tells the server who the owner is.
func (s *Server) AdoptLegacy(idPrefix, ownerID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.owner = ownerID
	changed := false
	for _, t := range s.Tokens {
		if !strings.HasPrefix(t.User, idPrefix) {
			t.User, changed = ownerID, true
		}
	}
	if !changed {
		return nil
	}
	return s.save()
}

// Validate resolves a bearer access token.
func (s *Server) Validate(bearer string) (Grant, bool) {
	h := hash(bearer)
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, t := range s.Tokens {
		if t.Hash == h && t.is("access") && time.Now().Before(t.ExpiresAt) {
			name := t.ClientID
			if c, ok := s.Clients[t.ClientID]; ok {
				name = c.Name
			}
			return Grant{ClientID: t.ClientID, ClientName: name, User: t.User, Scope: t.Scope}, true
		}
	}
	return Grant{}, false
}

// ---------------------------------------------------------------- management

type ConnectedApp struct {
	ClientID  string    `json:"clientId"`
	Name      string    `json:"name"`
	Scope     string    `json:"scope"`
	Since     time.Time `json:"since"`
	ExpiresAt time.Time `json:"expiresAt"` // refresh token expiry
}

// Connected lists the clients a person has connected and that can still refresh.
func (s *Server) Connected(user string) []ConnectedApp {
	s.mu.Lock()
	defer s.mu.Unlock()
	by := map[string]*ConnectedApp{}
	now := time.Now()
	for _, t := range s.Tokens {
		if t.User != user || !t.is("refresh") || now.After(t.ExpiresAt) {
			continue
		}
		a, ok := by[t.ClientID]
		if !ok {
			name := t.ClientID
			if c, ok := s.Clients[t.ClientID]; ok {
				name = c.Name
			}
			a = &ConnectedApp{ClientID: t.ClientID, Name: name, Scope: t.Scope, Since: t.CreatedAt}
			by[t.ClientID] = a
		}
		if t.ExpiresAt.After(a.ExpiresAt) {
			a.ExpiresAt, a.Scope = t.ExpiresAt, t.Scope
		}
	}
	out := []ConnectedApp{}
	for _, a := range by {
		out = append(out, *a)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Since.After(out[j].Since) })
	return out
}

// Revoke ends one person's connection through a client. The client itself goes once
// nobody uses it.
func (s *Server) Revoke(clientID, user string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	kept, used := s.Tokens[:0], false
	for _, t := range s.Tokens {
		if t.ClientID != clientID || t.User != user {
			kept = append(kept, t)
			used = used || t.ClientID == clientID
		}
	}
	s.Tokens = kept
	if !used {
		delete(s.Clients, clientID)
	}
	for k, c := range s.codes {
		if c.clientID == clientID && c.user == user {
			delete(s.codes, k)
		}
	}
	return s.save()
}

// RevokeUser ends every connection of a person.
func (s *Server) RevokeUser(user string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	kept := s.Tokens[:0]
	for _, t := range s.Tokens {
		if t.User != user {
			kept = append(kept, t)
		}
	}
	s.Tokens = kept
	for k, c := range s.codes {
		if c.user == user {
			delete(s.codes, k)
		}
	}
	return s.save()
}

// HasScope reports whether a space-separated scope list contains want.
func HasScope(list, want string) bool {
	for _, s := range strings.Fields(list) {
		if s == want {
			return true
		}
	}
	return false
}
