import { useEffect, useState } from "react";
import { ExternalLink, RefreshCw, Search } from "lucide-react";
import { OgAlert, OgBadge, OgButton, OgCard, OgEmptyState, OgInput, OgMenuItem, OgSegmented, OgSelect } from "@og-ui/react";
import { FilterSummary } from "@/components/FilterSummary";
import { MoreMenu } from "@/components/MoreMenu";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { AccountPicker } from "@/components/AccountPicker";
import { api } from "@/lib/api";
import { useStreamer } from "@/lib/streamer";
import { ago, balancedCardSpan, balancedGridClass, cn, errorText } from "@/lib/utils";
import type { RenderService } from "@/types";

export const RENDER_TYPE: Record<string, string> = {
  web_service: "Web service",
  static_site: "Static site",
  private_service: "Private service",
  background_worker: "Worker",
  cron_job: "Cron job",
};

export function RenderPage({ refreshKey, onRefresh }: { refreshKey: number; onRefresh: () => void }) {
  const [services, setServices] = useState<RenderService[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [type, setType] = useState("all");
  const [status, setStatus] = useState<"live" | "suspended" | "all">("live");
  const st = useStreamer();

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    api<RenderService[]>("GET", "/api/render/services", undefined, ctrl.signal)
      .then((s) => {
        if (ctrl.signal.aborted) return;
        setServices(s || []);
        setErr("");
        setLoading(false);
      })
      .catch((ex) => {
        if (!ctrl.signal.aborted) {
          setErr(errorText(ex));
          setLoading(false);
        }
      });
    return () => ctrl.abort();
  }, [refreshKey]);

  // The old account's services must not show under the new one's name.
  const switchAccount = () => {
    setServices(null);
    onRefresh();
  };

  if (err && !services) {
    const notConnected = err.includes("is not connected");
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Render" micro="CLOUD SERVICES" actions={<AccountPicker kind="render" onChange={switchAccount} />} />
        <OgEmptyState
          title={notConnected ? "Connect Render" : "Couldn't load services"}
          description={notConnected ? "Add a Render account to see its services here." : err}
          actions={
            notConnected ? (
              <a href="#/settings" className="og-button og-button--primary">Open Settings</a>
            ) : (
              <OgButton variant="primary" loading={loading} onClick={onRefresh}>Try again</OgButton>
            )
          }
        />
      </div>
    );
  }

  const all = services ?? [];
  const types = Array.from(new Set(all.map((s) => s.type)));
  const suspendedCount = all.filter((s) => !!s.suspended).length;
  const needle = q.trim().toLowerCase();
  const filtered = all.filter(
    (s) =>
      (status === "all" || (status === "live" ? !s.suspended : !!s.suspended)) &&
      (type === "all" || s.type === type) &&
      (!needle || `${s.name} ${s.repo} ${s.url} ${s.runtime}`.toLowerCase().includes(needle))
  );
  const hasActiveFilters = q !== "" || type !== "all" || status !== "live";
  const reset = () => {
    setQ("");
    setType("all");
    setStatus("live");
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Render"
        micro="CLOUD SERVICES"
        sub={services ? `${all.length} service${all.length === 1 ? "" : "s"} on Render.` : "Services on Render."}
        actions={
          <>
          <AccountPicker kind="render" onChange={switchAccount} />
          <OgButton loading={loading && !!services} onClick={onRefresh}>
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh
          </OgButton>
          </>
        }
      />

      {err && <OgAlert variant="danger" role="alert" title="Couldn't refresh">{err}</OgAlert>}

      <section className="flex flex-col gap-3">
        {/* Nothing to filter in an empty account. */}
        {(!services || all.length > 0) && <>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative flex-1 min-w-[220px] max-w-[380px]">
            <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" aria-hidden="true" />
            <OgInput
              data-page-search="true"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search name, repo or URL (F)"
              aria-label="Search Render services"
              className="vero-input-icon"
            />
          </div>
          <OgSegmented
            size="sm"
            value={status}
            onValueChange={setStatus}
            label="Service status"
            options={[
              { value: "live", label: "Live", count: all.length - suspendedCount },
              { value: "suspended", label: "Suspended", count: suspendedCount },
              { value: "all", label: "All", count: all.length },
            ]}
          />
          {types.length > 1 && (
            <OgSelect value={type} onChange={(e) => setType(e.target.value)} className="og-select--sm w-auto" aria-label="Filter by service type">
              <option value="all">Any type</option>
              {types.map((t) => <option key={t} value={t}>{RENDER_TYPE[t] || t}</option>)}
            </OgSelect>
          )}
        </div>

        </>}
        <FilterSummary
          shown={filtered.length}
          total={all.length}
          label="Render services"
          hasActiveFilters={hasActiveFilters}
          onReset={reset}
        />

        {!services ? (
          <PageSkeleton cards={6} header={false} />
        ) : all.length === 0 ? (
          <OgEmptyState
            title="No Render services yet"
            description="Services you create on Render show up here, with their deploys and logs."
            actions={
              <a href="https://dashboard.render.com" target="_blank" rel="noopener" className="og-button inline-flex items-center gap-2">
                Open Render <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </a>
            }
          />
        ) : filtered.length === 0 ? (
          <OgEmptyState
            title={hasActiveFilters ? "No services match these filters" : "No live services"}
            description={hasActiveFilters ? `${all.length} hidden by the search or filters above.` : "Everything in this account is suspended."}
            actions={hasActiveFilters ? <OgButton onClick={reset}>Clear filters</OgButton> : <OgButton onClick={() => setStatus("all")}>Show all</OgButton>}
          />
        ) : (
          <div className={balancedGridClass(filtered.length)}>
            {filtered.map((s, idx) => (
              <OgCard
                key={s.id}
                className={cn("hover:border-border-hi", balancedCardSpan(idx, filtered.length))}
                footer={
                  <div className="og-card__footer--divided flex items-center justify-between gap-2">
                    <span className="text-xs text-muted">{s.updatedAt ? `Updated ${ago(Date.parse(s.updatedAt))}` : ""}</span>
                    <div className="flex items-center gap-2">
                      <a href={`#/render/${s.id}`} aria-label={`Deploys of ${s.name}`} className="og-button og-button--sm">
                        Deploys
                      </a>
                      {s.dashboardUrl && (
                        <MoreMenu size="sm" label={`More actions for ${s.name}`}>
                          <OgMenuItem onClick={() => window.open(s.dashboardUrl, "_blank", "noopener")}>
                            Open in Render <ExternalLink className="w-3 h-3" aria-hidden="true" />
                          </OgMenuItem>
                        </MoreMenu>
                      )}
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
                        <a href={s.url} target="_blank" rel="noopener" className="text-foreground underline underline-offset-2 truncate block">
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
