import { useCallback, useEffect, useRef, useState } from "react";
import { Mail, UserPlus, Users } from "lucide-react";
import { OgAlert, OgBadge, OgButton, OgDialog, OgEmptyState, OgInput, OgSelect } from "@og-ui/react";
import { AccessLevels, withLevel } from "@/components/AccessLevels";
import { SecretCopyBox } from "@/components/EntityChips";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { accessSentence, can, LEVELS, type Things } from "@/lib/access";
import { api } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { askBeforeClose, keepOpen, useEscape } from "@/lib/escape";
import { useStreamer } from "@/lib/streamer";
import { ago, dialogFocus, errorText } from "@/lib/utils";
import type { DBListResp, GrantInfo, MeInfo, Person, Project, TeamInvite, TeamResp } from "@/types";

const ROLES = { owner: "Owner", admin: "Admin", member: "Member" };
const LIST = "og-surface divide-y divide-[var(--og-color-divider)] !rounded-[var(--og-radius-md)] list-none m-0 p-0";

function summary(role: string, grants: GrantInfo[], things: Things): string {
  if (role !== "member") return "Everything";
  const parts = grants.flatMap((g) => {
    const name = things[g.kind].find((t) => t.id === g.id)?.name;
    return name ? [`${name}: ${LEVELS[g.kind].find(([v]) => v === g.level)?.[1]}`] : [];
  });
  return parts.length ? parts.join(" · ") : "No access yet";
}

const until = (ts: string) => {
  const h = Math.max(1, Math.round((new Date(ts).getTime() - Date.now()) / 3_600_000));
  return `expires in ${h} hour${h === 1 ? "" : "s"}`;
};

export function TeamPage({ me, refreshKey, onToast }: { me: MeInfo; refreshKey: number; onToast: (msg: string, bad?: boolean) => void }) {
  const st = useStreamer();
  const confirmDialog = useConfirm();
  const [team, setTeam] = useState<TeamResp | null>(null);
  const [things, setThings] = useState<Things>({ project: [], database: [] });
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<Person | "new" | null>(null);
  const [link, setLink] = useState<{ name: string; token: string; reset: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      const [t, p, d] = await Promise.all([api<TeamResp>("GET", "/api/team"), api<Project[]>("GET", "/api/projects"), api<DBListResp>("GET", "/api/databases")]);
      setTeam(t);
      setThings({ project: p, database: d.databases ?? [] });
      setErr("");
    } catch (ex) {
      setErr(errorText(ex));
    }
  }, []);
  useEffect(() => void load(), [load, refreshKey]);

  const cancel = async (i: TeamInvite) => {
    const { confirmed } = await confirmDialog({
      title: `Cancel the link for ${i.name}?`,
      description: "The link stops working at once. You can create a new one later.",
      confirmLabel: "Cancel link",
      cancelLabel: "Keep it",
      variant: "danger",
    });
    if (!confirmed) return;
    try {
      await api("DELETE", `/api/team/invites/${i.id}`);
      onToast(`Link for ${i.name} cancelled`);
    } catch (ex) {
      onToast(errorText(ex), true);
    }
    void load();
  };

  if (err) return <OgAlert variant="danger" role="alert" title="Could not load the team">{err}</OgAlert>;
  if (!team) return <PageSkeleton cards={2} />;

  return (
    <div>
      <PageHeader
        title="Team"
        breadcrumbs={[{ label: "Settings", href: "#/settings" }, { label: "Team" }]}
        sub="Everyone who can sign in, and what they can reach."
        actions={
          <OgButton variant="primary" onClick={() => setOpen("new")}>
            <UserPlus className="w-4 h-4" aria-hidden="true" />
            Invite person
          </OgButton>
        }
      />

      <SectionTitle icon={<Users className="w-3.5 h-3.5 text-arc" />}>People</SectionTitle>
      <ul className={LIST}>
        {team.people.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-3 p-3">
            <div className="min-w-0 flex-1 basis-60">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-sm">{st.user(p.username)}</span>
                <OgBadge>{ROLES[p.role]}</OgBadge>
                {p.id === me.id && <OgBadge>You</OgBadge>}
                {p.disabled && <OgBadge variant="danger">Disabled</OgBadge>}
                {p.role !== "member" && !p.twoFactor && <OgBadge variant="warning">Two-factor login not set up</OgBadge>}
              </div>
              {p.email && <div className="text-xs text-muted break-words">{st.enabled ? "••••••" : p.email}</div>}
              <div className="text-xs text-muted">{summary(p.role, p.grants, things)}</div>
              <div className="text-xs text-muted">{p.lastSeenAt.startsWith("0001") ? "Never signed in" : `Last seen ${ago(p.lastSeenAt)}`}</div>
            </div>
            {p.canChange && (
              <OgButton size="sm" aria-label={`Manage ${p.username}`} onClick={() => setOpen(p)}>
                Manage
              </OgButton>
            )}
          </li>
        ))}
      </ul>

      <SectionTitle icon={<Mail className="w-3.5 h-3.5 text-gold" />}>Open links</SectionTitle>
      {team.invites.length === 0 ? (
        <OgEmptyState compact title="No open links" description="An invite or reset link shows up here until it is used, for up to 72 hours." />
      ) : (
        <ul className={LIST}>
          {team.invites.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-3 p-3">
              <div className="min-w-0 flex-1 basis-60">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-sm">{i.name}</span>
                  <OgBadge>{i.kind === "reset" ? "New password" : `Invite · ${ROLES[i.role]}`}</OgBadge>
                </div>
                {i.email && <div className="text-xs text-muted break-words">{st.enabled ? "••••••" : i.email}</div>}
                {i.kind === "join" && <div className="text-xs text-muted">{summary(i.role, i.grants, things)}</div>}
                <div className="text-xs text-muted">
                  {i.createdBy && `From ${st.user(i.createdBy)}, `}
                  {until(i.expiresAt)}
                </div>
              </div>
              {i.canCancel && (
                <OgButton size="sm" aria-label={`Cancel the link for ${i.name}`} onClick={() => void cancel(i)}>
                  Cancel
                </OgButton>
              )}
            </li>
          ))}
        </ul>
      )}

      {open && (
        <PersonDialog
          key={open === "new" ? "new" : open.id}
          person={open === "new" ? null : open}
          things={things}
          onClose={() => setOpen(null)}
          onDone={(text, l) => {
            setOpen(null);
            if (text) onToast(text);
            if (l) setLink(l);
            void load();
          }}
        />
      )}
      {link && (
        <OgDialog open onOpenChange={(o) => !o && setLink(null)} title={link.reset ? `Reset link for ${link.name}` : `Invite for ${link.name}`}>
          <div className="flex flex-col gap-4">
            <p className="text-sm m-0">
              Send this link to {link.name} yourself. It works once, for 72 hours, and you can't see it again after closing this. Anyone who has the link can use it.
            </p>
            <SecretCopyBox value={`${location.origin}/#/join/${link.token}`} onCopied={() => onToast("Link copied")} />
            <OgButton variant="primary" className="self-end" onClick={() => setLink(null)}>Done</OgButton>
          </div>
        </OgDialog>
      )}
    </div>
  );
}

/** Invite someone, or change what they can reach. */
function PersonDialog({
  person,
  things,
  onClose,
  onDone,
}: {
  person: Person | null;
  things: Things;
  onClose: () => void;
  onDone: (toast: string, link?: { name: string; token: string; reset: boolean }) => void;
}) {
  const confirmDialog = useConfirm();
  const [name, setName] = useState("");
  const [email, setEmail] = useState(person?.email ?? "");
  const [role, setRole] = useState<string>(person?.role ?? "member");
  const [grants, setGrants] = useState<GrantInfo[]>(person?.grants ?? []);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const url = person && `/api/team/members/${person.id}`;
  const form = useRef<HTMLFormElement | null>(null);

  const access = (r: string, gs: GrantInfo[]) => (r === "member" ? gs.map((g) => `${g.kind} ${g.id} ${g.level}`).sort().join() : r);
  const dirty = !!name.trim() || email.trim() !== (person?.email ?? "") || access(role, grants) !== access(person?.role ?? "member", person?.grants ?? []);

  /** Asks before unsaved changes are lost. */
  const mayDiscard = async () => {
    if (!dirty) return true;
    const { confirmed } = await confirmDialog({
      title: "Discard your changes?",
      description: person ? `What ${person.username} can reach stays as it was.` : "No link has been created yet.",
      confirmLabel: "Discard",
      cancelLabel: "Keep editing",
      variant: "danger",
    });
    return confirmed;
  };
  const close = async () => {
    if (busy) return;
    if (await mayDiscard()) onClose();
    else keepOpen(form.current);
  };
  // While busy the password check may be open on top, and Escape belongs to that.
  useEscape(busy ? null : () => void close());

  const latestClose = useRef(close);
  latestClose.current = close;
  useEffect(() => {
    if (!dirty) return;
    const here = location.hash;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    const onHash = (e: Event) => {
      e.stopImmediatePropagation(); // stay on the page until the question is answered
      history.pushState(null, "", here);
      void latestClose.current();
    };
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("hashchange", onHash, true);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("hashchange", onHash, true);
    };
  }, [dirty]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr("");
    try {
      await fn();
    } catch (ex) {
      setErr(errorText(ex));
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      if (person) {
        await api("PUT", url!, { ...person, email, role, grants });
        return onDone(`Saved ${person.username}`);
      }
      const { token } = await api<{ token: string }>("POST", "/api/team/invites", { name, email, role, grants });
      onDone("", { name: name.trim(), token, reset: false });
    });

  const reset = async () => {
    if (!(await mayDiscard())) return;
    const { confirmed, checked } = await confirmDialog({
      title: `Create a reset link for ${person!.username}?`,
      description: "They choose a new password with it, which signs them out everywhere else. Until then the old password keeps working.",
      checkbox: person!.twoFactor ? { label: "They lost their phone too: turn off two-factor login" } : undefined,
      confirmLabel: "Create link",
    });
    if (!confirmed) return;
    await run(async () => {
      const { token } = await api<{ token: string }>("POST", `${url}/reset`, { twoFactor: checked });
      onDone("", { name: person!.username, token, reset: true });
    });
  };

  const setDisabled = async (disabled: boolean) => {
    if (!(await mayDiscard())) return;
    if (disabled) {
      const { confirmed } = await confirmDialog({
        title: `Disable ${person!.username}?`,
        description: "They are signed out at once and can't sign in. Claude and other apps they connected are disconnected. You can turn the account back on later.",
        confirmLabel: "Disable",
        variant: "danger",
      });
      if (!confirmed) return;
    }
    await run(async () => {
      await api("PUT", url!, { ...person, disabled });
      onDone(`${person!.username} is ${disabled ? "disabled" : "active again"}`);
    });
  };

  const remove = async () => {
    const { confirmed } = await confirmDialog({
      title: `Remove ${person!.username}?`,
      description: "They are signed out at once, and Claude and other apps they connected are disconnected. The account is deleted; what they did stays in the audit log.",
      confirmLabel: "Remove",
      variant: "danger",
    });
    if (!confirmed) return;
    await run(async () => {
      await api("DELETE", url!);
      onDone(`Removed ${person!.username}`);
    });
  };

  const rows = (kind: GrantInfo["kind"]) =>
    things[kind].map((t) => ({ id: t.id, name: t.name, level: grants.find((g) => g.kind === kind && g.id === t.id)?.level ?? "" }));

  return (
    <OgDialog
      open
      {...askBeforeClose(() => void close())}
      title={person ? person.username : "Invite person"}
      className="og-dialog--lg"
    >
      <form
        ref={form}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="flex flex-col gap-4"
      >
        {!person && (
          <OgInput ref={dialogFocus} label="Name" hint="So you know who the link is for. They pick their own username." required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
        )}
        <OgInput label="Email (optional)" type="email" autoComplete="off" hint="Only shown on this page. Veronica sends nothing to it." maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
        <OgSelect
          label="Role"
          value={role}
          onChange={(e) => setRole(e.target.value)}
          disabled={!can("team.admins")}
          hint={role === "admin" ? "Can do everything except manage other admins. Has to set up two-factor login." : "Sees only the projects and databases you pick below."}
        >
          <option value="member">Member</option>
          <option value="admin">Admin</option>
        </OgSelect>
        {role === "member" && (
          <>
            {things.project.length > 0 && (
              <fieldset className="flex flex-col gap-2 border-0 m-0 p-0 min-w-0">
                <legend className="text-sm font-medium mb-1">Projects</legend>
                <p className="text-xs text-muted m-0">View shows builds and logs. Deploy also ships and rolls back. Manage also changes env values and settings.</p>
                <AccessLevels kind="project" rows={rows("project")} disabled={busy} onChange={(id, l) => setGrants(withLevel(grants, "project", id, l))} />
              </fieldset>
            )}
            {things.database.length > 0 && (
              <fieldset className="flex flex-col gap-2 border-0 m-0 p-0 min-w-0">
                <legend className="text-sm font-medium mb-1">Databases</legend>
                <p className="text-xs text-muted m-0">Read works only if the connection uses a database user that can't write. Write also makes and downloads backups.</p>
                <AccessLevels kind="database" rows={rows("database")} disabled={busy} onChange={(id, l) => setGrants(withLevel(grants, "database", id, l))} />
              </fieldset>
            )}
          </>
        )}
        <p className="text-sm m-0 break-words" aria-live="polite">{accessSentence(person?.username ?? name, role, grants, things)}</p>
        {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
        <div className="flex justify-end gap-2">
          <OgButton disabled={busy} onClick={() => void close()}>Cancel</OgButton>
          <OgButton variant="primary" type="submit" loading={busy}>{person ? "Save access" : "Create link"}</OgButton>
        </div>
        {person && (
          <div className="flex flex-wrap gap-2 border-t border-[var(--og-color-divider)] pt-4">
            {!person.disabled && <OgButton size="sm" disabled={busy} onClick={() => void reset()}>Create reset link</OgButton>}
            <OgButton size="sm" disabled={busy} onClick={() => void setDisabled(!person.disabled)}>{person.disabled ? "Turn back on" : "Disable"}</OgButton>
            <OgButton size="sm" variant="danger" className="ml-auto" disabled={busy} onClick={() => void remove()}>Remove</OgButton>
          </div>
        )}
      </form>
    </OgDialog>
  );
}
