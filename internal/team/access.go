package team

import (
	"slices"
	"time"
)

// Perm names one thing someone may do. Roles and access levels map to permissions here,
// in code: a permission only means something once a route checks it.
type Perm string

const (
	ProjectView         Perm = "project.view"
	ProjectDeploy       Perm = "project.deploy"
	ProjectDeployCustom Perm = "project.deploy.custom" // any branch, a chosen commit, extra env
	ProjectEnv          Perm = "project.env"
	ProjectEdit         Perm = "project.edit"
	ProjectPlace        Perm = "project.place" // where the code comes from, where it runs and what builds it
	ProjectAdmin        Perm = "project.admin"
	DBRead              Perm = "db.read"
	DBWrite             Perm = "db.write"
	DBAdmin             Perm = "db.admin"
	InfraManage         Perm = "infra.manage"
	AuditView           Perm = "audit.view"
	TeamManage          Perm = "team.manage"
	TeamAdmins          Perm = "team.admins" // owner only
)

// Kinds of things a Member gets access to.
const (
	Project  = "project"
	Database = "database"
)

// Grant is a Member's access to one project or database.
type Grant struct {
	Kind      string    `json:"kind"`
	ID        string    `json:"id"`
	Level     string    `json:"level"`
	CreatedBy string    `json:"createdBy"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// levels are the access levels of each kind, lowest first. Each includes the ones before it.
var levels = map[string][]string{
	Project:  {"view", "deploy", "manage"},
	Database: {"read", "write"},
}

// needs is the level that first allows a permission. Anything missing here is for admins.
var needs = map[Perm]struct{ kind, level string }{
	ProjectView:         {Project, "view"},
	ProjectDeploy:       {Project, "deploy"},
	ProjectDeployCustom: {Project, "manage"},
	ProjectEnv:          {Project, "manage"},
	ProjectEdit:         {Project, "manage"},
	DBRead:              {Database, "read"},
	DBWrite:             {Database, "write"},
}

// ValidLevel reports whether kind has that access level.
func ValidLevel(kind, level string) bool { return slices.Contains(levels[kind], level) }

// LevelFor is the access level a Member needs for p, or "" if only admins have it.
func LevelFor(p Perm) string { return needs[p].level }

// Level is the person's access level on one project or database, "" for none.
func (u User) Level(kind, id string) string {
	for _, g := range u.Grants {
		if g.Kind == kind && g.ID == id {
			return g.Level
		}
	}
	return ""
}

func includes(kind, have, want string) bool {
	h, w := slices.Index(levels[kind], have), slices.Index(levels[kind], want)
	return w >= 0 && h >= w
}

// Can reports whether the person may do p. id is the project or database it is about,
// or "" for things that aren't about one.
func (u User) Can(p Perm, id string) bool {
	if all, ok := u.byRole(p); ok {
		return all
	}
	n, ok := needs[p]
	return ok && id != "" && includes(n.kind, u.Level(n.kind, id), n.level)
}

// CanAny reports whether there is anything the person may do p on.
func (u User) CanAny(p Perm) bool {
	if all, ok := u.byRole(p); ok {
		return all
	}
	n, ok := needs[p]
	return ok && slices.ContainsFunc(u.Grants, func(g Grant) bool { return g.Kind == n.kind && includes(n.kind, g.Level, n.level) })
}

// byRole answers for roles that don't depend on grants; ok is false for a Member.
func (u User) byRole(p Perm) (allowed, ok bool) {
	switch {
	case u.Disabled || p == "":
		return false, true
	case u.Role == Owner:
		return true, true
	case u.Role == Admin:
		return p != TeamAdmins, true
	case u.Role == Member:
		return false, false
	}
	return false, true
}

// DropGrants removes everyone's access to a deleted project or database.
func (s *Store) DropGrants(kind, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.reload(); err != nil {
		return err
	}
	changed := false
	for i := range s.Users {
		u := &s.Users[i]
		kept := []Grant{} // a new slice: callers hold copies that share the old one
		for _, g := range u.Grants {
			if g.Kind != kind || g.ID != id {
				kept = append(kept, g)
			}
		}
		if len(kept) != len(u.Grants) {
			u.Grants, u.UpdatedAt, changed = kept, time.Now().UTC(), true
		}
	}
	if !changed {
		return nil
	}
	return s.save()
}
