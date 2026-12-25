import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Globe, Pause, Play, Server } from "lucide-react";
import { OgAlert, OgBadge, OgButton, OgEmptyState, OgMenuItem, OgMenuSeparator, OgTable } from "@og-ui/react";
import { StatusDot } from "@/components/EntityChips";
import { DangerDeleteModal } from "@/components/modals/DangerDeleteModal";
import { MigrateVercelModal } from "@/components/modals/MigrateVercelModal";
import { MoreMenu } from "@/components/MoreMenu";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { BrandIcon } from "@/components/TechIcon";
import { api } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { useStreamer } from "@/lib/streamer";
import { ago, cn, errorText, shortHash } from "@/lib/utils";
import type { VercelDeployment, VercelMigrationPlan, VercelProject } from "@/types";

const vState = (s: string) =>
  ({
    READY: "success",
    ERROR: "failed",
    CANCELED: "failed",
    BUILDING: "running",
    INITIALIZING: "running",
    QUEUED: "queued",
    BLOCKED: "failed",
  }[s] || "queued");

const nameOf = (d: VercelDeployment) => [shortHash(d.commit), d.message].filter(Boolean).join(" ") || "this deployment";

export function VercelProjectPage({
  pid,
  refreshKey,
  onRefresh,
  onShowLogs,
  onToast,
}: {
  pid: string;
  refreshKey: number;
  onRefresh: () => void;
  onShowLogs: (title: string, text: string) => void;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const [proj, setProj] = useState<VercelProject | null>(null);
  const [deps, setDeps] = useState<VercelDeployment[]>([]);
  const [err, setErr] = useState("");
  const [openingLogs, setOpeningLogs] = useState("");
  const [migrateOpen, setMigrateOpen] = useState(false);
  const [pending, setPending] = useState<"pause" | "resume" | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const stream = useStreamer();
  const confirmDialog = useConfirm();

  const load = useCallback(async (signal?: AbortSignal) => {
    const [ps, ds] = await Promise.all([
      api<VercelProject[]>("GET", "/api/vercel/projects", undefined, signal),
      api<VercelDeployment[]>("GET", `/api/vercel/projects/${pid}/deployments`, undefined, signal),
    ]);
    if (signal?.aborted) return;
    setProj(ps.find((x) => x.id === pid) || { id: pid, name: pid, framework: "", repo: "", prodUrl: "", updatedAt: 0 });
    setDeps(ds || []);
    setErr("");
  }, [pid]);

  // what a delete takes with it (env + domains come from the migration plan endpoint)
  const loadDeleteStats = useCallback(
    async (signal: AbortSignal) => {
      const p = await api<VercelMigrationPlan>("GET", `/api/vercel/projects/${pid}/migration`, undefined, signal);
      return [
        { label: "Deployments", value: deps.length >= 20 ? "20+" : String(deps.length) },
        { label: "Env variables", value: String(p.env.length) },
        { label: "Domains", value: String((p.domains || []).length) },
      ];
    },
    [pid, deps.length]
  );

  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal).catch((ex) => {
      if (!ctrl.signal.aborted) setErr(errorText(ex));
    });
    return () => ctrl.abort();
  }, [load, refreshKey]);

  useEffect(() => {
    if (!deps.some((d) => ["running", "queued"].includes(vState(d.state)))) return;
    const t = window.setTimeout(() => load().catch(() => {}), 5000);
    return () => clearTimeout(t);
  }, [deps, load]);

  const viewLogs = async (did: string) => {
    setOpeningLogs(did);
    try {
      const ev = await api<Array<{ text: string }>>("GET", `/api/vercel/deployments/${did}/events`);
      onShowLogs("Build logs", (ev || []).map((e) => e.text).join("\n"));
    } catch (ex) {
      onToast(errorText(ex), true);
    } finally {
      setOpeningLogs("");
    }
  };

  const redeploy = async (d: VercelDeployment) => {
    const prod = d.target === "production";
    const { confirmed } = await confirmDialog({
      title: prod ? "Redeploy to production?" : "Redeploy this preview?",
      description: `Start a fresh build of "${nameOf(d)}"${prod ? " and put it in production" : ""}.`,
      confirmLabel: "Redeploy",
      variant: "primary",
    });
    if (!confirmed) return;
    try {
      await api("POST", `/api/vercel/deployments/${d.id}/redeploy`, { name: proj?.name || pid, production: prod });
      onToast("Redeploy started");
      setTimeout(onRefresh, 1500);
    } catch (ex) {
      onToast(errorText(ex), true);
    }
  };

  const rollback = async (d: VercelDeployment) => {
    const { confirmed } = await confirmDialog({
      title: "Roll back production?",
      description: `Production traffic goes to "${nameOf(d)}" at once, without a rebuild.`,
      confirmLabel: "Roll back",
      variant: "warning",
    });
    if (!confirmed) return;
    try {
      await api("POST", `/api/vercel/projects/${pid}/rollback/${d.id}`);
      onToast("Rolled back");
      setTimeout(onRefresh, 1500);
    } catch (ex) {
      onToast(errorText(ex), true);
    }
  };

  const promote = async (d: VercelDeployment) => {
    const { confirmed } = await confirmDialog({
      title: "Promote to production?",
      description: `"${nameOf(d)}" becomes the active production deployment.`,
      confirmLabel: "Promote",
      variant: "primary",
    });
    if (!confirmed) return;
    try {
      await api("POST", `/api/vercel/projects/${pid}/promote/${d.id}`);
      onToast("Promoted");
      setTimeout(onRefresh, 1500);
    } catch (ex) {
      onToast(errorText(ex), true);
    }
  };

  // One toggle: Pause when live, Resume when paused. The state is set from the
  // response, not re-fetched, because Vercel can briefly report the old state.
  const togglePause = async () => {
    if (!proj || pending) return;
    const resume = !!proj.paused;
    if (!resume) {
      const { confirmed } = await confirmDialog({
        title: `Pause ${proj.name}?`,
        description: "Vercel stops serving this project until you resume it. Nothing is deleted.",
        confirmLabel: "Pause project",
        variant: "warning",
      });
      if (!confirmed) return;
    }
    setPending(resume ? "resume" : "pause");
    try {
      await api("POST", `/api/vercel/projects/${pid}/${resume ? "unpause" : "pause"}`);
      setProj({ ...proj, paused: !resume });
      onToast(resume ? `${proj.name} is live again` : `${proj.name} is paused`);
    } catch (ex) {
      onToast(errorText(ex), true);
    } finally {
      setPending(null);
    }
  };

  const cancelDeploy = async (d: VercelDeployment) => {
    const { confirmed } = await confirmDialog({
      title: "Cancel deployment?",
      description: `The build of "${nameOf(d)}" stops.`,
      confirmLabel: "Cancel deployment",
      cancelLabel: "Keep building",
      variant: "danger",
    });
    if (!confirmed) return;
    try {
      await api("POST", `/api/vercel/deployments/${d.id}/cancel`);
      onToast("Deployment canceled");
      setTimeout(onRefresh, 1500);
    } catch (ex) {
      onToast(errorText(ex), true);
    }
  };

  // The project from the address before this one may still be in state.
  if (proj?.id !== pid) {
    if (!err) return <PageSkeleton rows={6} />;
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Vercel project" breadcrumbs={[{ label: "Vercel", href: "#/vercel" }, { label: pid }]} />
        <OgEmptyState
          title="Couldn't load this project"
          description={err}
          actions={<OgButton variant="primary" onClick={() => { setErr(""); onRefresh(); }}>Try again</OgButton>}
        />
      </div>
    );
  }

  const paused = !!proj.paused;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={proj.name}
        micro={(proj.framework || "VERCEL").toUpperCase()}
        breadcrumbs={[
          { label: "Vercel", href: "#/vercel" },
          { label: proj.name },
        ]}
        sub={
          <>
            <span
              aria-live="polite"
              className={cn(
                "inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium text-foreground transition-[background-color,border-color] duration-200 ease-snappy",
                paused ? "border-gold/40 bg-gold/10" : "border-ok/30 bg-ok/10"
              )}
            >
              <span className={cn("w-1.5 h-1.5 rounded-full transition-colors duration-200 ease-snappy", paused ? "bg-gold" : "bg-ok")} />
              {pending === "pause" ? "Pausing…" : pending ? "Resuming…" : paused ? "Paused" : "Live"}
            </span>
            {proj.prodUrl && (
              <a
                href={`https://${proj.prodUrl}`}
                target="_blank"
                rel="noopener"
                className="inline-flex items-center gap-2 rounded-full border border-arc/25 bg-arc/10 px-3 py-1 text-xs text-foreground hover:underline"
              >
                <Globe className="w-3 h-3" />
                <span>{stream.domain(proj.prodUrl)}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
            {proj.repo && (
              <OgBadge>
                <BrandIcon name="github" className="w-3 h-3" />
                <span>{stream.repo(proj.repo)}</span>
              </OgBadge>
            )}
          </>
        }
        actions={
          <>
            <OgButton variant={paused ? undefined : "primary"} onClick={() => setMigrateOpen(true)}>
              <Server className="w-3.5 h-3.5" aria-hidden="true" />
              Migrate to VPS
            </OgButton>
            <OgButton
              variant={paused ? "primary" : undefined}
              onClick={togglePause}
              loading={!!pending}
              title={paused ? "Serve the production deployment again" : "Stop serving (nothing is deleted)"}
              className="min-w-[118px]"
            >
              {pending ? (
                pending === "pause" ? "Pausing…" : "Resuming…"
              ) : paused ? (
                <>
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  Resume
                </>
              ) : (
                <>
                  <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                  Pause
                </>
              )}
            </OgButton>
            <MoreMenu label={`More actions for ${proj.name}`}>
              <OgMenuItem onClick={onRefresh}>Refresh</OgMenuItem>
              <OgMenuSeparator />
              <OgMenuItem danger onClick={() => setDeleteOpen(true)}>Delete project…</OgMenuItem>
            </MoreMenu>
          </>
        }
      />
      <MigrateVercelModal open={migrateOpen} onOpenChange={setMigrateOpen} pid={pid} onToast={onToast} />

      {err && <OgAlert variant="danger" role="alert" title="Couldn't refresh">{err}</OgAlert>}
      {paused && (
        <OgAlert variant="warning" title="Paused">
          Vercel isn&apos;t serving this project. Deployments are kept; Resume serves the current production deployment again.
        </OgAlert>
      )}

      {deps.length === 0 ? (
        <OgEmptyState title="No deployments yet" description="Push to the connected repo or deploy from Vercel, and builds show up here." />
      ) : (
      <OgTable>
        <thead>
          <tr>
            <th className="hidden sm:table-cell">State</th>
            <th className="hidden sm:table-cell">Environment</th>
            <th>Commit</th>
            <th className="hidden sm:table-cell">When</th>
            <th><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {deps.map((d) => {
              const st = vState(d.state);
              const building = st === "running" || st === "queued";
              return (
                <tr key={d.id}>
                  <td className="hidden sm:table-cell align-middle"><StatusDot state={d.state} pulse={st === "running"} /></td>
                  <td className="hidden sm:table-cell align-middle">
                    <OgBadge variant={d.target === "production" ? 6 : undefined}>{d.target || "preview"}</OgBadge>
                  </td>
                  <td className="align-middle whitespace-normal!">
                    <div className="sm:hidden"><StatusDot state={d.state} pulse={st === "running"} /></div>
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-mono text-xs">{shortHash(d.commit)}</span>
                      <span className="break-words min-w-0">{d.message}</span>
                    </div>
                    {d.branch && <div className="font-mono text-xs text-muted break-all">{d.branch}</div>}
                    <div className="sm:hidden text-xs text-muted">{d.target || "preview"} · {ago(d.created)}</div>
                  </td>
                  <td className="hidden sm:table-cell whitespace-nowrap align-middle">{ago(d.created)}</td>
                  <td className="align-middle">
                    <div className="flex items-center justify-end gap-2">
                      <OgButton size="sm" variant="ghost" loading={openingLogs === d.id} aria-label={`Logs for ${nameOf(d)}`} onClick={() => viewLogs(d.id)}>
                        Logs
                      </OgButton>
                      <MoreMenu size="sm" label={`More actions for ${nameOf(d)}`}>
                        {d.state === "READY" && (d.target === "production" ? (
                          <OgMenuItem onClick={() => rollback(d)}>Roll back to this</OgMenuItem>
                        ) : (
                          <OgMenuItem onClick={() => promote(d)}>Promote to production</OgMenuItem>
                        ))}
                        {!building && <OgMenuItem onClick={() => redeploy(d)}>Redeploy</OgMenuItem>}
                        {d.inspectorUrl && (
                          <OgMenuItem onClick={() => window.open(d.inspectorUrl, "_blank", "noopener")}>
                            Open in Vercel <ExternalLink className="w-3 h-3" aria-hidden="true" />
                          </OgMenuItem>
                        )}
                        {building && (
                          <>
                            <OgMenuSeparator />
                            <OgMenuItem danger onClick={() => cancelDeploy(d)}>Cancel deployment</OgMenuItem>
                          </>
                        )}
                      </MoreMenu>
                    </div>
                  </td>
                </tr>
              );
            })}
        </tbody>
      </OgTable>
      )}

      <DangerDeleteModal
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Delete Vercel project"
        name={proj.name}
        intro={<>This permanently deletes <strong className="text-foreground">{proj.name}</strong> on Vercel with all its deployments, domains and env variables.</>}
        loadStats={loadDeleteStats}
        note={`The GitHub repo${proj.repo ? ` (${stream.repo(proj.repo)})` : ""} is not touched.`}
        reversible={
          paused
            ? undefined
            : {
                text: "Pausing stops it serving and can be undone.",
                label: "Pause instead",
                onClick: () => {
                  setDeleteOpen(false);
                  togglePause();
                },
              }
        }
        onDelete={async (confirmName) => {
          await api("DELETE", `/api/vercel/projects/${pid}`, { confirmName });
          onToast(`${proj.name} deleted from Vercel`);
          location.hash = "#/vercel";
        }}
      />
    </div>
  );
}
