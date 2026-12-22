import { useEffect, useState } from "react";
import { Cloud, ExternalLink, RefreshCw, Search } from "lucide-react";
import { OgBadge, OgButton, OgCard, OgEmptyState, OgInput, OgSegmented } from "@og-ui/react";
import { FilterSummary } from "@/components/FilterSummary";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { AccountPicker } from "@/components/AccountPicker";
import { api } from "@/lib/api";
import { useStreamer } from "@/lib/streamer";
import { ago, balancedCardSpan, balancedGridClass, cn } from "@/lib/utils";
import type { RenderService } from "@/types";

export const RENDER_TYPE: Record<string, string> = {
  web_service: "Web service",
  static_site: "Static site",
  private_service: "Private service",
  background_worker: "Worker",
  cron_job: "Cron job",
};

export function RenderPage({ refreshKey, onRefresh }: { refreshKey: number; onRefresh: () => void }) {
  const [services, setServices] = useState<RenderService[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [type, setType] = useState("all");
  const [status, setStatus] = useState<"live" | "suspended" | "all">("live");
  const st = useStreamer();

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setErr("");
    api<RenderService[]>("GET", "/api/render/services", undefined, ctrl.signal)
      .then((s) => {
        if (ctrl.signal.aborted) return;
        setServices(s || []);
        setLoading(false);
      })
      .catch((ex) => {
        if (!ctrl.signal.aborted) {
          setErr(ex instanceof Error ? ex.message : String(ex));
          setLoading(false);
        }
      });
    return () => ctrl.abort();
  }, [refreshKey]);

  if (err) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Render" micro="CLOUD SERVICES" actions={<AccountPicker kind="render" onChange={onRefresh} />} />
        <OgCard>
          <h3 className="text-base font-semibold flex items-center gap-2 m-0">
            <Cloud className="w-4 h-4" aria-hidden="true" />
            Connect Render
          </h3>
          <p className="text-sm text-muted">{err}</p>
          <a href="#/settings" className="og-button og-button--primary og-button--sm">
            Open Settings
          </a>
        </OgCard>
      </div>
    );
  }

  const types = ["all", ...Array.from(new Set(services.map((s) => s.type)))];
  const liveCount = services.filter((s) => !s.suspended).length;
  const suspendedCount = services.filter((s) => !!s.suspended).length;
  const needle = q.trim().toLowerCase();
  const filtered = services.filter(
    (s) =>
      (status === "all" || (status === "live" ? !s.suspended : !!s.suspended)) &&
      (type === "all" || s.type === type) &&
      (!needle || `${s.name} ${s.repo} ${s.url} ${s.runtime}`.toLowerCase().includes(needle))
  );
  const hasActiveFilters = q !== "" || type !== "all" || status !== "live";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Render"
        micro="CLOUD SERVICES"
        sub={`${services.length} Render service${services.length === 1 ? "" : "s"}.`}
        actions={
          <>
          <AccountPicker kind="render" onChange={onRefresh} />
          <OgButton onClick={onRefresh}>
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh
          </OgButton>
          </>
        }
      />

      <section className="flex flex-col gap-3">
        <div className="space-y-3">
          <div className="relative flex-1 min-w-[240px] max-w-[380px]">
            <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" aria-hidden="true" />
            <OgInput
              data-page-search="true"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Filter Render services… (Press F)"
              aria-label="Filter Render services"
              className="vero-input-icon"
            />
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <OgSegmented
              size="sm"
              value={status}
              onValueChange={setStatus}
              label="Service status"
              options={[
                { value: "live", label: "Live", count: liveCount },
                { value: "suspended", label: "Suspended", count: suspendedCount },
                { value: "all", label: "All", count: services.length },
              ]}
            />
            <OgSegmented
              size="sm"
              label="Filter by service type"
              value={type}
              onValueChange={setType}
              options={types.map((t) => ({
                value: t,
                label: t === "all" ? "All" : RENDER_TYPE[t] || t,
                count: t === "all" ? services.length : services.filter((s) => s.type === t).length,
              }))}
            />
          </div>
        </div>

        <FilterSummary
          shown={filtered.length}
          total={services.length}
          label="Render services"
          hasActiveFilters={hasActiveFilters}
          onReset={() => {
            setQ("");
            setType("all");
            setStatus("live");
          }}
        />

        {loading ? (
          <PageSkeleton cards={6} />
        ) : filtered.length === 0 ? (
          <OgEmptyState
            title={services.length > 0 && status === "live" && !q && type === "all" ? "No live Render services" : "No Render services match"}
            description={
              services.length > 0 && status === "live" && !q && type === "all"
                ? "All services in this account are currently suspended."
                : hasActiveFilters
                ? "Try clearing your active filters."
                : "No services found for this Render account."
            }
            actions={
              services.length > 0 && status === "live" && !q && type === "all" ? (
                <OgButton onClick={() => setStatus("all")}>Show all</OgButton>
              ) : hasActiveFilters ? (
                <OgButton
                  onClick={() => {
                    setQ("");
                    setType("all");
                    setStatus(status === "suspended" ? "all" : "live");
                  }}
                >
                  Clear filters
                </OgButton>
              ) : undefined
            }
          />
        ) : (
          <div className={balancedGridClass(filtered.length)}>
            {filtered.map((s, idx) => (
              <OgCard
                key={s.id}
                className={cn("hover:border-border-hi", balancedCardSpan(idx, filtered.length))}
                footer={
                  <div className="og-card__footer--divided flex items-center gap-2">
                    <span className="text-xs text-muted">{s.updatedAt ? `updated ${ago(Date.parse(s.updatedAt))}` : ""}</span>
                    <div className="flex gap-2">
                      {s.dashboardUrl && (
                        <a
                          href={s.dashboardUrl}
                          target="_blank"
                          rel="noopener"
                          className="og-button og-button--sm inline-flex items-center gap-1"
                        >
                          Render <ExternalLink className="w-3 h-3" aria-hidden="true" />
                        </a>
                      )}
                      <a
                        href={`#/render/${s.id}`}
                        className="og-button og-button--primary og-button--sm inline-flex items-center"
                      >
                        Deploys →
                      </a>
                    </div>
                  </div>
                }
              >
                <div className="flex flex-col gap-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <a href={`#/render/${s.id}`} className="font-bold text-[15.5px] text-foreground hover:text-arc truncate block">
                        {s.name}
                      </a>
                      <div className="font-mono text-xs text-muted truncate">{s.repo ? st.repo(s.repo) : "No git repo"}</div>
                    </div>
                    <div className="flex gap-2 shrink-0">
                      {s.suspended && <OgBadge variant="warning">Suspended</OgBadge>}
                      <OgBadge>{RENDER_TYPE[s.type] || s.type}</OgBadge>
                    </div>
                  </div>
                  <div className="og-surface og-surface--inset grid grid-cols-2 gap-3 !rounded-[var(--og-radius-md)] px-3 py-3 text-xs">
                    <div className="min-w-0">
                      <span className="text-xs text-muted block">URL</span>
                      {s.url ? (
                        <a href={s.url} target="_blank" rel="noopener" className="text-arc hover:underline truncate block">
                          {st.domain(s.url.replace(/^https?:\/\//, ""))}
                        </a>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </div>
                    <div className="min-w-0">
                      <span className="text-xs text-muted block">Runtime · region</span>
                      <span className="text-muted-fg block truncate">{[s.runtime, s.region].filter(Boolean).join(" · ") || "—"}</span>
                    </div>
                  </div>
                </div>
              </OgCard>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
