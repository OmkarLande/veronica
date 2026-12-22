import type { GrantInfo, MeInfo } from "@/types";

/** Access levels, lowest first. Each includes the ones before it. Same as internal/team/access.go. */
export const LEVELS: Record<GrantInfo["kind"], [string, string][]> = {
  project: [["view", "View"], ["deploy", "Deploy"], ["manage", "Manage"]],
  database: [["read", "Read"], ["write", "Write"]],
};

// The level that first allows something. Anything else needs an admin.
const NEEDS: Record<string, [GrantInfo["kind"], string]> = {
  "project.view": ["project", "view"],
  "project.deploy": ["project", "deploy"],
  "project.deploy.custom": ["project", "manage"],
  "project.env": ["project", "manage"],
  "project.edit": ["project", "manage"],
  "db.read": ["database", "read"],
  "db.write": ["database", "write"],
};

let me: Pick<MeInfo, "role" | "grants"> | null = null;
/** App calls this on every render, before anything asks. */
export const setAccess = (m: MeInfo | null) => void (me = m);

/** Whether to show a control. Only for comfort: the server checks every request itself. */
export function can(permission: string, id = ""): boolean {
  if (!me) return false;
  if (me.role !== "member") return permission !== "team.admins" || me.role === "owner";
  const need = NEEDS[permission];
  const level = need && me.grants.find((g) => g.kind === need[0] && g.id === id)?.level;
  if (!level) return false;
  const rank = (l: string) => LEVELS[need[0]].findIndex(([x]) => x === l);
  return rank(level) >= rank(need[1]);
}

export const isAdmin = () => can("infra.manage");
