import { useEffect, useState } from "react";
import { ExternalLink, RefreshCw, Search } from "lucide-react";
import { OgAlert, OgBadge, OgButton, OgCard, OgEmptyState, OgInput, OgSegmented, OgSelect } from "@og-ui/react";
import { ProjectChip } from "@/components/EntityChips";
import { FilterSummary } from "@/components/FilterSummary";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { BrandIcon } from "@/components/TechIcon";
import { AccountPicker } from "@/components/AccountPicker";
import { api, loadTopology } from "@/lib/api";
import { vercelProjectMatch } from "@/lib/graph";
import { useStreamer } from "@/lib/streamer";
import { ago, balancedCardSpan, balancedGridClass, cn, errorText } from "@/lib/utils";
import type { Project, VercelProject } from "@/types";

export function VercelPage({
  refreshKey,
  onRefresh,
}: {
  refreshKey: number;
  onRefresh: () => void;
}) {
  const [projects, setProjects] = useState<VercelProject[] | null>(null);
  const [veroProjects, setVeroProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  const [q, setQ] = useState("");
  const [fw, setFw] = useState("all");
  const [status, setStatus] = useState<"live" | "paused" | "all">("live");
  const st = useStreamer();
  const [linkFilter, setLinkFilter] = useState<"all" | "linked" | "domain">("all");
  const [sortBy, setSortBy] = useState<"updated" | "name" | "framework">("updated");

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    Promise.all([
      api<VercelProject[]>("GET", "/api/vercel/projects", undefined, ctrl.signal),
      loadTopology(ctrl.signal).catch(() => ({ graph: { projects: [] as Project[] } })),
    ])
      .then(([vp, t]) => {
        if (ctrl.signal.aborted) return;
        setProjects(vp || []);
        setErr("");
        setVeroProjects(t.graph.projects || []);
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

  const reset = () => {
    setQ("");
    setFw("all");
    setLinkFilter("all");
    setStatus("live");
  };
  // The old account's projects must not show under the new one's name.
  const switchAccount = () => {
    setProjects(null);
    setErr("");
    reset();
    onRefresh();
  };

  if (err && !projects) {
    const notConnected = err.includes("is not connected");
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Vercel" micro="CLOUD DEPLOYMENTS" actions={<AccountPicker kind="vercel" onChange={switchAccount} />} />
        <OgEmptyState
          title={notConnected ? "Connect Vercel" : "Couldn't load projects"}
          description={notConnected ? "Add a Vercel account to see its projects here." : err}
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

  const all = projects ?? [];
  const frameworks = Array.from(new Set(all.map((p) => p.framework || "other"))).sort();
  const pausedCount = all.filter((p) => !!p.paused).length;
  const needle = q.trim().toLowerCase();
  const filtered = all
    .filter((p) => {
      if (status === "live" && p.paused) return false;
      if (status === "paused" && !p.paused) return false;
      const pFw = p.framework || "other";
      if (fw !== "all" && pFw !== fw) return false;
      if (linkFilter === "linked" && !vercelProjectMatch(p, veroProjects)) return false;
      if (linkFilter === "domain" && !p.prodUrl) return false;
      if (needle && !`${p.name} ${p.repo} ${p.prodUrl} ${pFw}`.toLowerCase().includes(needle)) return false;
      return true;
    })
    .sort((a, b) => {
      if (sortBy === "name") return a.name.localeCompare(b.name);
      if (sortBy === "framework") return (a.framework || "zzz").localeCompare(b.framework || "zzz");
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });

  const hasActiveFilters = q !== "" || fw !== "all" || linkFilter !== "all" || status !== "live";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Vercel"
        micro="CLOUD DEPLOYMENTS"
        sub={projects ? `${all.length} project${all.length === 1 ? "" : "s"} on Vercel, next to what you host yourself.` : "Projects on Vercel, next to what you host yourself."}
        actions={
          <>
          <AccountPicker kind="vercel" onChange={switchAccount} />
          <OgButton loading={loading && !!projects} onClick={onRefresh}>
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh
          </OgButton>
          </>
        }
      />

      {err && <OgAlert variant="danger" role="alert" title="Couldn't refresh">{err}</OgAlert>}

      <section className="flex flex-col gap-3">
        {/* Nothing to filter in an empty account. */}
        {(!projects || all.length > 0) && <>
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="relative flex-1 min-w-[220px] max-w-[380px]">
              <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" aria-hidden="true" />
              <OgInput
                data-page-search="true"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search name, repo or domain (F)"
                aria-label="Search Vercel projects"
                className="vero-input-icon"
              />
            </div>
            <OgSegmented
              size="sm"
              value={status}
              onValueChange={setStatus}
              label="Project status"
              options={[
                { value: "live", label: "Live", count: all.length - pausedCount },
                { value: "paused", label: "Paused", count: pausedCount },
                { value: "all", label: "All", count: all.length },
              ]}
            />
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <OgSelect value={fw} onChange={(e) => setFw(e.target.value)} className="og-select--sm w-auto" aria-label="Filter by framework">
              <option value="all">Any framework</option>
              {frameworks.map((f) => <option key={f} value={f}>{f}</option>)}
            </OgSelect>
            <OgSelect value={linkFilter} onChange={(e) => setLinkFilter(e.target.value as typeof linkFilter)} className="og-select--sm w-auto" aria-label="Filter by link or domain">
              <option value="all">Linked or not</option>
              <option value="linked">Linked to Veronica</option>
              <option value="domain">Has a production domain</option>
            </OgSelect>
            <OgSelect value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)} className="og-select--sm w-auto" aria-label="Sort Vercel projects">
              <option value="updated">Sort: Recently updated</option>
              <option value="name">Sort: Name A–Z</option>
              <option value="framework">Sort: Framework</option>
            </OgSelect>
          </div>
        </div>

        </>}
        <FilterSummary
          shown={filtered.length}
          total={all.length}
          label="Vercel projects"
          hasActiveFilters={hasActiveFilters}
          onReset={reset}
        />

        {!projects ? (
          <PageSkeleton cards={6} header={false} />
        ) : all.length === 0 ? (
          <OgEmptyState
            title="No Vercel projects yet"
            description="Projects you create on Vercel show up here, where you can watch builds and move them to your own server."
            actions={
              <a href="https://vercel.com/new" target="_blank" rel="noopener" className="og-button inline-flex items-center gap-2">
                Open Vercel <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </a>
            }
          />
        ) : filtered.length === 0 ? (
          <OgEmptyState
            title={hasActiveFilters ? "No projects match these filters" : "No live projects"}
            description={hasActiveFilters ? `${all.length} hidden by the search or filters above.` : "Everything in this account is paused."}
            actions={hasActiveFilters ? <OgButton onClick={reset}>Clear filters</OgButton> : <OgButton onClick={() => setStatus("all")}>Show all</OgButton>}
          />
        ) : (
          <div className={balancedGridClass(filtered.length)}>
            {filtered.map((p, idx) => {
              const linked = vercelProjectMatch(p, veroProjects);
              return (
                <OgCard
                  key={p.id}
                  className={cn("hover:border-border-hi", balancedCardSpan(idx, filtered.length))}
                  footer={
                    <div className="og-card__footer--divided flex items-center justify-end">
                      <a href={`#/vercel/${p.id}`} aria-label={`Deployments of ${p.name}`} className="og-button og-button--sm">
                        Deployments
                      </a>
                    </div>
                  }
                >
                  <div className="flex flex-col gap-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 !rounded-[var(--og-radius-sm)] og-surface og-surface--inset text-foreground flex items-center justify-center shrink-0">
                          <BrandIcon name={p.framework || "vercel"} className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <a href={`#/vercel/${p.id}`} className="font-bold text-[15.5px] text-foreground hover:text-arc truncate block">
                            {p.name}
                          </a>
                          <div className="font-mono text-xs text-muted truncate">{p.repo ? st.repo(p.repo) : "No git repo"}</div>
                        </div>
                      </div>
                      <div className="flex gap-2 shrink-0">
                        {p.paused && <OgBadge variant="warning">Paused</OgBadge>}
                        <OgBadge>{p.framework || "web"}</OgBadge>
                      </div>
                    </div>

                    <div className="og-surface og-surface--inset grid grid-cols-2 gap-3 !rounded-[var(--og-radius-md)] px-3 py-3 text-xs">
                      <div className="min-w-0">
                        <span className="text-xs text-muted block">Production</span>
                        <span className="truncate block">
                          {p.prodUrl ? (
                            <a href={`https://${p.prodUrl}`} target="_blank" rel="noopener" className="text-foreground underline underline-offset-2">
                              {st.domain(p.prodUrl)}
                            </a>
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <span className="text-xs text-muted block">Updated</span>
                        <span className="text-muted-fg block">{p.updatedAt ? ago(p.updatedAt) : "—"}</span>
                      </div>
                    </div>

                    {linked && (
                      <div className="space-y-1">
                        <span className="text-xs uppercase tracking-wider text-muted block">Linked Veronica project</span>
                        <ProjectChip project={linked} />
                      </div>
                    )}
                  </div>
                </OgCard>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
