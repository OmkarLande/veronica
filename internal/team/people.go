package team

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/OmkarLande/veronica/internal/secure"
)

// Kinds of one-time links.
const (
	Join  = "join"
	Reset = "reset"
)

const inviteTTL = 72 * time.Hour

var (
	ErrInvite   = errors.New("This link was already used, cancelled or is older than 72 hours. Ask for a new one.")
	ErrUsername = errors.New("Use 2 to 32 lowercase letters, numbers, dots or dashes, starting with a letter.")
	ErrTaken    = errors.New("That username is taken.")
	ErrStale    = errors.New("Someone else changed this person in the meantime. Reload and try again.")

	usernameRe = regexp.MustCompile(`^[a-z][a-z0-9.-]{1,31}$`)
	reserved   = []string{"system", "veronica"} // names the audit log uses for Veronica itself
)

// Invite is a one-time link: to join, or to choose a new password.
type Invite struct {
	ID             string    `json:"id"`
	Name           string    `json:"name"` // who it is for
	Email          string    `json:"email,omitempty"`
	TokenHash      string    `json:"tokenHash"`
	Kind           string    `json:"kind"`
	UserID         string    `json:"userId,omitempty"`         // reset only
	ClearTwoFactor bool      `json:"clearTwoFactor,omitempty"` // reset only: the phone is lost too
	Role           string    `json:"role,omitempty"`
	Grants         []Grant   `json:"grants,omitempty"`
	ExpiresAt      time.Time `json:"expiresAt"`
	CreatedBy      string    `json:"createdBy"`
	CreatedAt      time.Time `json:"createdAt"`
	UpdatedAt      time.Time `json:"updatedAt"`
}

func hashToken(t string) string {
	h := sha256.Sum256([]byte(t)) // random token: no slow hash needed
	return hex.EncodeToString(h[:])
}

// change edits the lists and saves; nothing changes if fn or the save fails. fn must
// replace Grants slices, not write into them: callers hold copies that share them.
func (s *Store) change(fn func(now time.Time) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.reload(); err != nil {
		return err
	}
	users, invites := slices.Clone(s.Users), slices.Clone(s.Invites)
	err := fn(time.Now().UTC())
	if err == nil {
		err = s.save()
	}
	if err != nil {
		s.Users, s.Invites = users, invites
	}
	return err
}

// person finds someone who can be changed; the owner can't. The caller holds the lock.
func (s *Store) person(id string) (*User, error) {
	i := slices.IndexFunc(s.Users, func(u User) bool { return u.ID == id && u.Role != Owner })
	if i < 0 {
		return nil, ErrNotFound
	}
	return &s.Users[i], nil
}

func (s *Store) dropInvites(drop func(Invite) bool) {
	s.Invites = slices.DeleteFunc(slices.Clone(s.Invites), drop)
}

// People lists everyone, the owner first.
func (s *Store) People() []User {
	s.mu.Lock()
	defer s.mu.Unlock()
	_ = s.reload()
	return slices.Clone(s.Users)
}

// OpenInvites lists the links that still work.
func (s *Store) OpenInvites() []Invite {
	s.mu.Lock()
	defer s.mu.Unlock()
	_ = s.reload()
	now := time.Now()
	return slices.DeleteFunc(slices.Clone(s.Invites), func(i Invite) bool { return now.After(i.ExpiresAt) })
}

// AddInvite saves a link and returns its token, which is not kept.
func (s *Store) AddInvite(inv Invite, by string) (token string, err error) {
	token = secure.RandomToken(32)
	return token, s.change(func(now time.Time) error {
		s.dropInvites(func(o Invite) bool {
			return now.After(o.ExpiresAt) || inv.Kind == Reset && o.UserID == inv.UserID // one reset link per person
		})
		inv.ID, inv.TokenHash, inv.ExpiresAt = secure.RandomToken(8), hashToken(token), now.Add(inviteTTL)
		inv.CreatedBy, inv.CreatedAt, inv.UpdatedAt = by, now, now
		inv.Grants = stamp(nil, inv.Grants, by, now)
		s.Invites = append(s.Invites, inv)
		return nil
	})
}

func (s *Store) CancelInvite(id string) error {
	return s.change(func(time.Time) error {
		n := len(s.Invites)
		s.dropInvites(func(i Invite) bool { return i.ID == id })
		if len(s.Invites) == n {
			return ErrInvite
		}
		return nil
	})
}

// Invite returns the open link with this token.
func (s *Store) Invite(token string) (Invite, bool) {
	h := hashToken(token)
	for _, i := range s.OpenInvites() {
		if i.TokenHash == h {
			return i, true
		}
	}
	return Invite{}, false
}

// CheckUsername says whether a new person can have this name.
func (s *Store) CheckUsername(name string) error {
	if !usernameRe.MatchString(name) {
		return ErrUsername
	}
	if _, taken := s.ByName(name); taken || slices.Contains(reserved, name) {
		return ErrTaken
	}
	return nil
}

// Accept uses up a link: it creates the invited account, or sets the new password.
func (s *Store) Accept(token, username, passwordHash string) (User, error) {
	var out User
	h := hashToken(token)
	err := s.change(func(now time.Time) error {
		i := slices.IndexFunc(s.Invites, func(i Invite) bool { return i.TokenHash == h && now.Before(i.ExpiresAt) })
		if i < 0 {
			return ErrInvite
		}
		inv := s.Invites[i]
		s.dropInvites(func(o Invite) bool { return o.ID == inv.ID })
		if inv.Kind == Reset {
			u, err := s.person(inv.UserID)
			if err != nil || u.Disabled || u.Role != inv.Role {
				return ErrInvite
			}
			setPassword(u, passwordHash, now)
			if inv.ClearTwoFactor {
				u.TOTPSecret, u.TOTPLastStep, u.RecoveryHash = "", 0, nil
			}
			out = *u
			return nil
		}
		if slices.ContainsFunc(s.Users, func(u User) bool { return strings.EqualFold(u.Username, username) }) {
			return ErrTaken
		}
		out = User{ID: IDPrefix + secure.RandomToken(8), Username: username, Email: inv.Email, Role: inv.Role, PasswordHash: passwordHash,
			Grants: inv.Grants, CreatedBy: inv.CreatedBy, CreatedAt: now, UpdatedAt: now}
		s.Users = append(s.Users, out)
		return nil
	})
	return out, err
}

func setPassword(u *User, hash string, now time.Time) {
	u.PasswordHash, u.UpdatedAt = hash, now
	u.Epoch++ // ends every open session
}

// SetPassword changes someone's own password and ends their other sessions.
func (s *Store) SetPassword(id, hash string) (User, error) {
	var out User
	err := s.change(func(now time.Time) error {
		u, err := s.person(id)
		if err != nil {
			return err
		}
		setPassword(u, hash, now)
		s.dropInvites(func(i Invite) bool { return i.UserID == id })
		out = *u
		return nil
	})
	return out, err
}

// SetAccess saves someone's role, email, grants and whether they are disabled. seen is the
// UpdatedAt the change is based on, so an old page can't bring back access someone removed.
func (s *Store) SetAccess(id, role, email string, grants []Grant, disabled bool, seen time.Time, by string) error {
	return s.change(func(now time.Time) error {
		u, err := s.person(id)
		if err != nil {
			return err
		}
		if !u.UpdatedAt.Equal(seen) {
			return ErrStale
		}
		if role != Member {
			grants = nil
		}
		if disabled && !u.Disabled {
			u.Epoch++
		}
		// A link made for less power must not open an account with more, and someone who
		// lost admin rights must not keep a link that lets them back in.
		if role != u.Role || disabled {
			s.dropInvites(func(i Invite) bool { return i.UserID == id || i.CreatedBy == id })
		}
		u.Role, u.Email, u.Grants, u.Disabled, u.UpdatedAt = role, email, stamp(u.Grants, grants, by, now), disabled, now
		return nil
	})
}

// Remove deletes a person, and the links for them or made by them.
func (s *Store) Remove(id string) error {
	return s.change(func(time.Time) error {
		if _, err := s.person(id); err != nil {
			return err
		}
		s.Users = slices.DeleteFunc(slices.Clone(s.Users), func(u User) bool { return u.ID == id })
		s.dropInvites(func(i Invite) bool { return i.UserID == id || i.CreatedBy == id })
		return nil
	})
}

// stamp fills in who gave each grant and when, keeping what is known from before.
func stamp(old, next []Grant, by string, now time.Time) []Grant {
	out := []Grant{}
	for _, g := range next {
		n := Grant{Kind: g.Kind, ID: g.ID, Level: g.Level, CreatedBy: by, CreatedAt: now, UpdatedAt: now}
		if i := slices.IndexFunc(old, func(o Grant) bool { return o.Kind == g.Kind && o.ID == g.ID }); i >= 0 {
			n.CreatedBy, n.CreatedAt = old[i].CreatedBy, old[i].CreatedAt
			if old[i].Level == g.Level {
				n.UpdatedAt = old[i].UpdatedAt
			}
		}
		out = append(out, n)
	}
	return out
}

// DropGrants removes everyone's access to a deleted project or database.
func (s *Store) DropGrants(kind, id string) error {
	without := func(gs []Grant) []Grant {
		return slices.DeleteFunc(slices.Clone(gs), func(g Grant) bool { return g.Kind == kind && g.ID == id })
	}
	return s.change(func(now time.Time) error {
		for i := range s.Users {
			u := &s.Users[i]
			if kept := without(u.Grants); len(kept) != len(u.Grants) {
				u.Grants, u.UpdatedAt = kept, now
			}
		}
		for i := range s.Invites {
			s.Invites[i].Grants = without(s.Invites[i].Grants)
		}
		return nil
	})
}
