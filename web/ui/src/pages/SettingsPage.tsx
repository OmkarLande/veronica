import { useCallback, useEffect, useState } from "react";
import {
  OgAlert,
  OgBadge,
  OgButton,
  OgCard,
  OgDialog,
  OgEmptyState,
  OgInput,
  OgSegmented,
  OgSwitch,
  useOgTheme,
} from "@og-ui/react";
import { Bell, Cloud, Cpu, EyeOff, HardDrive, KeyRound, LogOut, Pencil, Plus, Shield, SunMoon, Trash2, Users } from "lucide-react";
import { SecretCopyBox } from "@/components/EntityChips";
import { OgPasswordInput } from "@/components/OgPasswordInput";
import { NotifyChannels } from "@/components/NotifyChannels";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { BrandIcon } from "@/components/TechIcon";
import { TwoFactorSetup } from "@/components/TwoFactorSetup";
import { isAdmin } from "@/lib/access";
import { api } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { useStreamer } from "@/lib/streamer";
import { ago, cn, storage, dialogFocus } from "@/lib/utils";
import type { Account, AccountKind, MCPAppsResp, MeInfo, TeamResp } from "@/types";

const OG_THEMES = [
  { id: "clean", label: "Clean SaaS", desc: "Crisp borders & quiet hierarchy" },
  { id: "glass", label: "Glass", desc: "Frosted panels over vivid mesh" },
  { id: "liquid-glass", label: "Liquid Glass", desc: "Refractive optical specular glass" },
  { id: "neumorphism", label: "Neumorphism", desc: "Soft extruded tactile surfaces" },
  { id: "clay", label: "Clay", desc: "Plush sculpted matte depth" },
  { id: "brutal", label: "Brutal", desc: "Bold strokes & offset shadows" },
  { id: "aurora", label: "Aurora", desc: "Luminous ambient gradient mesh" },
] as const;

const KINDS: { kind: AccountKind; title: string; blurb: string; icon: React.ReactNode }[] = [
  {
    kind: "vercel",
    title: "Vercel",
    blurb: "Create a token at vercel.com → Account Settings → Tokens, scoped to your account or team. Add one per account.",
    icon: <BrandIcon name="vercel" className="w-4 h-4" />,
  },
  {
    kind: "render",
    title: "Render",
    blurb: "Create an API key at dashboard.render.com → Account Settings → API Keys. Add one per account.",
    icon: <Cloud className="w-4 h-4" />,
  },
  {
    kind: "storage",
    title: "Storage buckets",
    blurb: "Buckets you browse and edit in Storage (and over MCP). Needs s3:ListBucket, GetObject, PutObject and DeleteObject. No CORS setup: the browser talks to Veronica, never to S3.",
    icon: <HardDrive className="w-4 h-4" />,
  },
  {
    kind: "backup",
    title: "Backup buckets",
    blurb: "Where database backups go (AWS S3, Cloudflare R2, MinIO…). Each database picks one; the first is the default.",
    icon: <BrandIcon name="s3" className="w-4 h-4" />,
  },
];

const NOTIFY_EVENTS: { group: string; items: [string, string][] }[] = [
  { group: "Databases", items: [["backup_ok", "Backup succeeded"], ["backup_failed", "Backup failed"], ["db_write", "Write run on a database"]] },
  { group: "Projects", items: [["build_started", "Build started (commit author, env names)"], ["deploy_ok", "Build succeeded"], ["deploy_failed", "Build failed"]] },
  { group: "Services", items: [["down", "Down or unhealthy"], ["recovered", "Recovered"]] },
  { group: "Vercel / Render", items: [["cloud_started", "Build started"], ["cloud_ok", "Build succeeded"], ["cloud_failed", "Build failed"]] },
];

const msg = (ex: unknown) => (ex instanceof Error ? ex.message : String(ex));

export function SettingsPage({
  me,
  onMeChanged,
  refreshKey,
  onToast,
}: {
  me: MeInfo;
  onMeChanged: () => void;
  refreshKey: number;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const st = useStreamer();
  const confirmDialog = useConfirm();
  const { theme, setTheme, mode, setMode, density, setDensity } = useOgTheme();

  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [hasGit, setHasGit] = useState(false);
  const [notifyOn, setNotifyOn] = useState<Record<string, boolean>>({});
  const [mcp, setMcp] = useState<MCPAppsResp | null>(null);
  const [gitToken, setGitToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ kind: AccountKind; account: Account | null } | null>(null);
  const [deleting, setDeleting] = useState<Account | null>(null);
  const [testing, setTesting] = useState("");
  const [team, setTeam] = useState<TeamResp | null>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [setup2fa, setSetup2fa] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    if (!isAdmin()) {
      const m = await api<MCPAppsResp>("GET", "/api/mcp/apps", undefined, signal);
      if (!signal?.aborted) setMcp(m);
      return;
    }
    const [a, s, n, m, t] = await Promise.all([
      api<Account[]>("GET", "/api/accounts", undefined, signal),
      api<{ hasGitToken: boolean }>("GET", "/api/settings", undefined, signal),
      api<Record<string, boolean>>("GET", "/api/notifications/settings", undefined, signal),
      api<MCPAppsResp>("GET", "/api/mcp/apps", undefined, signal),
      api<TeamResp>("GET", "/api/team", undefined, signal),
    ]);
    if (signal?.aborted) return;
    setAccounts(a);
    setHasGit(s.hasGitToken);
    setNotifyOn(n);
    setMcp(m);
    setTeam(t);
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal).catch((ex) => !ctrl.signal.aborted && onToast(msg(ex), true));
    return () => ctrl.abort();
  }, [load, refreshKey, onToast]);

  const changeTheme = (next: string) => {
    setTheme(next);
    storage.set("veronica.theme", next);
    const meta = OG_THEMES.find((t) => t.id === next);
    if (meta) onToast(`Theme switched to ${meta.label}`);
  };

  const changeMode = (next: "dark" | "light" | "auto") => {
    setMode(next);
    storage.set("veronica.mode", next);
  };

  const changeDensity = (next: "comfortable" | "compact") => {
    setDensity(next);
    storage.set("veronica.density", next);
  };

  const summary = (a: Account): string => {
    if (a.kind === "vercel") return a.teamId ? `team ${st.enabled ? "team_••••••" : a.teamId}` : "personal account";
    if (a.kind === "render") return "API key saved";
    return [
      a.bucket ? st.bucket(a.bucket) : "",
      a.region,
      a.endpoint ? st.domain(a.endpoint.replace(/^https?:\/\//, "")) : "",
      a.prefix && `/${a.prefix}`,
    ]
      .filter(Boolean)
      .join(" · ");
  };

  const test = async (a: Account) => {
    setTesting(a.id);
    try {
      onToast((await api<{ msg: string }>("POST", `/api/accounts/${a.id}/test`)).msg);
    } catch (ex) {
      onToast(msg(ex), true);
    } finally {
      setTesting("");
    }
  };

  const remove = async (a: Account) => {
    setDeleting(null);
    try {
      await api("DELETE", `/api/accounts/${a.id}`);
      onToast(`Removed ${a.name}`);
      await load();
    } catch (ex) {
      onToast(msg(ex), true);
    }
  };

  const saveGit = async () => {
    setBusy(true);
    try {
      await api("PUT", "/api/settings", { gitToken });
      setGitToken("");
      onToast("GitHub token saved");
      await load();
    } catch (ex) {
      onToast(msg(ex), true);
    } finally {
      setBusy(false);
    }
  };

  const toggleNotify = async (kind: string, on: boolean) => {
    setNotifyOn((m) => ({ ...m, [kind]: on }));
    try {
      await api("PUT", "/api/notifications/settings", { [kind]: on });
    } catch (ex) {
      setNotifyOn((m) => ({ ...m, [kind]: !on }));
      onToast(msg(ex), true);
    }
  };

  const revokeApp = async (clientId: string, name: string) => {
    const { confirmed } = await confirmDialog({
      title: `Disconnect ${name}?`,
      description: "It will need to sign in again to access Veronica.",
      confirmLabel: "Disconnect",
      variant: "danger",
    });
    if (!confirmed) return;
    await api("DELETE", `/api/mcp/apps/${clientId}`);
    onToast("Access revoked");
    load();
  };

  const signOutAll = async () => {
    const { confirmed } = await confirmDialog({
      title: "Sign out everywhere?",
      description: "Every browser signed in as you, this one included, has to sign in again. Claude and other connected apps stay connected.",
      confirmLabel: "Sign out everywhere",
      variant: "danger",
    });
    if (!confirmed) return;
    try {
      await api("POST", "/api/me/signout-all");
      onMeChanged();
    } catch (ex) {
      onToast(msg(ex), true);
    }
  };

  const turnOff2fa = async () => {
    const { confirmed } = await confirmDialog({
      title: "Turn off two-factor login?",
      description: "Your password alone will be enough to sign in.",
      confirmLabel: "Turn off",
      variant: "danger",
    });
    if (!confirmed) return;
    try {
      await api("DELETE", "/api/me/2fa");
      onToast("Two-factor login is off");
      onMeChanged();
    } catch (ex) {
      onToast(msg(ex), true);
    }
  };

  const admin = isAdmin();
  if ((admin && !accounts) || !mcp) return <PageSkeleton cards={4} />;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Settings"
        micro={admin ? "ACCOUNTS, APPEARANCE & MCP" : undefined}
        sub={admin ? "Secrets are AES-GCM encrypted at rest on the server and never returned in plain text." : "Your sign-in, the look of the dashboard, and the apps you connected."}
      />

      <section className="flex flex-col gap-3">
        <SectionTitle icon={<Shield className="w-3.5 h-3.5 text-arc" />}>Your sign-in</SectionTitle>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <OgCard>
            <div className="og-card__head-row">
              <h3 className="og-card__title flex items-center gap-2"><Shield className="w-4 h-4 text-arc" aria-hidden="true" />Two-factor login</h3>
              <OgBadge variant={me.twoFactor ? "success" : undefined}>{me.twoFactor ? "On" : "Off"}</OgBadge>
            </div>
            <p className="text-xs text-muted m-0">
              {me.twoFactor
                ? `Signing in needs your password and a code from your phone. You have ${me.recoveryLeft} of 10 recovery codes left. Setting it up again moves it to a new phone and gives you new recovery codes.`
                : "Ask for a code from your phone after the password."}
            </p>
            <div className="flex flex-wrap gap-2">
              <OgButton size="sm" onClick={() => setSetup2fa(true)}>{me.twoFactor ? "Set up again" : "Set up"}</OgButton>
              {me.twoFactor && me.role === "member" && <OgButton size="sm" variant="ghost" onClick={turnOff2fa}>Turn off</OgButton>}
            </div>
          </OgCard>
          <OgCard>
            <div className="og-card__head-row">
              <h3 className="og-card__title flex items-center gap-2"><LogOut className="w-4 h-4 text-arc" aria-hidden="true" />Sessions</h3>
            </div>
            <p className="text-xs text-muted m-0">
              Signed in as <b>{st.user(me.user)}</b>. A session ends by itself after 12 hours. If you left Veronica open somewhere, end all of them now.
            </p>
            <OgButton size="sm" onClick={signOutAll}>Sign out everywhere</OgButton>
          </OgCard>
          {me.role !== "owner" && (
            <OgCard>
              <div className="og-card__head-row">
                <h3 className="og-card__title flex items-center gap-2"><KeyRound className="w-4 h-4 text-arc" aria-hidden="true" />Password</h3>
              </div>
              <p className="text-xs text-muted m-0">A new password signs you out in every other browser.</p>
              <OgButton size="sm" onClick={() => setPasswordOpen(true)}>Change password</OgButton>
            </OgCard>
          )}
          {team && (
            <OgCard>
              <div className="og-card__head-row">
                <h3 className="og-card__title flex items-center gap-2"><Users className="w-4 h-4 text-arc" aria-hidden="true" />Team</h3>
              </div>
              <p className="text-xs text-muted m-0">
                {team.people.length === 1 ? "Only you can sign in" : `${team.people.length} people can sign in`}
                {team.invites.length > 0 && `, ${team.invites.length} open link${team.invites.length === 1 ? "" : "s"}`}. Invite people and choose which projects and databases they can reach.
              </p>
              <a href="#/settings/team" className="og-button og-button--sm">Manage team</a>
            </OgCard>
          )}
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <SectionTitle icon={<SunMoon className="w-3.5 h-3.5 text-arc" />}>Appearance &amp; Streamer Mode</SectionTitle>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <OgCard>
            <div className="og-card__head-row">
              <h3 className="og-card__title flex items-center gap-2"><SunMoon className="w-4 h-4 text-arc" aria-hidden="true" />Theme, Mode &amp; Density</h3>
              <OgBadge variant={6}>{OG_THEMES.find((t) => t.id === theme)?.label || theme}</OgBadge>
            </div>
            <div className="space-y-4">
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                  <div className="text-sm font-medium">Design theme</div>
                  <div className="text-xs text-muted">
                    Switch OG UI theme across the entire panel without losing preferences.
                  </div>
                </div>
                <div
                  role="radiogroup"
                  aria-label="Design theme"
                  className="grid grid-cols-1 sm:grid-cols-2 gap-2"
                >
                  {OG_THEMES.map((t) => {
                    const selected = theme === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => changeTheme(t.id)}
                        className={cn(
                          "og-surface !rounded-[var(--og-radius-md)] px-3 py-2 text-left transition-all cursor-pointer flex items-center gap-3 border",
                          selected
                            ? "!border-[var(--og-color-accent)] !bg-[color-mix(in_oklab,var(--og-color-accent)_8%,var(--og-surface-raised-fill))]"
                            : "hover:!border-[var(--og-color-focus-ring)]"
                        )}
                      >
                        <span
                          data-og-theme={t.id}
                          aria-hidden="true"
                          className="w-8 h-6 shrink-0 rounded-[var(--og-radius-sm)] border border-[var(--og-surface-raised-border)] bg-[var(--og-color-bg)] flex items-center justify-center p-1 overflow-hidden"
                        >
                          <span className="w-full h-full rounded-[3px] bg-[var(--og-surface-raised-fill)] border border-[var(--og-surface-raised-border)] flex items-center px-1 gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-[var(--og-color-accent)]" />
                            <span className="w-2.5 h-1 rounded-full bg-[var(--og-color-text-muted)] opacity-45" />
                          </span>
                        </span>
                        <span className="min-w-0 flex-1 flex flex-col gap-1">
                          <span className="block text-xs font-semibold text-foreground leading-tight">
                            {t.label}
                          </span>
                          <span className="block text-xs text-muted truncate">
                            {t.desc}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="flex items-center justify-between gap-3 flex-wrap pt-1 border-t border-[var(--og-color-divider)]">
                <div>
                  <div className="text-sm font-medium">Color polarity</div>
                  <div className="text-xs text-muted">Switch between light, dark, or OS preference.</div>
                </div>
                <OgSegmented
                  label="Color mode"
                  size="sm"
                  value={mode}
                  onValueChange={(v) => changeMode(v as "dark" | "light" | "auto")}
                  options={[
                    { value: "light", label: "Light" },
                    { value: "dark", label: "Dark" },
                    { value: "auto", label: "Auto" },
                  ]}
                />
              </div>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <div className="text-sm font-medium">Interface density</div>
                  <div className="text-xs text-muted">Adjust control height and card padding.</div>
                </div>
                <OgSegmented
                  label="Density"
                  size="sm"
                  value={density}
                  onValueChange={(v) => changeDensity(v as "comfortable" | "compact")}
                  options={[
                    { value: "comfortable", label: "Comfortable" },
                    { value: "compact", label: "Compact" },
                  ]}
                />
              </div>
            </div>
          </OgCard>

          <OgCard>
            <div className="og-card__head-row">
              <h3 className="og-card__title flex items-center gap-2"><EyeOff className="w-4 h-4 text-gold" aria-hidden="true" />Streamer Mode</h3>
              <OgBadge variant={st.enabled ? "warning" : undefined}>{st.enabled ? "Active" : "Off"}</OgBadge>
            </div>
            <p className="text-xs text-muted">
              Mask server IPs, domains, SSH host keys, repository owners, S3 buckets, audit IPs, and MCP URLs across the UI for safe screenshots and demos. Toggle anytime with <span className="font-mono">Shift+S</span>.
            </p>
            <OgSwitch
              checked={st.enabled}
              onChange={(e) => st.setEnabled(e.target.checked)}
              label={st.enabled ? "Streamer mode enabled (sensitive values masked)" : "Enable Streamer mode"}
            />
          </OgCard>
        </div>
      </section>

      {accounts && <section className="flex flex-col gap-3">
      <SectionTitle icon={<Cloud className="w-3.5 h-3.5 text-arc" />}>Connected accounts</SectionTitle>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        {KINDS.map((k) => {
          const mine = accounts.filter((a) => a.kind === k.kind);
          return (
            <OgCard key={k.kind}>
              <div className="og-card__head-row">
                <h3 className="og-card__title flex items-center gap-2">{k.icon}{k.title}<OgBadge>{mine.length}</OgBadge></h3>
                <OgButton size="sm" onClick={() => setEditing({ kind: k.kind, account: null })}><Plus className="w-3.5 h-3.5" aria-hidden="true" />Add</OgButton>
              </div>
              <p className="text-xs text-muted">{k.blurb}</p>
              {mine.length === 0 ? (
                <OgEmptyState compact title="Nothing connected yet." />
              ) : (
                <div className="og-surface og-surface--inset divide-y divide-[var(--og-color-divider)] !rounded-[var(--og-radius-md)]">
                  {mine.map((a, i) => (
                    <div key={a.id} className="flex items-center gap-3 px-3 py-3">
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-sm truncate">
                          {st.account(a.name)}
                          {i === 0 && mine.length > 1 && <>{" "}<span className="text-xs font-medium uppercase tracking-wider text-muted">default</span></>}
                        </div>
                        <div className="text-xs text-muted truncate">{summary(a)}</div>
                      </div>
                      <OgButton className="og-button--xs" disabled={testing === a.id} onClick={() => test(a)}>{testing === a.id ? "Testing…" : "Test"}</OgButton>
                      <OgButton
                        className="og-button--xs"
                        icon
                        variant="ghost"
                        title="Edit"
                        aria-label={`Edit ${a.name}`}
                        onClick={() => setEditing({ kind: a.kind, account: a })}
                      >
                        <Pencil className="w-3 h-3" aria-hidden="true" />
                      </OgButton>
                      <OgButton
                        className="og-button--xs hover:!text-bad"
                        icon
                        variant="ghost"
                        title="Remove"
                        aria-label={`Remove ${a.name}`}
                        onClick={() => setDeleting(a)}
                      >
                        <Trash2 className="w-3 h-3" aria-hidden="true" />
                      </OgButton>
                    </div>
                  ))}
                </div>
              )}
            </OgCard>
          );
        })}

        <OgCard>
          <div className="og-card__head-row">
            <h3 className="og-card__title flex items-center gap-2"><Bell className="w-4 h-4" aria-hidden="true" />Notification channels</h3>
          </div>
          <p className="text-xs text-muted">Alerts go to every channel here, except for projects with channels of their own. Pick the events under Notification events.</p>
          <NotifyChannels
            base="/api/notifications/channels"
            empty="Add Discord, a webhook, Telegram or email to get alerts."
            deleteNote="Veronica stops sending alerts to it."
            refreshKey={refreshKey}
            onToast={onToast}
          />
        </OgCard>

        <OgCard>
          <div className="og-card__head-row">
            <h3 className="og-card__title flex items-center gap-2"><Bell className="w-4 h-4" aria-hidden="true" />Notification events</h3>
          </div>
          <p className="text-xs text-muted">Choose which events reach the notification channels. Env variable values are never sent, only names.</p>
          <div className="space-y-3">
            {NOTIFY_EVENTS.map((g) => (
              <div className="flex flex-col gap-2" key={g.group}>
                <div className="text-xs font-semibold uppercase tracking-wider text-muted">{g.group}</div>
                <div className="flex flex-col items-start gap-2">
                  {g.items.map(([kind, label]) => (
                    <OgSwitch key={kind} checked={!!notifyOn[kind]} onChange={(e) => void toggleNotify(kind, e.target.checked)} label={label} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </OgCard>

        <OgCard>
          <div className="og-card__head-row">
            <h3 className="og-card__title flex items-center gap-2"><BrandIcon name="github" className="w-4 h-4 text-foreground" />GitHub (all repos)</h3>
            <OgBadge variant={hasGit ? "success" : undefined}>{hasGit ? "Configured" : "Not set"}</OgBadge>
          </div>
          <p className="text-xs text-muted">
            Fallback for projects without their own token, used only for github.com repos. Create a fine-grained token with read-only <b>Contents</b>.
          </p>
          <form onSubmit={(e) => { e.preventDefault(); void saveGit(); }} className="flex flex-col gap-4">
            <OgPasswordInput
              label="Access token"
              autoComplete="new-password"
              value={gitToken}
              onChange={(e) => setGitToken(e.target.value)}
              placeholder={hasGit ? "•••••• saved — type a new one to replace" : "github_pat_…"}
            />
            <OgButton size="sm" type="submit" className="self-start" disabled={!gitToken} loading={busy}>{busy ? "Saving…" : "Save token"}</OgButton>
          </form>
        </OgCard>
      </div>
      </section>}

      <section className="flex flex-col gap-3">
        <SectionTitle icon={<Cpu className="w-3.5 h-3.5 text-arc" />}>Claude &amp; AI apps (MCP)</SectionTitle>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <OgCard>
            <div className="og-card__head-row">
              <h3 className="og-card__title flex items-center gap-2"><Cpu className="w-4 h-4 text-arc" aria-hidden="true" />Connect Claude</h3>
            </div>
            <p className="text-xs text-muted">
              Claude.ai / Desktop / mobile: <b>Settings → Connectors → Add custom connector</b>, paste the URL, then approve on Veronica's sign-in page.
            </p>
            <div className="flex flex-col gap-1">
              <div className="text-xs text-muted">MCP server URL</div>
              <SecretCopyBox value={mcp.mcpUrl} onCopied={() => onToast("MCP URL copied")} />
            </div>
            <div className="flex flex-col gap-1">
              <div className="text-xs text-muted">Claude Code</div>
              <SecretCopyBox
                value={`claude mcp add --transport http veronica ${mcp.mcpUrl}`}
                onCopied={() => onToast("Command copied")}
              />
            </div>
          </OgCard>

          <OgCard>
            <div className="og-card__head-row">
              <h3 className="og-card__title flex items-center gap-2"><Shield className="w-4 h-4 text-arc" aria-hidden="true" />Connected apps</h3>
            </div>
            {mcp.apps.length ? (
              <div className="divide-y divide-[var(--og-color-divider)]">
                {mcp.apps.map((a) => (
                  <div key={a.clientId} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                    <div>
                      <strong className="text-sm">{a.name}</strong>
                      <div className="text-xs text-muted">
                        since {ago(a.since)} · {a.scope.includes("write") ? "read + changes" : "read-only"}
                      </div>
                    </div>
                    <OgButton size="sm" variant="danger" onClick={() => revokeApp(a.clientId, a.name)}>
                      Revoke
                    </OgButton>
                  </div>
                ))}
              </div>
            ) : (
              <OgEmptyState compact title="Nothing connected yet." />
            )}
          </OgCard>
        </div>
      </section>

      {passwordOpen && <PasswordDialog user={me.user} onClose={() => setPasswordOpen(false)} onSaved={() => { setPasswordOpen(false); onToast("Password changed"); }} />}
      {setup2fa && (
        <OgDialog open onOpenChange={(o) => !o && setSetup2fa(false)} title="Set up two-factor login">
          <TwoFactorSetup
            onDone={() => {
              setSetup2fa(false);
              onMeChanged();
            }}
          />
        </OgDialog>
      )}
      {editing && (
        <AccountDialog
          kind={editing.kind}
          account={editing.account}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setEditing(null);
            onToast(`Saved ${name}`);
            void load();
          }}
        />
      )}
      {deleting && (
        <OgDialog open onOpenChange={(o) => !o && setDeleting(null)} title="Remove account" className="og-dialog--danger">
          <div className="flex flex-col gap-4">
            <p className="text-sm m-0">
              Remove <b>{deleting.name}</b>? Only the saved key is deleted from Veronica, nothing in the bucket or account is touched.
              {" "}Removal is refused while share links or databases still use it.
            </p>
            <div className="flex justify-end gap-2">
              <OgButton variant="danger" onClick={() => remove(deleting)}>Remove</OgButton>
              <OgButton onClick={() => setDeleting(null)}>Cancel</OgButton>
            </div>
          </div>
        </OgDialog>
      )}
    </div>
  );
}

function PasswordDialog({ user, onClose, onSaved }: { user: string; onClose: () => void; onSaved: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      await api("PUT", "/api/me/password", { current, new: next });
      onSaved();
    } catch (ex) {
      setErr(msg(ex));
      setBusy(false);
    }
  };
  return (
    <OgDialog open onOpenChange={(o) => !o && onClose()} title="Change password">
      <form onSubmit={save} className="flex flex-col gap-4">
        <input type="hidden" name="username" autoComplete="username" value={user} readOnly />
        <OgPasswordInput ref={dialogFocus} label="Current password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        <OgPasswordInput label="New password" autoComplete="new-password" required minLength={12} hint="At least 12 characters." value={next} onChange={(e) => setNext(e.target.value)} />
        {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
        <div className="flex justify-end gap-2">
          <OgButton onClick={onClose}>Cancel</OgButton>
          <OgButton variant="primary" type="submit" loading={busy}>Change password</OgButton>
        </div>
      </form>
    </OgDialog>
  );
}

/** Add or edit an account. */
function AccountDialog({ kind, account, onClose, onSaved }: { kind: AccountKind; account: Account | null; onClose: () => void; onSaved: (name: string) => void }) {
  const meta = KINDS.find((k) => k.kind === kind)!;
  const isS3 = kind === "storage" || kind === "backup";
  const [f, setF] = useState({
    name: account?.name ?? "",
    endpoint: account?.endpoint ?? "",
    region: account?.region ?? "",
    bucket: account?.bucket ?? "",
    prefix: account?.prefix ?? "",
    accessKey: account?.accessKey ?? "",
    teamId: account?.teamId ?? "",
    secret: "",
  });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      const body = { ...f, kind, secret: f.secret ? f.secret : null };
      const a = account ? await api<Account>("PUT", `/api/accounts/${account.id}`, body) : await api<Account>("POST", "/api/accounts", body);
      onSaved(a.name);
    } catch (ex) {
      setErr(msg(ex));
      setBusy(false);
    }
  };

  const secretLabel = isS3
    ? "Secret access key"
    : kind === "vercel"
    ? "Access token"
    : "API key";
  return (
    <OgDialog
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
      title={`${account ? "Edit" : "Add"} ${meta.title.replace(/s$/, "")}`}
    >
      <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="flex flex-col gap-4">
        <OgInput label="Name" ref={dialogFocus} value={f.name} onChange={set("name")} placeholder={isS3 ? "e.g. assets" : "e.g. personal"} />
        {isS3 && (
          <>
            <OgInput label="Endpoint (empty = AWS S3)" value={f.endpoint} onChange={set("endpoint")} placeholder="https://<account>.r2.cloudflarestorage.com" />
            <div className="grid grid-cols-2 gap-3">
              <OgInput label="Region" value={f.region} onChange={set("region")} placeholder="ap-south-1" />
              <OgInput label="Bucket" value={f.bucket} onChange={set("bucket")} />
            </div>
            {kind === "backup" && <OgInput label="Prefix (folder, optional)" value={f.prefix} onChange={set("prefix")} placeholder="vps-backups" />}
            <OgInput label="Access key ID" value={f.accessKey} onChange={set("accessKey")} autoComplete="off" />
          </>
        )}
        {kind === "vercel" && <OgInput label="Team ID (optional)" value={f.teamId} onChange={set("teamId")} placeholder="team_…" />}
        <OgPasswordInput
          label={secretLabel}
          autoComplete="new-password"
          value={f.secret}
          onChange={set("secret")}
          placeholder={account ? "•••••• saved — leave empty to keep" : kind === "render" ? "rnd_…" : ""}
        />
        {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
        <div className="flex justify-end gap-2 pt-1">
          <OgButton onClick={onClose} disabled={busy}>Cancel</OgButton>
          <OgButton variant="primary" type="submit" loading={busy}>{busy ? "Saving…" : "Save"}</OgButton>
        </div>
      </form>
    </OgDialog>
  );
}
