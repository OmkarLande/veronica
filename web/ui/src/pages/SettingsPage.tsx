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
  OgSelect,
  OgSwitch,
  OgTextarea,
  useOgTheme,
} from "@og-ui/react";
import { Bell, Cloud, Cpu, EyeOff, HardDrive, LogOut, Pencil, Plus, Shield, SunMoon, Trash2 } from "lucide-react";
import { SecretCopyBox } from "@/components/EntityChips";
import { OgPasswordInput } from "@/components/OgPasswordInput";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { BrandIcon } from "@/components/TechIcon";
import { TwoFactorSetup } from "@/components/TwoFactorSetup";
import { api } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { useStreamer } from "@/lib/streamer";
import { ago, cn, storage, dialogFocus } from "@/lib/utils";
import type { Account, AccountKind, MCPAppsResp, MeInfo, NotifyType } from "@/types";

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
  {
    kind: "notify",
    title: "Notification channels",
    blurb: "Alerts go to every channel here; pick which events under Notification events. Discord and generic webhooks are just a URL.",
    icon: <Bell className="w-4 h-4" />,
  },
];

const NOTIFY_TYPES: { id: NotifyType; label: string }[] = [
  { id: "discord", label: "Discord webhook" },
  { id: "webhook", label: "Generic webhook (JSON POST)" },
  { id: "telegram", label: "Telegram bot" },
  { id: "email", label: "Email (SMTP)" },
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
  const [setup2fa, setSetup2fa] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    const [a, s, m] = await Promise.all([
      api<Account[]>("GET", "/api/accounts", undefined, signal),
      api<{ hasGitToken: boolean; notify: Record<string, boolean> }>("GET", "/api/settings", undefined, signal),
      api<MCPAppsResp>("GET", "/api/mcp/apps", undefined, signal),
    ]);
    if (signal?.aborted) return;
    setAccounts(a);
    setHasGit(s.hasGitToken);
    setNotifyOn(s.notify);
    setMcp(m);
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
    if (a.kind === "notify") return `${NOTIFY_TYPES.find((n) => n.id === a.type)?.label ?? a.type} · ${a.type === "email" || a.type === "telegram" ? st.enabled ? "••••" : a.target : "URL saved"}`;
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
      await api("PUT", "/api/settings", { notify: { [kind]: on } });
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

  if (!accounts || !mcp) return <PageSkeleton cards={4} />;

  return (
    <div>
      <PageHeader
        title="Settings"
        micro="ACCOUNTS, APPEARANCE & MCP"
        sub="Secrets are AES-GCM encrypted at rest on the server and never returned in plain text."
      />

      <SectionTitle icon={<Shield className="w-3.5 h-3.5 text-arc" />}>Your sign-in</SectionTitle>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <OgCard>
          <div className="og-card__head-row">
            <h3 className="og-card__title flex items-center gap-2"><Shield className="w-4 h-4 text-arc" aria-hidden="true" />Two-factor login</h3>
            <OgBadge variant={me.twoFactor ? "success" : undefined}>{me.twoFactor ? "On" : "Off"}</OgBadge>
          </div>
          <p className="text-xs text-muted m-0 mb-4">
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
          <p className="text-xs text-muted m-0 mb-4">
            Signed in as <b>{st.user(me.user)}</b>. A session ends by itself after 12 hours. If you left Veronica open somewhere, end all of them now.
          </p>
          <OgButton size="sm" onClick={signOutAll}>Sign out everywhere</OgButton>
        </OgCard>
      </div>

      <SectionTitle icon={<SunMoon className="w-3.5 h-3.5 text-arc" />}>Appearance &amp; Streamer Mode</SectionTitle>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <OgCard>
          <div className="og-card__head-row">
            <h3 className="og-card__title flex items-center gap-2"><SunMoon className="w-4 h-4 text-arc" aria-hidden="true" />Theme, Mode &amp; Density</h3>
            <OgBadge variant={6}>{OG_THEMES.find((t) => t.id === theme)?.label || theme}</OgBadge>
          </div>
          <div className="space-y-4">
            <div>
              <div className="text-sm font-medium mb-1">Design theme</div>
              <div className="text-xs text-muted mb-2.5">
                Switch OG UI theme across the entire panel without losing preferences.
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
                        "og-surface !rounded-[var(--og-radius-md)] px-2.5 py-2 text-left transition-all cursor-pointer flex items-center gap-2.5 border",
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
                        <span className="w-full h-full rounded-[3px] bg-[var(--og-surface-raised-fill)] border border-[var(--og-surface-raised-border)] flex items-center px-1 gap-0.5">
                          <span className="w-1.5 h-1.5 rounded-full bg-[var(--og-color-accent)]" />
                          <span className="w-2.5 h-1 rounded-full bg-[var(--og-color-text-muted)] opacity-45" />
                        </span>
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-semibold text-foreground leading-tight">
                          {t.label}
                        </span>
                        <span className="block text-xs text-muted truncate mt-0.5">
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
          <p className="text-xs text-muted mb-4">
            Mask server IPs, domains, SSH host keys, repository owners, S3 buckets, audit IPs, and MCP URLs across the UI for safe screenshots and demos. Toggle anytime with <span className="font-mono">Shift+S</span>.
          </p>
          <OgSwitch
            checked={st.enabled}
            onChange={(e) => st.setEnabled(e.target.checked)}
            label={st.enabled ? "Streamer mode enabled (sensitive values masked)" : "Enable Streamer mode"}
          />
        </OgCard>
      </div>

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
              <p className="text-xs text-muted mb-3">{k.blurb}</p>
              {mine.length === 0 ? (
                <OgEmptyState compact title="Nothing connected yet." />
              ) : (
                <div className="og-surface og-surface--inset divide-y divide-[var(--og-color-divider)] !rounded-[var(--og-radius-md)]">
                  {mine.map((a, i) => (
                    <div key={a.id} className="flex items-center gap-3 px-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-sm truncate">
                          {st.account(a.name)}
                          {i === 0 && mine.length > 1 && <span className="ml-2 text-xs font-medium uppercase tracking-wider text-muted">default</span>}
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
            <h3 className="og-card__title flex items-center gap-2"><Bell className="w-4 h-4" aria-hidden="true" />Notification events</h3>
          </div>
          <p className="text-xs text-muted mb-3">Choose which events reach the notification channels. Env variable values are never sent, only names.</p>
          <div className="space-y-3">
            {NOTIFY_EVENTS.map((g) => (
              <div key={g.group}>
                <div className="text-xs font-semibold uppercase tracking-wider text-muted mb-1.5">{g.group}</div>
                <div className="space-y-1.5">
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
          <p className="text-xs text-muted mb-3">
            Fallback for projects without their own token, used only for github.com repos. Create a fine-grained token with read-only <b>Contents</b>.
          </p>
          <form onSubmit={(e) => { e.preventDefault(); void saveGit(); }} className="space-y-3">
            <OgPasswordInput
              label="Access token"
              autoComplete="new-password"
              value={gitToken}
              onChange={(e) => setGitToken(e.target.value)}
              placeholder={hasGit ? "•••••• saved — type a new one to replace" : "github_pat_…"}
            />
            <OgButton size="sm" type="submit" disabled={!gitToken} loading={busy}>{busy ? "Saving…" : "Save token"}</OgButton>
          </form>
        </OgCard>
      </div>

      <SectionTitle icon={<Cpu className="w-3.5 h-3.5 text-arc" />}>Claude &amp; AI apps (MCP)</SectionTitle>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <OgCard>
          <div className="og-card__head-row">
            <h3 className="og-card__title flex items-center gap-2"><Cpu className="w-4 h-4 text-arc" aria-hidden="true" />Connect Claude</h3>
          </div>
          <p className="text-xs text-muted mb-3">
            Claude.ai / Desktop / mobile: <b>Settings → Connectors → Add custom connector</b>, paste the URL, then approve on Veronica's sign-in page.
          </p>
          <div className="text-xs text-muted mb-1">MCP server URL</div>
          <SecretCopyBox value={mcp.mcpUrl} onCopied={() => onToast("MCP URL copied")} />
          <div className="text-xs text-muted mb-1">Claude Code</div>
          <SecretCopyBox
            value={`claude mcp add --transport http veronica ${mcp.mcpUrl}`}
            onCopied={() => onToast("Command copied")}
          />
        </OgCard>

        <OgCard>
          <div className="og-card__head-row">
            <h3 className="og-card__title flex items-center gap-2"><Shield className="w-4 h-4 text-arc" aria-hidden="true" />Connected apps</h3>
          </div>
          {mcp.apps.length ? (
            <div className="divide-y divide-[var(--og-color-divider)]">
              {mcp.apps.map((a) => (
                <div key={a.clientId} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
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
          <p className="text-sm m-0 mb-2">
            Remove <b>{deleting.name}</b>? Only the saved key is deleted from Veronica, nothing in the bucket or account is touched.
            {" "}Removal is refused while share links or databases still use it.
          </p>
          <div className="flex justify-end gap-2 mt-4">
            <OgButton variant="danger" onClick={() => remove(deleting)}>Remove</OgButton>
            <OgButton onClick={() => setDeleting(null)}>Cancel</OgButton>
          </div>
        </OgDialog>
      )}
    </div>
  );
}

/** Add or edit an account. With project, a new notification channel belongs to that project. */
export function AccountDialog({ kind, account, project, onClose, onSaved }: { kind: AccountKind; account: Account | null; project?: string; onClose: () => void; onSaved: (name: string) => void }) {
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
    type: (account?.type ?? "discord") as NotifyType,
    target: account?.target ?? "",
    from: account?.from ?? "",
    template: account?.template ?? "",
    secret: "",
  });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      const body = { ...f, kind, project: project ?? "", secret: f.secret ? f.secret : null };
      const a = account ? await api<Account>("PUT", `/api/accounts/${account.id}`, body) : await api<Account>("POST", "/api/accounts", body);
      onSaved(a.name);
    } catch (ex) {
      setErr(msg(ex));
      setBusy(false);
    }
  };

  const nt = f.type;
  const secretLabel = isS3
    ? "Secret access key"
    : kind === "vercel"
    ? "Access token"
    : kind === "notify"
    ? nt === "telegram" ? "Bot token" : nt === "email" ? "SMTP password" : "Bearer token (optional)"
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
      <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="space-y-3">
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
        {kind === "notify" && (
          <>
            <OgSelect label="Type" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as NotifyType })}>
              {NOTIFY_TYPES.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
            </OgSelect>
            {(nt === "discord" || nt === "webhook") && (
              <OgInput
                label={nt === "discord" ? "Discord webhook URL" : "Webhook URL"}
                value={f.endpoint}
                onChange={set("endpoint")}
                placeholder={nt === "discord" ? "https://discord.com/api/webhooks/…" : "https://example.com/hooks/veronica"}
              />
            )}
            {nt === "telegram" && <OgInput label="Chat ID" value={f.target} onChange={set("target")} placeholder="123456789" />}
            {nt === "email" && (
              <>
                <OgInput label="SMTP server (host:port)" value={f.endpoint} onChange={set("endpoint")} placeholder="smtp.resend.com:587" />
                <OgInput label="SMTP username" value={f.accessKey} onChange={set("accessKey")} autoComplete="off" placeholder="resend" />
                <div className="grid grid-cols-2 gap-3">
                  <OgInput label="From" value={f.from} onChange={set("from")} placeholder="veronica@example.com" />
                  <OgInput label="To" value={f.target} onChange={set("target")} placeholder="you@example.com" />
                </div>
              </>
            )}
            <OgTextarea
              label="Message template (optional)"
              rows={3}
              value={f.template}
              onChange={set("template")}
              placeholder={"{{kind}}: {{name}}\n{{detail}}"}
              className="font-mono text-[12.5px]"
              hint="Replaces the default message. Placeholders: {{kind}} (down, recovered, deploy_failed, backup_failed), {{name}}, {{detail}}, {{title}}, {{body}}. Empty keeps the default."
            />
          </>
        )}
        {kind === "vercel" && <OgInput label="Team ID (optional)" value={f.teamId} onChange={set("teamId")} placeholder="team_…" />}
        {(kind !== "notify" || nt === "telegram" || nt === "email" || nt === "webhook") && (
          <OgPasswordInput
            label={secretLabel}
            autoComplete="new-password"
            value={f.secret}
            onChange={set("secret")}
            placeholder={account ? "•••••• saved — leave empty to keep" : kind === "render" ? "rnd_…" : ""}
          />
        )}
        {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
        <div className="flex justify-end gap-2 pt-1">
          <OgButton onClick={onClose} disabled={busy}>Cancel</OgButton>
          <OgButton variant="primary" type="submit" loading={busy}>{busy ? "Saving…" : "Save"}</OgButton>
        </div>
      </form>
    </OgDialog>
  );
}
