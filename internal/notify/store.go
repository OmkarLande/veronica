package notify

import (
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/store"
)

// Channel is one place alerts go to.
type Channel struct {
	ID        string    `json:"id"`
	ProjectID string    `json:"projectId,omitempty"` // empty = global
	Name      string    `json:"name"`
	Type      string    `json:"type"` // discord | webhook | telegram | email
	Endpoint  string    `json:"-"`    // a Discord URL is itself a secret
	Secret    string    `json:"-"`    // bot token, SMTP password or bearer token
	Username  string    `json:"username,omitempty"`
	Sender    string    `json:"sender,omitempty"`
	Target    string    `json:"target,omitempty"` // telegram chat ID or email recipient
	Template  string    `json:"template,omitempty"`
	CreatedBy string    `json:"createdBy"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// Setting switches one event on or off. No row means the next level decides.
type Setting struct {
	ProjectID string    `json:"projectId,omitempty"` // empty = global
	EventID   string    `json:"eventId"`
	Enabled   bool      `json:"enabled"`
	CreatedBy string    `json:"createdBy"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type diskChannel struct {
	Channel
	EndpointEnc string `json:"endpointEnc,omitempty"`
	SecretEnc   string `json:"secretEnc,omitempty"`
}

type disk struct {
	Channels []diskChannel `json:"notification_channels"`
	Settings []Setting     `json:"notification_settings"`
}

var ErrNotFound = errors.New("no such channel")

// Store keeps both tables in data/notifications.json.
type Store struct {
	mu       sync.RWMutex
	path     string
	keys     *secure.Keys
	channels []Channel
	settings []Setting
}

// Open reads the tables. The first time, it copies what older versions kept in
// state.json; that copy stays there, so going back to an older version keeps alerts working.
func Open(dataDir string, keys *secure.Keys, st *store.Store, owner string) (*Store, error) {
	s := &Store{path: filepath.Join(dataDir, "notifications.json"), keys: keys}
	b, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		s.copyOld(st, owner)
		return s, s.save()
	}
	if err != nil {
		return nil, err
	}
	var d disk
	if err := json.Unmarshal(b, &d); err != nil {
		return nil, err
	}
	for _, dc := range d.Channels {
		c := dc.Channel
		if c.Endpoint, err = keys.Decrypt(dc.EndpointEnc); err != nil {
			return nil, err
		}
		if c.Secret, err = keys.Decrypt(dc.SecretEnc); err != nil {
			return nil, err
		}
		s.channels = append(s.channels, c)
	}
	s.settings = d.Settings
	return s, nil
}

func (s *Store) copyOld(st *store.Store, owner string) {
	now := time.Now().UTC()
	for _, a := range st.Accounts("notify") {
		s.channels = append(s.channels, Channel{ID: a.ID, ProjectID: a.Project, Name: a.Name, Type: a.Type, Endpoint: a.Endpoint, Secret: a.Secret,
			Username: a.AccessKey, Sender: a.From, Target: a.Target, Template: a.Template, CreatedBy: owner, CreatedAt: a.CreatedAt, UpdatedAt: now})
	}
	add := func(project string, events map[string]bool) {
		for _, k := range slices.Sorted(maps.Keys(events)) {
			s.settings = append(s.settings, Setting{ProjectID: project, EventID: k, Enabled: events[k], CreatedBy: owner, CreatedAt: now, UpdatedAt: now})
		}
	}
	add("", st.Settings().Notify)
	for _, p := range st.Projects() {
		add(p.ID, p.Notify.Events)
	}
}

// save must be called with the write lock held.
func (s *Store) save() error {
	d := disk{Channels: []diskChannel{}, Settings: s.settings}
	for _, c := range s.channels {
		dc := diskChannel{Channel: c}
		var err error
		if dc.EndpointEnc, err = s.keys.Encrypt(c.Endpoint); err != nil {
			return err
		}
		if dc.SecretEnc, err = s.keys.Encrypt(c.Secret); err != nil {
			return err
		}
		d.Channels = append(d.Channels, dc)
	}
	b, err := json.MarshalIndent(d, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

// Channels lists a project's own channels, or the global ones for "".
func (s *Store) Channels(projectID string) []Channel {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []Channel{}
	for _, c := range s.channels {
		if c.ProjectID == projectID {
			out = append(out, c)
		}
	}
	return out
}

// Channel finds a channel, but only among those of projectID.
func (s *Store) Channel(projectID, id string) (Channel, error) {
	for _, c := range s.Channels(projectID) {
		if c.ID == id {
			return c, nil
		}
	}
	return Channel{}, ErrNotFound
}

// ErrNameTaken means the project, or the global list, already has a channel called that.
var ErrNameTaken = errors.New("you already have a notification channel with that name")

// Save adds c (made by user ID by) when it has no ID yet, else replaces that channel.
func (s *Store) Save(c Channel, by string) (Channel, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now, at := time.Now().UTC(), -1
	for i, x := range s.channels {
		if x.ProjectID != c.ProjectID {
			continue
		}
		if x.ID == c.ID {
			at = i
		} else if strings.EqualFold(x.Name, c.Name) {
			return c, ErrNameTaken
		}
	}
	c.UpdatedAt = now
	switch {
	case c.ID == "":
		c.ID, c.CreatedBy, c.CreatedAt = secure.RandomToken(6), by, now
		s.channels = append(s.channels, c)
	case at < 0:
		return c, ErrNotFound
	default:
		c.CreatedBy, c.CreatedAt = s.channels[at].CreatedBy, s.channels[at].CreatedAt
		s.channels[at] = c
	}
	return c, s.save()
}

func (s *Store) Delete(projectID, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := len(s.channels)
	s.channels = slices.DeleteFunc(s.channels, func(c Channel) bool { return c.ProjectID == projectID && c.ID == id })
	if len(s.channels) == n {
		return ErrNotFound
	}
	return s.save()
}

// Settings are the switches saved for a project, or the global ones for "".
func (s *Store) Settings(projectID string) map[string]bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := map[string]bool{}
	for _, x := range s.settings {
		if x.ProjectID == projectID {
			out[x.EventID] = x.Enabled
		}
	}
	return out
}

// SetSettings saves switches. With replace, events left out go back to the next level's choice.
func (s *Store) SetSettings(projectID string, events map[string]bool, replace bool, by string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now, seen, kept := time.Now().UTC(), map[string]bool{}, []Setting{}
	for _, x := range s.settings {
		if x.ProjectID == projectID {
			on, given := events[x.EventID]
			if !given && replace {
				continue
			}
			if given && on != x.Enabled {
				x.Enabled, x.UpdatedAt = on, now
			}
			seen[x.EventID] = true
		}
		kept = append(kept, x)
	}
	for _, k := range slices.Sorted(maps.Keys(events)) {
		if !seen[k] {
			kept = append(kept, Setting{ProjectID: projectID, EventID: k, Enabled: events[k], CreatedBy: by, CreatedAt: now, UpdatedAt: now})
		}
	}
	s.settings = kept
	return s.save()
}

// DeleteProject removes a deleted project's channels and switches.
func (s *Store) DeleteProject(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.channels = slices.DeleteFunc(s.channels, func(c Channel) bool { return c.ProjectID == id })
	s.settings = slices.DeleteFunc(s.settings, func(x Setting) bool { return x.ProjectID == id })
	return s.save()
}

// Enabled reports whether an event is on: the project's switch, else the global one, else
// the event's default. Events nobody can switch (test) are always on.
func (s *Store) Enabled(projectID, event string) bool {
	if projectID != "" {
		if on, ok := s.Settings(projectID)[event]; ok {
			return on
		}
	}
	if on, ok := s.Settings("")[event]; ok {
		return on
	}
	k, known := Kinds[event]
	return k.DefaultOn || !known
}

// Route returns the channels an event goes to: the project's own if it has any, else the
// global ones. template, if set, replaces each channel's wording.
func (s *Store) Route(projectID, template, event string) []Channel {
	if !s.Enabled(projectID, event) {
		return nil
	}
	out := s.Channels(projectID)
	if len(out) == 0 && projectID != "" {
		out = s.Channels("")
	}
	if template != "" {
		for i := range out {
			out[i].Template = template
		}
	}
	return out
}
