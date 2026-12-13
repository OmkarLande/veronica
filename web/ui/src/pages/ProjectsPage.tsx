import { useEffect, useState } from "react";
import { OgEmptyState, OgSkeleton } from "@og-ui/react";
import { ExternalLink, Plus, RefreshCw, Search, Zap } from "lucide-react";
import { ContainerChip, DatabaseChip, ServerChip, StatusDot } from "@/components/EntityChips";
import { FilterSummary } from "@/components/FilterSummary";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { BrandIcon, SegmentedPills } from "@/components/TechIcon";
import { Button } from "@/components/ui/button";
import { Card, CardFooter } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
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
    <div>
      <PageHeader
        title="Projects"
        micro="CI/CD FLEET"
        sub="Git repositories built, tested, and linked directly to server containers and databases."
        actions={
          <Button variant="primary" shine onClick={onNewProject}>
            <Plus className="w-4 h-4" />
            New project
            <Kbd className="ml-1">N</Kbd>
          </Button>
        }
      />

      <div className="space-y-2.5 mb-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="relative flex-1 min-w-[240px] max-w-[380px]">
            <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
            <Input
              data-page-search="true"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Filter name, repo, branch, domain, or path… (Press F)"
              className="!pl-10"
            />
          </div>
          <Select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as "name" | "latest" | "builds")}
            className="w-auto text-xs"
            aria-label="Sort projects"
          >
            <option value="name">Sort: Name A–Z</option>
            <option value="latest">Sort: Latest build</option>
            <option value="builds">Sort: Most builds</option>
          </Select>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <SegmentedPills
            label="Filter by server"
            value={srvFilter}
            onChange={setSrvFilter}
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
          />
          <SegmentedPills
            label="Filter by mode"
            value={modeFilter}
            onChange={setModeFilter}
            options={[
              { value: "all", label: "All modes" },
              { value: "image", label: "Dockerfile" },
              { value: "compose", label: "Compose" },
            ]}
          />
          <SegmentedPills
            label="Filter by build status"
            value={buildFilter}
            onChange={setBuildFilter}
            options={[
              { value: "all", label: "Any build" },
              { value: "success", label: "Healthy" },
              { value: "failed", label: "Failed" },
              { value: "never", label: "Not built" },
            ]}
          />
          <SegmentedPills
            label="Filter by trigger"
            value={autoFilter}
            onChange={setAutoFilter}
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
          title="No matching projects"
          description="Create a project or clear your active filters."
          actions={
            hasActiveFilters ? (
              <Button size="sm" onClick={resetFilters}>Clear filters</Button>
            ) : (
              <Button size="sm" variant="primary" onClick={onNewProject}>New project</Button>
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
              <Card key={p.id} className={cn("flex flex-col gap-3", balancedCardSpan(idx, filtered.length))}>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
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
                        <a href={`#/projects/${p.id}`} className="font-bold text-[15.5px] text-foreground hover:text-primary truncate">
                          {p.name}
                        </a>
                        {ld && <StatusDot state={ld.status} pulse />}
                      </div>
                      <div className="font-mono text-xs text-muted truncate">
                        {compose ? st.path(p.remoteDir) : st.repo(p.repoUrl)}
                      </div>
                    </div>
                  </div>
                  <ServerChip serverId={p.serverId} servers={graph.servers} />
                </div>

                <div className="og-surface og-surface--inset grid grid-cols-2 gap-2.5 !rounded-[var(--og-radius-md)] px-3 py-2.5 text-xs">
                  <div className="min-w-0">
                    <span className="text-[11px] text-muted block">Mode &amp; Branch</span>
                    <span className="font-medium text-muted-fg truncate block">
                      {compose ? "Compose" : "Image"} · {p.branch || "main"}
                    </span>
                  </div>
                  <div className="min-w-0">
                    <span className="text-[11px] text-muted block">Domain / Auto</span>
                    <span className="font-medium text-muted-fg truncate block">
                      {p.domain ? (
                        <a href={`https://${p.domain}`} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-arc hover:underline">
                          {shownDomain}
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      ) : p.autoDeploy ? (
                        "Auto-deploy on"
                      ) : (
                        "Manual deploy"
                      )}
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="text-[10.5px] uppercase tracking-wider text-muted block">
                    Connected Containers &amp; Data
                  </span>
                  <div className="flex flex-wrap gap-1.5 items-center">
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
                        <RefreshCw className="w-3 h-3" />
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
                </div>

                <CardFooter className="mt-auto">
                  <span className="text-xs text-muted">
                    {ld ? `Build #${ld.number} · ${ago(ld.createdAt)}` : "Never deployed"}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <a href={`#/projects/${p.id}`} className="og-button og-button--sm">
                      Open
                    </a>
                    <Button size="sm" onClick={() => onBuildOptions(p)} title="Build a specific branch or commit">
                      Options
                    </Button>
                    <Button size="sm" variant="primary" onClick={() => onBuildProject(p)}>
                      <Zap className="w-3 h-3" />
                      Build
                    </Button>
                  </div>
                </CardFooter>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
