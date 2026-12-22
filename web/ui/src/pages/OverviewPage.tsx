import { useEffect, useState } from "react";
import { OgAlert, OgBadge, OgButton, OgCard, OgEmptyState, OgKbd, OgSegmented, OgStat, OgStatus, OgSurface, OgTable, OgTicker } from "@og-ui/react";
import { Activity, Database, Layers, LayoutGrid, Network, Plus, RefreshCw, Server, Shield, Zap } from "lucide-react";
import { BuildFlowChart } from "@/components/charts/BuildFlowChart";
import { FleetTopology } from "@/components/charts/FleetTopology";
import { OutputMatrix } from "@/components/charts/OutputMatrix";
import { ReactorCore } from "@/components/charts/ReactorCore";
import { ProjectChip, ServerChip, StatusDot } from "@/components/EntityChips";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { BrandIcon } from "@/components/TechIcon";
import { isAdmin } from "@/lib/access";
import { api, fetchServerContainers, loadTopology, serverNameOf } from "@/lib/api";
import { ago, cn, duration, shortHash } from "@/lib/utils";
import type { Container, Deployment, MeInfo, OverviewResp, TopologyGraph } from "@/types";

export function OverviewPage({
  me,
  refreshKey,
  onNewProject,
}: {
  me: MeInfo;
  refreshKey: number;
  onNewProject: () => void;
}) {
  const [ov, setOv] = useState<OverviewResp | null>(null);
  const [deps, setDeps] = useState<Deployment[]>([]);
  const [graph, setGraph] = useState<TopologyGraph>({ servers: [], projects: [], services: [], databases: [] });
  const [ctrMap, setCtrMap] = useState<Map<string, Container[] | null>>(new Map());
  const [ctrEpoch, setCtrEpoch] = useState(0);
  const [depStatus, setDepStatus] = useState<"all" | "success" | "failed" | "running">("all");
  const [depTrigger, setDepTrigger] = useState<"all" | "manual" | "mcp" | "webhook">("all");
  const [err, setErr] = useState("");

  useEffect(() => {
    const ctrl = new AbortController();
    setErr("");
    Promise.all([
      api<OverviewResp>("GET", "/api/overview", undefined, ctrl.signal),
      api<Deployment[]>("GET", "/api/deployments", undefined, ctrl.signal).catch(() => []),
      loadTopology(ctrl.signal),
    ])
      .then(([o, d, t]) => {
        if (ctrl.signal.aborted) return;
        setOv(o);
        const rawDeps = d && d.length ? d : o.deployments || [];
        const sorted = [...rawDeps].sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
        setDeps(sorted);
        setGraph(t.graph);
        if (t.graph.servers.length) {
          fetchServerContainers(t.graph.servers, ctrl.signal).then((m) => {
            if (!ctrl.signal.aborted) setCtrMap(m);
          });
        }
      })
      .catch((ex) => {
        if (!ctrl.signal.aborted) setErr(ex instanceof Error ? ex.message : String(ex));
      });
    return () => ctrl.abort();
  }, [refreshKey, ctrEpoch]);

  if (err) {
    return (
      <OgAlert variant="danger" role="alert" title="Failed to load mission control">
        {err}
      </OgAlert>
    );
  }
  if (!ov) {
    return <PageSkeleton cards={4} />;
  }

  const admin = isAdmin();
  const projectMap = Object.fromEntries(graph.projects.map((p) => [p.id, p]));
  const latestByProj = new Map<string, Deployment>();
  for (const d of deps) {
    if (!latestByProj.has(d.projectId)) latestByProj.set(d.projectId, d);
  }

  let totalAll = 0;
  let runningAll = 0;
  let unreachableCount = 0;
  for (const list of ctrMap.values()) {
    if (Array.isArray(list)) {
      totalAll += list.length;
      runningAll += list.filter((c) => c.state === "running").length;
    } else if (list === null) {
      unreachableCount += 1;
    }
  }
  const hasFleetTotals = totalAll > 0 && unreachableCount === 0;
  const heroRunning = totalAll > 0 ? runningAll : ov.running ?? 0;
  const heroTotal = totalAll > 0 ? totalAll : ov.containers ?? 0;
  const fleetLabel = hasFleetTotals
    ? "Total Fleet Containers Online"
    : totalAll > 0 && unreachableCount > 0
    ? "Partial Fleet Containers Online"
    : "Local Containers Online";

  const recentBase = deps.slice(0, 12);
  const filteredRecent = recentBase.filter((d) => {
    if (depStatus !== "all") {
      if (depStatus === "running" && d.status !== "running" && d.status !== "queued") return false;
      if (depStatus !== "running" && d.status !== depStatus) return false;
    }
    if (depTrigger !== "all" && d.trigger !== depTrigger) return false;
    return true;
  });

  const projectUnitsGrid =
    graph.projects.length <= 2
      ? "grid-cols-1 sm:grid-cols-2"
      : graph.projects.length <= 4
      ? "grid-cols-1 sm:grid-cols-2"
      : "grid-cols-2 sm:grid-cols-3";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Mission Control"
        micro="FLEET TELEMETRY"
        sub={admin ? "Real-time deployments, server topology, and container health across your infrastructure." : "The latest builds of your projects."}
        actions={admin && (
          <>
            <OgButton variant="primary" shine onClick={onNewProject}>
              <Plus className="w-4 h-4" aria-hidden="true" />
              New project
              <OgKbd>N</OgKbd>
            </OgButton>
            <a href="#/services" className="og-button">
              <LayoutGrid className="w-3.5 h-3.5" />
              One-click services
            </a>
          </>
        )}
      />

      {admin && !ov.dockerOk && (
        <OgAlert variant="warning" title="Docker is not reachable on local host">
          {ov.dockerError}
        </OgAlert>
      )}

      <div className={cn("grid grid-cols-1 gap-4 items-stretch", admin && "xl:grid-cols-[minmax(0,1fr)_340px]")}>
        <div className="flex flex-col gap-4 min-w-0">
          <div className="grid grid-cols-1 lg:grid-cols-[1.35fr_1fr] gap-4">
            <OgCard>
              <div className="og-card__head-row">
                <h3 className="og-card__title flex items-center gap-2">
                  <Activity className="w-4 h-4 text-primary" aria-hidden="true" />
                  Deployment Velocity
                </h3>
                <div className="flex items-center gap-3 text-xs text-muted">
                  <span className="inline-flex items-center gap-2">
                    <span className="w-2 h-2 rounded-xs bg-arc inline-block" />
                    Total
                  </span>
                  <span className="inline-flex items-center gap-2">
                    <span className="w-2 h-2 rounded-xs bg-primary inline-block" />
                    Succeeded
                  </span>
                </div>
              </div>
              <BuildFlowChart deployments={deps} />
            </OgCard>

            <OgCard>
              <div className="og-card__head-row">
                <h3 className="og-card__title flex items-center gap-2">
                  <LayoutGrid className="w-4 h-4 text-arc" aria-hidden="true" />
                  Build Matrix
                </h3>
                <div className="flex items-center gap-2 text-xs text-muted">
                  <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-ok" />OK</span>
                  <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-bad" />Fail</span>
                  <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-arc" />Run</span>
                </div>
              </div>
              <OutputMatrix projects={graph.projects} deployments={deps} />
            </OgCard>
          </div>

          <div className={cn("grid grid-cols-1 gap-4", admin && "lg:grid-cols-[1fr_1.25fr]")}>
            {admin && <OgCard>
              <div className="og-card__head-row">
                <h3 className="og-card__title flex items-center gap-2">
                  <Network className="w-4 h-4 text-arc" aria-hidden="true" />
                  Fleet Topology
                </h3>
                <a href="#/servers" className="font-mono text-xs uppercase tracking-wider text-muted hover:text-foreground">
                  Servers →
                </a>
              </div>
              <FleetTopology graph={graph} serverContainers={ctrMap} />
            </OgCard>}

            <OgCard>
              <div className="og-card__head-row">
                <h3 className="og-card__title flex items-center gap-2">
                  <Layers className="w-4 h-4 text-gold" aria-hidden="true" />
                  Project Units
                </h3>
                <a href="#/projects" className="font-mono text-xs uppercase tracking-wider text-muted hover:text-foreground">
                  All {graph.projects.length} →
                </a>
              </div>
              {graph.projects.length ? (
                <div className={cn("grid gap-3", projectUnitsGrid)}>
                  {graph.projects.slice(0, 6).map((p) => {
                    const ld = latestByProj.get(p.id);
                    const st = ld?.status || "idle";
                    const isFail = st === "failed";
                    const isOk = st === "success";
                    const isRun = st === "running" || st === "queued";
                    return (
                      <a
                        key={p.id}
                        href={`#/projects/${p.id}`}
                        className={cn(
                          "og-surface flex flex-col justify-between gap-2 !rounded-[var(--og-radius-md)] p-3 transition-transform hover:-translate-y-0.5 min-w-0",
                          isFail && "!border-[color-mix(in_oklab,var(--og-color-danger)_55%,transparent)]"
                        )}
                      >
                        <div className="flex flex-col gap-1">
                          <div className="text-[13px] font-semibold text-foreground truncate" title={p.name}>
                            {p.name}
                          </div>
                          <div className="flex items-center gap-1 text-xs text-muted">
                            <BrandIcon name={p.mode === "compose" ? "compose" : "projects"} className="w-3 h-3" />
                            <span className="truncate">{admin ? serverNameOf(p.serverId, graph.servers) : p.branch}</span>
                          </div>
                        </div>
                        <OgSurface variant="inset" className="!rounded-[var(--og-radius-sm)] py-2 px-2 text-center font-mono text-[13px] font-bold">
                          <span
                            className={cn(
                              isFail
                                ? "text-bad"
                                : isOk
                                ? "text-ok"
                                : isRun
                                ? "text-arc"
                                : "text-foreground"
                            )}
                          >
                            {ld ? `#${ld.number} ${isFail ? "FAIL" : isOk ? "OK" : st.toUpperCase()}` : "READY"}
                          </span>
                        </OgSurface>
                      </a>
                    );
                  })}
                </div>
              ) : (
                <OgEmptyState compact title="No projects yet" description={admin ? "Create a project to populate your fleet." : "Ask an admin to give you access to one."} />
              )}
            </OgCard>
          </div>
        </div>

        {admin && <aside className="og-card og-beam flex flex-col justify-between gap-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <OgStatus variant={ov.dockerOk ? "success" : "danger"} pulse={ov.dockerOk} pill>
              {ov.dockerOk ? "LIVE FLEET" : "OFFLINE"}
            </OgStatus>
            <OgBadge variant={me.routing ? 6 : undefined}>
              <Shield className="w-3 h-3" aria-hidden="true" />
              <span>{me.routing ? "Caddy Active" : "Routing Off"}</span>
            </OgBadge>
          </div>

          <div className="py-1">
            <ReactorCore running={heroRunning} total={heroTotal} dockerOk={ov.dockerOk} />
          </div>

          <div className="flex flex-col gap-1">
            <div className="font-mono text-xs uppercase tracking-[0.12em] text-muted">
              {fleetLabel}
            </div>
            <div className="text-[40px] font-extrabold leading-[1.05] tracking-tight tabular-nums">
              <OgTicker>{String(heroRunning)}</OgTicker>{" "}
              <span className="text-xl font-medium text-muted">/ {heroTotal}</span>
            </div>
            <div className="text-xs text-muted flex items-center justify-between gap-2 flex-wrap">
              <span>
                Across {graph.servers.length} connected server{graph.servers.length === 1 ? "" : "s"}
              </span>
              {unreachableCount > 0 && (
                <button
                  type="button"
                  onClick={() => setCtrEpoch((e) => e + 1)}
                  className="inline-flex items-center gap-1 text-xs text-gold hover:underline cursor-pointer"
                  title="Remote server container poll timed out or aborted; click to retry"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>{unreachableCount} remote unreachable</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <OgStat
              label="Projects"
              value={ov.projects ?? graph.projects.length}
              tint={2}
              spotlight
              href="#/projects"
              icon={<Layers className="w-3.5 h-3.5" />}
            />
            <OgStat
              label="Services"
              value={ov.services ?? graph.services.length}
              tint={4}
              spotlight
              href="#/services"
              icon={<LayoutGrid className="w-3.5 h-3.5" />}
            />
            <OgStat
              label="Databases"
              value={graph.databases.length}
              tint={3}
              spotlight
              href="#/databases"
              icon={<Database className="w-3.5 h-3.5" />}
            />
            <OgStat
              label="Servers"
              value={graph.servers.length}
              tint={6}
              spotlight
              href="#/servers"
              icon={<Server className="w-3.5 h-3.5" />}
            />
          </div>
        </aside>}
      </div>

      <section className="flex flex-col gap-3">
        <SectionTitle icon={<Zap className="w-3.5 h-3.5 text-primary" />}>Recent deployments</SectionTitle>
        {recentBase.length > 0 && (
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <OgSegmented
              label="Filter deployment status"
              size="sm"
              value={depStatus}
              onValueChange={setDepStatus}
              options={[
                { value: "all", label: "All", count: recentBase.length },
                { value: "success", label: "Success", count: recentBase.filter((d) => d.status === "success").length },
                { value: "failed", label: "Failed", count: recentBase.filter((d) => d.status === "failed").length },
                { value: "running", label: "Running" },
              ]}
            />
            <OgSegmented
              label="Filter deployment trigger"
              size="sm"
              value={depTrigger}
              onValueChange={setDepTrigger}
              options={[
                { value: "all", label: "All triggers" },
                { value: "manual", label: "manual" },
                { value: "mcp", label: "mcp" },
                { value: "webhook", label: "webhook" },
              ]}
            />
          </div>
        )}

        {filteredRecent.length ? (
          <OgTable>
            <thead>
              <tr>
                <th>Build</th>
                <th>Project</th>
                {admin && <th>Server</th>}
                <th>Commit</th>
                <th>Trigger</th>
                <th>When</th>
                <th className="og-table__num">Duration</th>
              </tr>
            </thead>
            <tbody>
              {filteredRecent.map((d) => {
                const p = projectMap[d.projectId];
                return (
                  <tr
                    key={d.id}
                    onClick={(e) => {
                      if (!(e.target as HTMLElement).closest("a")) location.hash = `#/deployments/${d.id}`;
                    }}
                    className="cursor-pointer transition-colors"
                  >
                    <td className="whitespace-nowrap align-middle">
                      <div className="flex items-center gap-2">
                        {d.number ? <b className="font-mono">#{d.number}</b> : null}
                        <StatusDot state={d.status} pulse />
                      </div>
                    </td>
                    <td className="align-middle">{p ? <ProjectChip project={p} /> : d.projectId}</td>
                    {admin && <td className="align-middle"><ServerChip serverId={d.serverId || p?.serverId} servers={graph.servers} /></td>}
                    <td className="align-middle">
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono text-xs">{shortHash(d.commit)}</span>
                        <span className="text-muted">{d.message}</span>
                      </div>
                    </td>
                    <td className="align-middle"><OgBadge>{d.trigger}</OgBadge></td>
                    <td className="whitespace-nowrap align-middle">{ago(d.createdAt)}</td>
                    <td className="og-table__num font-mono text-xs whitespace-nowrap align-middle">{duration(d) || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </OgTable>
        ) : (
          <OgEmptyState
            title={recentBase.length ? "No matching deployments" : "No deployments yet"}
            description={recentBase.length ? "Adjust the status or trigger filter above." : admin ? "Create a project and hit Deploy." : "Builds of your projects show up here."}
          />
        )}
      </section>
    </div>
  );
}
