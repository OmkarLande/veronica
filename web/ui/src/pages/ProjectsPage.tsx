import { useEffect, useState } from "react";
import { OgButton, OgCard, OgEmptyState, OgInput, OgKbd, OgSegmented, OgSelect, OgSkeleton, OgSurface } from "@og-ui/react";
import { ExternalLink, Plus, RefreshCw, Search, Zap } from "lucide-react";
import { ContainerChip, DatabaseChip, ServerChip, StatusDot } from "@/components/EntityChips";
import { FilterSummary } from "@/components/FilterSummary";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { BrandIcon } from "@/components/TechIcon";
import { can, isAdmin } from "@/lib/access";
import { api, fetchServerContainers, loadTopology } from "@/lib/api";
import { normServer, projectContainers, projectDatabases } from "@/lib/graph";
import { useStreamer } from "@/lib/streamer";
import { ago, balancedCardSpan, balancedGridClass, cn } from "@/lib/utils";
import type { Container, Deployment, Project, TopologyGraph } from "@/types";

export function ProjectsPage({
  refreshKey,
  onNewProject,
  onBuildProject,
  onBuildOptions,
}: {
  refreshKey: number;
  onNewProject: () => void;
  onBuildProject: (p: Project) => void;
  onBuildOptions: (p: Project) => void;
}) {
  const st = useStreamer();
  const [graph, setGraph] = useState<TopologyGraph>({ servers: [], projects: [], services: [], databases: [] });
  const [deps, setDeps] = useState<Deployment[]>([]);
  const [ctrMap, setCtrMap] = useState<Map<string, Container[] | null> | null>(null);
  const [ctrEpoch, setCtrEpoch] = useState(0);
  const [loading, setLoading] = useState(true);

  const [q, setQ] = useState("");
  const [srvFilter, setSrvFilter] = useState("all");
  const [modeFilter, setModeFilter] = useState<"all" | "image" | "compose">("all");
  const [buildFilter, setBuildFilter] = useState<"all" | "success" | "failed" | "never">("all");
  const [autoFilter, setAutoFilter] = useState<"all" | "auto" | "manual">("all");
  const [sortBy, setSortBy] = useState<"name" | "latest" | "builds">("name");

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    Promise.all([
      loadTopology(ctrl.signal),
      api<Deployment[]>("GET", "/api/deployments", undefined, ctrl.signal).catch(() => []),
    ])
      .then(([t, d]) => {
        if (ctrl.signal.aborted) return;
        setGraph(t.graph);
        const sorted = [...(d || [])].sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
        setDeps(sorted);
        setLoading(false);
        if (t.graph.servers.length) {
          fetchServerContainers(t.graph.servers, ctrl.signal).then((m) => {
            if (!ctrl.signal.aborted) setCtrMap(m);
          });
        } else {
          setCtrMap(new Map());
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [refreshKey, ctrEpoch]);

  const admin = isAdmin();
  const latestDep = new Map<string, Deployment>();
  for (const d of deps) if (!latestDep.has(d.projectId)) latestDep.set(d.projectId, d);

  const needle = q.trim().toLowerCase();
  const filtered = graph.projects
    .filter((p) => {
      if (srvFilter !== "all" && normServer(p.serverId) !== srvFilter) return false;
      if (modeFilter !== "all" && (p.mode || "image") !== modeFilter) return false;
      const ld = latestDep.get(p.id);
      if (buildFilter === "success" && ld?.status !== "success") return false;
      if (buildFilter === "failed" && ld?.status !== "failed") return false;
      if (buildFilter === "never" && !!ld) return false;
      if (autoFilter === "auto" && !p.autoDeploy) return false;
      if (autoFilter === "manual" && p.autoDeploy) return false;
      if (needle && !`${p.name} ${p.repoUrl} ${p.domain} ${p.remoteDir} ${p.branch}`.toLowerCase().includes(needle)) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (sortBy === "latest") {
        const ta = latestDep.get(a.id)?.createdAt ? new Date(latestDep.get(a.id)!.createdAt).getTime() : 0;
        const tb = latestDep.get(b.id)?.createdAt ? new Date(latestDep.get(b.id)!.createdAt).getTime() : 0;
        return tb - ta;
      }
      if (sortBy === "builds") return (b.builds || 0) - (a.builds || 0);
      return a.name.localeCompare(b.name);
    });

  const hasActiveFilters =
    q !== "" || srvFilter !== "all" || modeFilter !== "all" || buildFilter !== "all" || autoFilter !== "all";

  const resetFilters = () => {
    setQ("");
    setSrvFilter("all");
    setModeFilter("all");
    setBuildFilter("all");
    setAutoFilter("all");
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Projects"
        micro="CI/CD FLEET"
        sub={admin ? "Git repositories built, tested, and linked directly to server containers and databases." : "The projects you have access to."}
        actions={admin && (
          <OgButton variant="primary" shine onClick={onNewProject}>
            <Plus className="w-4 h-4" aria-hidden="true" />
            New project
            <OgKbd>N</OgKbd>
          </OgButton>
        )}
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
                placeholder="Filter name, repo, branch, domain, or path… (Press F)"
                aria-label="Filter projects"
                className="vero-input-icon"
              />
            </div>
            <OgSelect
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as "name" | "latest" | "builds")}
              className="w-auto text-xs"
              aria-label="Sort projects"
            >
              <option value="name">Sort: Name A–Z</option>
              <option value="latest">Sort: Latest build</option>
              <option value="builds">Sort: Most builds</option>
            </OgSelect>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {admin && <OgSegmented
              label="Filter by server"
              size="sm"
              value={srvFilter}
              onValueChange={setSrvFilter}
              options={[
                { value: "all", label: "All servers", count: graph.projects.length },
                ...graph.servers.map((sv) => {
                  const sid = normServer(sv.id);
                  return {
                    value: sid,
                    label: sv.local ? "local" : sv.name,
                    count: graph.projects.filter((p) => normServer(p.serverId) === sid).length,
                  };
                }),
              ]}
            />}
            <OgSegmented
              label="Filter by mode"
              size="sm"
              value={modeFilter}
              onValueChange={setModeFilter}
              options={[
                { value: "all", label: "All modes" },
                { value: "image", label: "Dockerfile" },
                { value: "compose", label: "Compose" },
              ]}
            />
            <OgSegmented
              label="Filter by build status"
              size="sm"
              value={buildFilter}
              onValueChange={setBuildFilter}
              options={[
                { value: "all", label: "Any build" },
                { value: "success", label: "Healthy" },
                { value: "failed", label: "Failed" },
                { value: "never", label: "Not built" },
              ]}
            />
            <OgSegmented
              label="Filter by trigger"
              size="sm"
              value={autoFilter}
              onValueChange={setAutoFilter}
              options={[
                { value: "all", label: "Any trigger" },
                { value: "auto", label: "Auto-deploy" },
                { value: "manual", label: "Manual" },
              ]}
            />
          </div>
        </div>

        <FilterSummary
          shown={filtered.length}
          total={graph.projects.length}
          label="projects"
          hasActiveFilters={hasActiveFilters}
          onReset={resetFilters}
        />

        {loading ? (
          <PageSkeleton cards={4} />
        ) : filtered.length === 0 ? (
          <OgEmptyState
            title={graph.projects.length ? "No matching projects" : "No projects yet"}
            description={admin ? "Create a project or clear your active filters." : hasActiveFilters ? "Clear your active filters." : "Ask an admin to give you access to one."}
            actions={
              hasActiveFilters ? (
                <OgButton size="sm" onClick={resetFilters}>Clear filters</OgButton>
              ) : admin && (
                <OgButton size="sm" variant="primary" onClick={onNewProject}>New project</OgButton>
              )
            }
          />
        ) : (
          <div className={balancedGridClass(filtered.length)}>
            {filtered.map((p, idx) => {
              const sid = normServer(p.serverId);
              const compose = p.mode === "compose";
              const ld = latestDep.get(p.id);
              const serverCtrs = ctrMap ? ctrMap.get(sid) : undefined;
              const matchedCtrs = Array.isArray(serverCtrs) ? projectContainers(p, serverCtrs) : null;
              const linkedDbs = projectDatabases(p, graph.databases, matchedCtrs || []);
              const shownDomain = st.domain(p.domain);

              return (
                <OgCard
                  key={p.id}
                  className={balancedCardSpan(idx, filtered.length)}
                  footer={
                    <div className="og-card__footer--divided flex items-center gap-2 flex-wrap">
                      <span className="text-xs text-muted">
                        {ld ? `Build #${ld.number} · ${ago(ld.createdAt)}` : "Never deployed"}
                      </span>
                      <div className="flex items-center gap-2">
                        <a href={`#/projects/${p.id}`} className="og-button og-button--sm">
                          Open
                        </a>
                        {can("project.deploy", p.id) && (<>
                        <OgButton size="sm" onClick={() => onBuildOptions(p)} title="Build a specific branch or commit">
                          Options
                        </OgButton>
                        <OgButton size="sm" variant="primary" onClick={() => onBuildProject(p)}>
                          <Zap className="w-3 h-3" aria-hidden="true" />
                          Build
                        </OgButton>
                        </>)}
                      </div>
                    </div>
                  }
                >
                  <div className="flex flex-col gap-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={cn(
                            "w-9 h-9 rounded-xl border flex items-center justify-center shrink-0",
                            ld?.status === "failed"
                              ? "border-[color-mix(in_oklab,var(--og-color-danger)_40%,transparent)] bg-[color-mix(in_oklab,var(--og-color-danger)_12%,transparent)] text-bad"
                              : "border-[var(--og-surface-inset-border)] bg-[var(--og-surface-inset-fill)] text-arc"
                          )}
                        >
                          <BrandIcon name={compose ? "compose" : "projects"} className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <a href={`#/projects/${p.id}`} className="font-bold text-[15.5px] text-foreground hover:text-primary min-w-0 break-words">
                              {p.name}
                            </a>
                            {ld && <StatusDot state={ld.status} pulse />}
                          </div>
                          <div className="font-mono text-xs text-muted break-all">
                            {compose ? st.path(p.remoteDir) : st.repo(p.repoUrl)}
                          </div>
                        </div>
                      </div>
                      <ServerChip serverId={p.serverId} servers={graph.servers} />
                    </div>

                    <OgSurface variant="inset" className="grid grid-cols-2 gap-3 !rounded-[var(--og-radius-md)] px-3 py-3 text-xs">
                      <div className="min-w-0">
                        <span className="text-xs text-muted block">Mode &amp; Branch</span>
                        <span className="font-medium text-muted-fg truncate block">
                          {compose ? "Compose" : "Image"} · {p.branch || "main"}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <span className="text-xs text-muted block">Domain / Auto</span>
                        <span className="font-medium text-muted-fg truncate block">
                          {p.domain ? (
                            <a href={`https://${p.domain}`} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-arc hover:underline">
                              {shownDomain}
                              <ExternalLink className="w-3 h-3" aria-hidden="true" />
                            </a>
                          ) : p.autoDeploy ? (
                            "Auto-deploy on"
                          ) : (
                            "Manual deploy"
                          )}
                        </span>
                      </div>
                    </OgSurface>

                    {admin && <div className="space-y-2">
                      <span className="text-xs uppercase tracking-wider text-muted block">
                        Connected Containers &amp; Data
                      </span>
                      <div className="flex flex-wrap gap-2 items-center">
                        {ctrMap === null ? (
                          p.current ? (
                            <ContainerChip name={p.current} serverId={sid} />
                          ) : (
                            <OgSkeleton className="w-28 h-6 rounded-full" />
                          )
                        ) : serverCtrs === null ? (
                          <button
                            type="button"
                            onClick={() => {
                              setCtrMap(null);
                              setCtrEpoch((e) => e + 1);
                            }}
                            className="inline-flex items-center gap-1 text-xs text-gold hover:underline cursor-pointer"
                            title="Remote container poll timed out or failed; click to retry"
                          >
                            <RefreshCw className="w-3 h-3" aria-hidden="true" />
                            <span>Remote poll failed · Retry</span>
                          </button>
                        ) : matchedCtrs && matchedCtrs.length ? (
                          matchedCtrs.map(({ container: c, link }) => {
                            const cname = c.name || c.id?.slice(0, 12) || "unnamed";
                            return (
                              <ContainerChip
                                key={c.id || cname}
                                name={cname}
                                serverId={sid}
                                state={c.state}
                                label={link.composeService ? `${link.composeService} (${cname})` : cname}
                              />
                            );
                          })
                        ) : (
                          <span className="text-xs text-muted">No containers matched</span>
                        )}
                        {linkedDbs.map((d) => <DatabaseChip key={d.id} db={d} />)}
                      </div>
                    </div>}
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
