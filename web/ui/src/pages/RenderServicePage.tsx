import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Globe, Pause, Play, RefreshCw, Rocket, Trash2 } from "lucide-react";
import { OgAlert, OgBadge, OgButton, OgEmptyState, OgTable } from "@og-ui/react";
import { StatusDot } from "@/components/EntityChips";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { DangerDeleteModal } from "@/components/modals/DangerDeleteModal";
import { api } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { useStreamer } from "@/lib/streamer";
import { ago, cn, shortHash } from "@/lib/utils";
import type { RenderDeploy, RenderService } from "@/types";
import { RENDER_TYPE } from "./RenderPage";

const rState = (s: string) =>
  ({
    live: "success",
    deactivated: "stopped",
    build_failed: "failed",
    update_failed: "failed",
    pre_deploy_failed: "failed",
    canceled: "failed",
    created: "queued",
    queued: "queued",
    build_in_progress: "running",
    update_in_progress: "running",
    pre_deploy_in_progress: "running",
  }[s] || "queued");

export function RenderServicePage({
  id,
  refreshKey,
  onRefresh,
  onToast,
}: {
  id: string;
  refreshKey: number;
  onRefresh: () => void;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const [svc, setSvc] = useState<RenderService | null>(null);
  const [deploys, setDeploys] = useState<RenderDeploy[]>([]);
  const [err, setErr] = useState("");
  const [pending, setPending] = useState<"suspend" | "resume" | "deploy" | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const stream = useStreamer();
  const confirmDialog = useConfirm();

  const load = useCallback(async (signal?: AbortSignal) => {
    const [ss, ds] = await Promise.all([
      api<RenderService[]>("GET", "/api/render/services", undefined, signal),
      api<RenderDeploy[]>("GET", `/api/render/services/${id}/deploys`, undefined, signal),
    ]);
    if (signal?.aborted) return;
    setSvc(ss.find((s) => s.id === id) || null);
    setDeploys(ds || []);
  }, [id]);

  const loadDeleteStats = useCallback(
    async () => [
      { label: "Deploys", value: deploys.length >= 20 ? "20+" : String(deploys.length) },
      { label: "Type", value: RENDER_TYPE[svc?.type || ""] || svc?.type || "—" },
      { label: "Region", value: svc?.region || "—" },
    ],
    [deploys.length, svc?.type, svc?.region]
  );

  useEffect(() => {
    const ctrl = new AbortController();
    setErr("");
    load(ctrl.signal).catch((ex) => {
      if (!ctrl.signal.aborted) setErr(ex instanceof Error ? ex.message : String(ex));
    });
    return () => ctrl.abort();
  }, [load, refreshKey]);

  useEffect(() => {
    if (!deploys.some((d) => ["running", "queued"].includes(rState(d.status)))) return;
    const t = window.setTimeout(() => load().catch(() => {}), 5000);
    return () => clearTimeout(t);
  }, [deploys, load]);

  // One toggle: Suspend when live, Resume when suspended. State comes from the
  // successful response; Render can briefly report the old state on a re-fetch.
  const toggleSuspend = async () => {
    if (!svc || pending) return;
    const resume = svc.suspended;
    if (!resume) {
      const { confirmed } = await confirmDialog({
        title: `Suspend ${svc.name}?`,
        description: "It stops serving until you resume it. Nothing is deleted.",
        confirmLabel: "Suspend service",
        variant: "warning",
      });
      if (!confirmed) return;
    }
    setPending(resume ? "resume" : "suspend");
    try {
      await api("POST", `/api/render/services/${id}/${resume ? "resume" : "suspend"}`);
      setSvc({ ...svc, suspended: !resume });
      onToast(resume ? `${svc.name} is live again` : `${svc.name} is suspended`);
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    } finally {
      setPending(null);
    }
  };

  const deploy = async () => {
    if (!svc || pending) return;
    const { confirmed } = await confirmDialog({
      title: `Deploy ${svc.name}?`,
      description: `Deploy the latest commit of ${svc.branch || "the branch"}.`,
      confirmLabel: "Deploy",
      variant: "primary",
    });
    if (!confirmed) return;
    setPending("deploy");
    try {
      await api("POST", `/api/render/services/${id}/deploy`);
      onToast("Deploy started");
      load().catch(() => {});
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    } finally {
      setPending(null);
    }
  };

  const rollback = async (did: string) => {
    const { confirmed } = await confirmDialog({
      title: "Roll back service?",
      description: "Roll back this Render service to the selected deploy.",
      confirmLabel: "Roll back",
      variant: "warning",
    });
    if (!confirmed) return;
    try {
      await api("POST", `/api/render/services/${id}/rollback/${did}`);
      onToast("Rollback started");
      setTimeout(onRefresh, 1500);
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    }
  };

  if (err) return <OgAlert variant="danger" title="Render service unavailable">{err}</OgAlert>;
  if (!svc) return <PageSkeleton cards={2} />;

  const suspended = svc.suspended;
  const toggling = pending === "suspend" || pending === "resume";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={svc.name}
        micro={(RENDER_TYPE[svc.type] || svc.type).toUpperCase()}
        breadcrumbs={[
          { label: "Render", href: "#/render" },
          { label: svc.name },
        ]}
        sub={
          <>
            <span
              aria-live="polite"
              className={cn(
                "inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium transition-[color,background-color,border-color] duration-200 ease-snappy",
                suspended ? "border-gold/40 bg-gold/10 text-gold" : "border-ok/30 bg-ok/10 text-ok"
              )}
            >
              <span className={cn("w-1.5 h-1.5 rounded-full transition-colors duration-200 ease-snappy", suspended ? "bg-gold" : "bg-ok")} />
              {suspended ? "Suspended" : "Live"}
            </span>
            {svc.url && (
              <a
                href={svc.url}
                target="_blank"
                rel="noopener"
                className="inline-flex items-center gap-2 rounded-full border border-arc/25 bg-arc/10 px-3 py-1 text-xs text-arc hover:underline"
              >
                <Globe className="w-3 h-3" />
                <span>{stream.domain(svc.url.replace(/^https?:\/\//, ""))}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
            {svc.repo && (
              <OgBadge>
                <span className="font-mono">{stream.repo(svc.repo)}</span>
                {svc.branch && <span className="text-muted">@{svc.branch}</span>}
              </OgBadge>
            )}
          </>
        }
        actions={
          <>
            <OgButton
              variant={suspended ? "primary" : undefined}
              onClick={toggleSuspend}
              disabled={!!pending && !toggling}
              loading={toggling}
              aria-pressed={suspended}
              title={suspended ? "Serve this service again" : "Stop serving (nothing is deleted)"}
              className="min-w-[124px]"
            >
              {/* keyed so each label swap enters with a short blur-crossfade */}
              <span
                key={toggling ? pending : suspended ? "resume" : "suspend"}
                className="inline-flex items-center gap-2 transition-[opacity,filter] duration-200 ease-snappy starting:opacity-0 starting:blur-[2px]"
              >
                {toggling ? (
                  pending === "suspend" ? "Suspending…" : "Resuming…"
                ) : suspended ? (
                  <>
                    <Play className="w-3.5 h-3.5" aria-hidden="true" />
                    Resume
                  </>
                ) : (
                  <>
                    <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                    Suspend
                  </>
                )}
              </span>
            </OgButton>
            <OgButton variant={suspended ? undefined : "primary"} onClick={deploy} disabled={!!pending && pending !== "deploy"} loading={pending === "deploy"}>
              {pending !== "deploy" && <Rocket className="w-3.5 h-3.5" aria-hidden="true" />}
              Deploy
            </OgButton>
            <OgButton variant="ghost" icon onClick={onRefresh} title="Refresh" aria-label="Refresh">
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            </OgButton>
          </>
        }
      />

      {suspended && (
        <OgAlert variant="warning" title="Suspended">
          Render isn&apos;t running this service. Its settings and deploys are kept; Resume starts it again.
        </OgAlert>
      )}

      <div className={cn("transition-opacity duration-200 ease-snappy", suspended && "opacity-[0.55]")}>
        <OgTable>
          <thead>
            <tr>
              <th>Status</th>
              <th>Commit</th>
              <th>Trigger</th>
              <th>When</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {deploys.length ? (
              deploys.map((d, i) => {
                const st = rState(d.status);
                return (
                  <tr key={d.id}>
                    <td className="align-middle"><StatusDot state={d.status} pulse={st === "running"} /></td>
                    <td className="align-middle">
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono text-xs">{shortHash(d.commit)}</span>
                        <span>{d.message}</span>
                      </div>
                    </td>
                    <td className="align-middle"><OgBadge>{d.trigger || "—"}</OgBadge></td>
                    <td className="whitespace-nowrap align-middle">{d.createdAt ? ago(Date.parse(d.createdAt)) : "—"}</td>
                    <td className="align-middle">
                      <div className="flex justify-end">
                        {i > 0 && (st === "success" || d.status === "deactivated") ? (
                          <OgButton size="sm" className="og-button--warning" onClick={() => rollback(d.id)}>Roll back here</OgButton>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={5} className="align-middle">
                  <OgEmptyState compact title="No deploys" description="Triggered deploys for this service will appear here." />
                </td>
              </tr>
            )}
          </tbody>
        </OgTable>
      </div>

      <section className="flex items-center justify-between gap-4 flex-wrap rounded-2xl border border-bad/25 bg-bad/[0.03] px-6 py-4">
        <div className="flex flex-col gap-1">
          <h3 className="m-0 text-sm font-semibold text-bad">Delete this service</h3>
          <p className="m-0 text-xs text-muted">
            Permanently removes it from Render with its deploys, env variables and any attached disk. The GitHub repo stays.
          </p>
        </div>
        <OgButton variant="danger" onClick={() => setDeleteOpen(true)}>
          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          Delete service…
        </OgButton>
      </section>
      <DangerDeleteModal
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Delete Render service"
        name={svc.name}
        intro={<>This permanently deletes <strong className="text-foreground">{svc.name}</strong> on Render with its deploys, env variables and any attached disk (its data is gone).</>}
        loadStats={loadDeleteStats}
        note={`The GitHub repo${svc.repo ? ` (${stream.repo(svc.repo)})` : ""} is not touched.`}
        reversible={
          suspended
            ? undefined
            : {
                text: "Suspending stops it running and can be undone.",
                label: "Suspend instead",
                onClick: () => {
                  setDeleteOpen(false);
                  toggleSuspend();
                },
              }
        }
        onDelete={async (confirmName) => {
          await api("DELETE", `/api/render/services/${id}`, { confirmName });
          onToast(`${svc.name} deleted from Render`);
          location.hash = "#/render";
        }}
      />
    </div>
  );
}
