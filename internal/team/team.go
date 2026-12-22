// Package team holds the people who can sign in: the owner, whose password lives in
// deploy/.env, and everyone the owner adds. It is one JSON file, data/team.json, kept
// apart from state.json because an older Veronica would drop fields it doesn't know.
package team

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/OmkarLande/veronica/internal/secure"
)

const (
	Owner  = "owner"
	Admin  = "admin"
	Member = "member"

	// IDPrefix starts every user ID. Tokens from before teams hold a username instead.
	IDPrefix = "u_"
)

var ErrNotFound = errors.New("no such person")

type User struct {
	ID           string    `json:"id"` // random, never reused
	Username     string    `json:"username"`
	Email        string    `json:"email,omitempty"` // optional, only shown on the Team page
	Role         string    `json:"role"`
	PasswordHash string    `json:"passwordHash,omitempty"` // empty for the owner: the hash stays in .env
	EnvCheck     string    `json:"envCheck,omitempty"`     // owner: fingerprint of the .env hash, to notice a new password
	Epoch        int       `json:"epoch"`                  // raising it ends every session
	Disabled     bool      `json:"disabled,omitempty"`
	TOTPSecret   string    `json:"totpSecret,omitempty"` // encrypted; empty until two-factor login is set up
	TOTPLastStep int64     `json:"totpLastStep,omitempty"`
	RecoveryHash []string  `json:"recoveryHash,omitempty"` // one per unused recovery code
	Grants       []Grant   `json:"grants,omitempty"`       // members only
	LastSeenAt   time.Time `json:"lastSeenAt"`
	CreatedBy    string    `json:"createdBy"`
	CreatedAt    time.Time `json:"createdAt"`
	UpdatedAt    time.Time `json:"updatedAt"`
}

func (u User) HasTwoFactor() bool { return u.TOTPSecret != "" }

// MustSetUpTwoFactor: the owner and admins can't work without two-factor login.
func (u User) MustSetUpTwoFactor() bool { return u.Role != Member && !u.HasTwoFactor() }

// Actor is who a request acts for: a person, and the MCP client they use, if any.
type Actor struct {
	User  User
	Via   string    // "" for the dashboard, else the MCP client's name
	Write bool      // false for a read-only MCP connection
	At    time.Time // dashboard only: when the password was last entered
}

// Label is how the actor reads in lists: "raj", or "raj via Claude".
func (a Actor) Label() string {
	if a.Via == "" {
		return a.User.Username
	}
	return a.User.Username + " via " + a.Via
}

type Store struct {
	mu   sync.Mutex
	path string
	keys *secure.Keys
	mod  time.Time // time and size of the file as last read or written
	size int64

	Users   []User   `json:"users"`
	Invites []Invite `json:"invites"`
}

// Open reads the team file and makes the owner match deploy/.env.
func Open(dataDir string, keys *secure.Keys, ownerName, ownerHash string) (*Store, error) {
	s := &Store{path: filepath.Join(dataDir, "team.json"), keys: keys}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.reload(); err != nil {
		return nil, err
	}
	sum := sha256.Sum256([]byte(ownerHash))
	check := hex.EncodeToString(sum[:])
	now := time.Now().UTC()
	i := slices.IndexFunc(s.Users, func(u User) bool { return u.Role == Owner })
	if i < 0 {
		s.Users = append(s.Users, User{ID: IDPrefix + secure.RandomToken(8), Username: ownerName, Role: Owner,
			EnvCheck: check, CreatedBy: "system", CreatedAt: now, UpdatedAt: now})
		return s, s.save()
	}
	o := &s.Users[i]
	if o.Username == ownerName && o.EnvCheck == check {
		return s, nil
	}
	if o.EnvCheck != check {
		o.Epoch++ // a new password in .env ends old sessions
	}
	o.Username, o.EnvCheck, o.UpdatedAt = ownerName, check, now
	return s, s.save()
}

// reload reads the file if it changed since we last touched it: `veronica reset-2fa`
// edits it from another process. The caller holds the lock.
func (s *Store) reload() error {
	st, err := os.Stat(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if st.ModTime().Equal(s.mod) && st.Size() == s.size { // size too: some disks keep times in 2s steps
		return nil
	}
	b, err := os.ReadFile(s.path)
	if err != nil {
		return err
	}
	var f Store
	if err := json.Unmarshal(b, &f); err != nil {
		return err
	}
	s.Users, s.Invites, s.mod, s.size = f.Users, f.Invites, st.ModTime(), st.Size()
	return nil
}

func (s *Store) save() error {
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, s.path); err != nil {
		return err
	}
	if st, err := os.Stat(s.path); err == nil {
		s.mod, s.size = st.ModTime(), st.Size()
	}
	return nil
}

func (s *Store) find(ok func(User) bool) (User, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.reload() != nil {
		return User{}, false
	}
	i := slices.IndexFunc(s.Users, ok)
	if i < 0 {
		return User{}, false
	}
	return s.Users[i], true
}

func (s *Store) Get(id string) (User, bool) {
	return s.find(func(u User) bool { return u.ID == id })
}

func (s *Store) ByName(name string) (User, bool) {
	return s.find(func(u User) bool { return strings.EqualFold(u.Username, name) })
}

func (s *Store) Owner() User {
	u, _ := s.find(func(u User) bool { return u.Role == Owner })
	return u
}

// update changes one person and saves; nothing changes if fn or the save fails.
func (s *Store) update(id string, fn func(*User) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.reload(); err != nil {
		return err
	}
	i := slices.IndexFunc(s.Users, func(u User) bool { return u.ID == id })
	if i < 0 {
		return ErrNotFound
	}
	old := s.Users[i]
	next := old
	next.RecoveryHash = slices.Clone(old.RecoveryHash) // callers hold copies that share these slices
	next.Grants = slices.Clone(old.Grants)
	if err := fn(&next); err != nil {
		return err
	}
	s.Users[i] = next
	if err := s.save(); err != nil {
		s.Users[i] = old
		return err
	}
	return nil
}

// Seen notes that a person is active, at most once every five minutes.
func (s *Store) Seen(u User) {
	if time.Since(u.LastSeenAt) < 5*time.Minute {
		return
	}
	_ = s.update(u.ID, func(u *User) error { u.LastSeenAt = time.Now().UTC(); return nil })
}

// SignOut ends every session of a person.
func (s *Store) SignOut(id string) error {
	return s.update(id, func(u *User) error {
		u.Epoch++
		u.UpdatedAt = time.Now().UTC()
		return nil
	})
}
