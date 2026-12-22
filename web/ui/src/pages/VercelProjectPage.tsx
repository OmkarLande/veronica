import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Globe, Pause, Play, RefreshCw, RotateCcw, Server, Terminal, Trash2, X } from "lucide-react";
import { OgAlert, OgBadge, OgButton, OgEmptyState, OgTable } from "@og-ui/react";
import { StatusDot } from "@/components/EntityChips";
import { DangerDeleteModal } from "@/components/modals/DangerDeleteModal";
import { MigrateVercelModal } from "@/components/modals/MigrateVercelModal";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { BrandIcon } from "@/components/TechIcon";
import { api } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { useStreamer } from "@/lib/streamer";
import { ago, cn, shortHash } from "@/lib/utils";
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
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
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
    setLoading(false);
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
    setLoading(true);
    setErr("");
    load(ctrl.signal).catch((ex) => {
      if (!ctrl.signal.aborted) {
        setErr(ex instanceof Error ? ex.message : String(ex));
        setLoading(false);
      }
    });
    return () => ctrl.abort();
  }, [load, refreshKey]);

  useEffect(() => {
    if (!deps.some((d) => ["running", "queued"].includes(vState(d.state)))) return;
    const t = window.setTimeout(() => load().catch(() => {}), 5000);
    return () => clearTimeout(t);
  }, [deps, load]);

  const viewLogs = async (did: string) => {
    try {
      const ev = await api<Array<{ text: string }>>("GET", `/api/vercel/deployments/${did}/events`);
      onShowLogs("Build logs", (ev || []).map((e) => e.text).join("\n"));
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    }
  };

  const redeploy = async (d: VercelDeployment) => {
    const prod = d.target === "production";
    const { confirmed } = await confirmDialog({
      title: prod ? "Rebuild to production?" : "Rebuild deployment?",
      description: `Start a fresh build of this deployment${prod ? " to production" : ""}.`,
      confirmLabel: "Rebuild",
      variant: "primary",
    });
    if (!confirmed) return;
    try {
      await api("POST", `/api/vercel/deployments/${d.id}/redeploy`, { name: proj?.name || pid, production: prod });
      onToast("Redeploy started");
      setTimeout(onRefresh, 1500);
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    }
  };

  const rollback = async (did: string) => {
    const { confirmed } = await confirmDialog({
      title: "Roll back production?",
      description: "Point production traffic at this deployment immediately (instant, no rebuild).",
      confirmLabel: "Roll back",
      variant: "warning",
    });
    if (!confirmed) return;
    try {
      await api("POST", `/api/vercel/projects/${pid}/rollback/${did}`);
      onToast("Rolled back");
      setTimeout(onRefresh, 1500);
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    }
  };

  const promote = async (did: string) => {
    const { confirmed } = await confirmDialog({
      title: "Promote to production?",
      description: "Make this deployment the active production deployment.",
      confirmLabel: "Promote",
      variant: "primary",
    });
    if (!confirmed) return;
    try {
      await api("POST", `/api/vercel/projects/${pid}/promote/${did}`);
      onToast("Promoted");
      setTimeout(onRefresh, 1500);
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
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
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    } finally {
      setPending(null);
    }
  };

  const cancelDeploy = async (did: string) => {
    const { confirmed } = await confirmDialog({
      title: "Cancel deployment?",
      description: "Stop this in-progress Vercel deployment.",
      confirmLabel: "Cancel deployment",
      variant: "danger",
    });
    if (!confirmed) return;
    try {
      await api("POST", `/api/vercel/deployments/${did}/cancel`);
      onToast("Deployment canceled");
      setTimeout(onRefresh, 1500);
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    }
  };

  if (err) return <OgAlert variant="danger" title="Vercel project unavailable">{err}</OgAlert>;
  if (loading || !proj) return <PageSkeleton cards={2} />;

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
                "inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium transition-[color,background-color,border-color] duration-200 ease-snappy",
                paused ? "border-gold/40 bg-gold/10 text-gold" : "border-ok/30 bg-ok/10 text-ok"
              )}
            >
              <span className={cn("w-1.5 h-1.5 rounded-full transition-colors duration-200 ease-snappy", paused ? "bg-gold" : "bg-ok")} />
              {paused ? "Paused" : "Live"}
            </span>
            {proj.prodUrl && (
              <a
                href={`https://${proj.prodUrl}`}
                target="_blank"
                rel="noopener"
                className="inline-flex items-center gap-2 rounded-full border border-arc/25 bg-arc/10 px-3 py-1 text-xs text-arc hover:underline"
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
            <OgButton
              variant={paused ? "primary" : undefined}
              onClick={togglePause}
              loading={!!pending}
              aria-pressed={paused}
              title={paused ? "Serve the production deployment again" : "Stop serving (nothing is deleted)"}
              className="min-w-[118px]"
            >
              {/* keyed so each label swap enters with a short blur-crossfade */}
              <span
                key={pending || (paused ? "resume" : "pause")}
                className="inline-flex items-center gap-2 transition-[opacity,filter] duration-200 ease-snappy starting:opacity-0 starting:blur-[2px]"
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
              </span>
            </OgButton>
            <OgButton onClick={() => setMigrateOpen(true)}>
              <Server className="w-3.5 h-3.5" aria-hidden="true" />
              Migrate to VPS
            </OgButton>
            <OgButton variant="ghost" icon onClick={onRefresh} title="Refresh" aria-label="Refresh">
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            </OgButton>
          </>
        }
      />
      <MigrateVercelModal open={migrateOpen} onOpenChange={setMigrateOpen} pid={pid} onToast={onToast} />

      {paused && (
        <OgAlert variant="warning" title="Paused">
          Vercel isn&apos;t serving this project. Deployments are kept; Resume serves the current production deployment again.
        </OgAlert>
      )}

      <div className={cn("transition-opacity duration-200 ease-snappy", paused && "opacity-[0.55]")}>
      <OgTable>
        <thead>
          <tr>
            <th>State</th>
            <th>Env</th>
            <th>Commit</th>
            <th>When</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {deps.length ? (
            deps.map((d) => {
              const st = vState(d.state);
              return (
                <tr key={d.id}>
                  <td className="align-middle"><StatusDot state={st === "running" ? d.state : d.state} pulse={st === "running"} /></td>
                  <td className="align-middle">
                    <OgBadge variant={d.target === "production" ? 6 : undefined}>{d.target || "preview"}</OgBadge>
                  </td>
                  <td className="align-middle">
                    <div>
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono text-xs">{shortHash(d.commit)}</span>
                        <span>{d.message}</span>
                      </div>
                    </div>
                    {d.branch && <div className="font-mono text-xs text-muted">{d.branch}</div>}
                  </td>
                  <td className="whitespace-nowrap align-middle">{ago(d.created)}</td>
                  <td className="align-middle">
                    <div className="flex items-center justify-end gap-2 flex-wrap">
                      <OgButton size="sm" onClick={() => viewLogs(d.id)}>
                        <Terminal className="w-3 h-3" aria-hidden="true" />
                        Logs
                      </OgButton>
                      {["running", "queued"].includes(st) ? (
                        <OgButton size="sm" variant="danger" onClick={() => cancelDeploy(d.id)}>
                          <X className="w-3 h-3" aria-hidden="true" />
                          Cancel
                        </OgButton>
                      ) : (
                        <OgButton size="sm" onClick={() => redeploy(d)}>
                          <RotateCcw className="w-3 h-3" aria-hidden="true" />
                          Redeploy
                        </OgButton>
                      )}
                      {d.target === "production" && d.state === "READY" && (
                        <OgButton size="sm" className="og-button--warning" onClick={() => rollback(d.id)}>Roll back here</OgButton>
                      )}
                      {d.target !== "production" && d.state === "READY" && (
                        <OgButton size="sm" className="og-button--warning" onClick={() => promote(d.id)}>Promote</OgButton>
                      )}
                      {d.inspectorUrl && (
                        <a
                          href={d.inspectorUrl}
                          target="_blank"
                          rel="noopener"
                          className="inline-flex items-center gap-1 h-7 px-3 rounded-full text-xs text-muted hover:text-foreground hover:bg-card-2"
                        >
                          Open <ExternalLink className="w-3 h-3" aria-hidden="true" />
                        </a>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })
          ) : (
            <tr>
              <td colSpan={5} className="align-middle">
                <OgEmptyState compact title="No deployments" description="Deployments from Vercel will appear here." />
              </td>
            </tr>
          )}
        </tbody>
      </OgTable>
      </div>

      <section className="flex items-center justify-between gap-4 flex-wrap rounded-2xl border border-bad/25 bg-bad/[0.03] px-6 py-4">
        <div className="flex flex-col gap-1">
          <h3 className="m-0 text-sm font-semibold text-bad">Delete this project</h3>
          <p className="m-0 text-xs text-muted">
            Permanently removes it from Vercel with all deployments, domains and env variables. The GitHub repo stays.
          </p>
        </div>
        <OgButton variant="danger" onClick={() => setDeleteOpen(true)}>
          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          Delete project…
        </OgButton>
      </section>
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
