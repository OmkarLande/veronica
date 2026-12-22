import { useEffect, useState } from "react";
import { ExternalLink, RefreshCw, Search } from "lucide-react";
import { OgBadge, OgButton, OgCard, OgEmptyState, OgInput, OgSegmented, OgSelect } from "@og-ui/react";
import { ProjectChip } from "@/components/EntityChips";
import { FilterSummary } from "@/components/FilterSummary";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { BrandIcon } from "@/components/TechIcon";
import { AccountPicker } from "@/components/AccountPicker";
import { api, loadTopology } from "@/lib/api";
import { vercelProjectMatch } from "@/lib/graph";
import { useStreamer } from "@/lib/streamer";
import { ago, balancedCardSpan, balancedGridClass, cn } from "@/lib/utils";
import type { Project, VercelProject } from "@/types";

export function VercelPage({
  refreshKey,
  onRefresh,
}: {
  refreshKey: number;
  onRefresh: () => void;
}) {
  const [projects, setProjects] = useState<VercelProject[]>([]);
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
    setErr("");
    Promise.all([
      api<VercelProject[]>("GET", "/api/vercel/projects", undefined, ctrl.signal),
      loadTopology(ctrl.signal).catch(() => ({ graph: { projects: [] as Project[] } })),
    ])
      .then(([vp, t]) => {
        if (ctrl.signal.aborted) return;
        setProjects(vp || []);
        setVeroProjects(t.graph.projects || []);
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
        <PageHeader title="Vercel" micro="CLOUD DEPLOYMENTS" actions={<AccountPicker kind="vercel" onChange={onRefresh} />} />
        <OgCard>
          <h3 className="text-base font-semibold flex items-center gap-2 m-0">
            <BrandIcon name="vercel" className="w-4 h-4" />
            Connect Vercel
          </h3>
          <p className="text-sm text-muted">{err}</p>
          <a href="#/settings" className="og-button og-button--primary og-button--sm">
            Open Settings
          </a>
        </OgCard>
      </div>
    );
  }

  const frameworks = ["all", ...Array.from(new Set(projects.map((p) => p.framework || "other")))].slice(0, 8);
  const liveCount = projects.filter((p) => !p.paused).length;
  const pausedCount = projects.filter((p) => !!p.paused).length;
  const needle = q.trim().toLowerCase();
  const filtered = projects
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
        sub={`${projects.length} Vercel project${projects.length === 1 ? "" : "s"} alongside your self-hosted backend services.`}
        actions={
          <>
          <AccountPicker kind="vercel" onChange={onRefresh} />
          <OgButton onClick={onRefresh}>
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh
          </OgButton>
          </>
        }
      />

      <section className="flex flex-col gap-3">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="relative flex-1 min-w-[240px] max-w-[380px]">
              <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" aria-hidden="true" />
              <OgInput
                data-page-search="true"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Filter Vercel projects, repos, or domains… (Press F)"
                aria-label="Filter Vercel projects"
                className="vero-input-icon"
              />
            </div>
            <OgSelect
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as "updated" | "name" | "framework")}
              className="og-select--sm w-auto"
              aria-label="Sort Vercel projects"
            >
              <option value="updated">Sort: Recently updated</option>
              <option value="name">Sort: Name A–Z</option>
              <option value="framework">Sort: Framework</option>
            </OgSelect>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <OgSegmented
              size="sm"
              value={status}
              onValueChange={setStatus}
              label="Project status"
              options={[
                { value: "live", label: "Live", count: liveCount },
                { value: "paused", label: "Paused", count: pausedCount },
                { value: "all", label: "All", count: projects.length },
              ]}
            />
            <OgSegmented
              size="sm"
              label="Filter by framework"
              value={fw}
              onValueChange={setFw}
              options={frameworks.map((f) => ({
                value: f,
                label: f === "all" ? "All" : f,
                count: f === "all" ? projects.length : projects.filter((p) => (p.framework || "other") === f).length,
              }))}
            />
            <OgSegmented
              size="sm"
              label="Filter by link status"
              value={linkFilter}
              onValueChange={setLinkFilter}
              options={[
                { value: "all", label: "All projects" },
                { value: "linked", label: "Linked to Veronica" },
                { value: "domain", label: "Has prod URL" },
              ]}
            />
          </div>
        </div>

        <FilterSummary
          shown={filtered.length}
          total={projects.length}
          label="Vercel projects"
          hasActiveFilters={hasActiveFilters}
          onReset={() => {
            setQ("");
            setFw("all");
            setLinkFilter("all");
            setStatus("live");
          }}
        />

        {loading ? (
          <PageSkeleton cards={6} />
        ) : filtered.length === 0 ? (
          <OgEmptyState
            title={projects.length > 0 && status === "live" && !q && fw === "all" && linkFilter === "all" ? "No live Vercel projects" : "No matching Vercel projects"}
            description={
              projects.length > 0 && status === "live" && !q && fw === "all" && linkFilter === "all"
                ? "All projects in this account are currently paused."
                : hasActiveFilters
                ? "Try clearing your active filters."
                : "No Vercel projects found for this account."
            }
            actions={
              projects.length > 0 && status === "live" && !q && fw === "all" && linkFilter === "all" ? (
                <OgButton onClick={() => setStatus("all")}>Show all</OgButton>
              ) : hasActiveFilters ? (
                <OgButton
                  onClick={() => {
                    setQ("");
                    setFw("all");
                    setLinkFilter("all");
                    setStatus(status === "paused" ? "all" : "live");
                  }}
                >
                  Clear filters
                </OgButton>
              ) : undefined
            }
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
                    <div className="og-card__footer--divided flex items-center gap-2">
                      {p.prodUrl ? (
                        <a
                          href={`https://${p.prodUrl}`}
                          target="_blank"
                          rel="noopener"
                          className="og-button og-button--sm inline-flex items-center gap-2"
                        >
                          <ExternalLink className="w-3 h-3" aria-hidden="true" />
                          Visit
                        </a>
                      ) : (
                        <span />
                      )}
                      <a
                        href={`#/vercel/${p.id}`}
                        className="og-button og-button--primary og-button--sm inline-flex items-center"
                      >
                        Deployments →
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
                            <a href={`https://${p.prodUrl}`} target="_blank" rel="noopener" className="text-arc hover:underline">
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
                        <span className="text-xs uppercase tracking-wider text-muted block">Linked Veronica Project</span>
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
