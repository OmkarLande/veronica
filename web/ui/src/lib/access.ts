import type { GrantInfo, MeInfo } from "@/types";

export type Things = Record<GrantInfo["kind"], { id: string; name: string }[]>;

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

const VERBS: Record<string, string> = { view: "view", deploy: "deploy", manage: "manage", read: "read", write: "write to" };

/** What someone will be able to do, as a sentence: "Raj can deploy donna and view engineerfeed." */
export function accessSentence(name: string, role: string, grants: GrantInfo[], things: Things): string {
  const who = name.trim() || "This person";
  if (role !== "member") return `${who} can do everything except manage other admins.`;
  const parts = (["project", "database"] as const).flatMap((kind) =>
    things[kind].flatMap((t) => {
      const level = grants.find((g) => g.kind === kind && g.id === t.id)?.level;
      return level ? [`${VERBS[level]} ${t.name}`] : [];
    })
  );
  if (!parts.length) return `${who} can sign in but sees no projects or databases yet.`;
  const last = parts.pop();
  return `${who} can ${parts.length ? `${parts.join(", ")} and ${last}` : last}.`;
}

export const isAdmin = () => can("infra.manage");
