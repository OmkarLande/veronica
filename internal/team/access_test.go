package team

import "testing"

func TestPermissionMatrix(t *testing.T) {
	member := func(kind, level string) User {
		return User{Role: Member, Grants: []Grant{{Kind: kind, ID: "x", Level: level}}}
	}
	view, deploy, manage := member(Project, "view"), member(Project, "deploy"), member(Project, "manage")
	read, write := member(Database, "read"), member(Database, "write")
	admin, owner, none := User{Role: Admin}, User{Role: Owner}, User{Role: Member}
	allowed := map[Perm][]User{
		ProjectView: {view, deploy, manage, admin}, ProjectDeploy: {deploy, manage, admin},
		ProjectDeployCustom: {manage, admin}, ProjectEnv: {manage, admin}, ProjectEdit: {manage, admin},
		ProjectPlace: {admin}, ProjectAdmin: {admin}, InfraManage: {admin}, AuditView: {admin}, TeamManage: {admin},
		TeamAdmins: {}, DBRead: {read, write, admin}, DBWrite: {write, admin}, DBAdmin: {admin},
	}
	people := []User{view, deploy, manage, read, write, admin, none}
	key := func(u User) string {
		if len(u.Grants) > 0 {
			return u.Role + " " + u.Grants[0].Level
		}
		return u.Role
	}
	for p, who := range allowed {
		ok := map[string]bool{}
		for _, u := range who {
			ok[key(u)] = true
		}
		for _, u := range people {
			if got := u.Can(p, "x"); got != ok[key(u)] {
				t.Errorf("%s on its own item: %s = %v", key(u), p, got)
			}
			if got := u.CanAny(p); got != ok[key(u)] {
				t.Errorf("%s anywhere: %s = %v", key(u), p, got)
			}
			if u.Role == Member && (u.Can(p, "other") || u.Can(p, "")) {
				t.Errorf("%s reaches another item with %s", key(u), p)
			}
			u.Disabled = true
			if u.Can(p, "x") || u.CanAny(p) {
				t.Errorf("disabled %s has %s", key(u), p)
			}
		}
		if !owner.Can(p, "x") {
			t.Errorf("owner lacks %s", p)
		}
	}
	if (User{Role: "root"}).Can(ProjectView, "x") || member(Project, "god").Can(ProjectView, "x") || owner.Can("", "x") {
		t.Error("an unknown role, level or permission allows something")
	}
}
