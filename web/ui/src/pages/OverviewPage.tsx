import { useEffect, useState } from "react";
import { OgAlert, OgEmptyState, OgStat, OgStatus, OgTicker } from "@og-ui/react";
import { Activity, Database, Layers, LayoutGrid, Network, Plus, RefreshCw, Server, Shield, Zap } from "lucide-react";
import { BuildFlowChart } from "@/components/charts/BuildFlowChart";
import { FleetTopology } from "@/components/charts/FleetTopology";
import { OutputMatrix } from "@/components/charts/OutputMatrix";
import { ReactorCore } from "@/components/charts/ReactorCore";
import { ProjectChip, ServerChip, StatusDot } from "@/components/EntityChips";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { BrandIcon, SegmentedPills } from "@/components/TechIcon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Kbd } from "@/components/ui/kbd";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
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
    <div>
      <PageHeader
        title="Mission Control"
        micro="FLEET TELEMETRY"
        sub="Real-time deployments, server topology, and container health across your infrastructure."
        actions={
          <>
            <Button variant="primary" shine onClick={onNewProject}>
              <Plus className="w-4 h-4" />
              New project
              <Kbd>N</Kbd>
            </Button>
            <a href="#/services" className="og-button">
              <LayoutGrid className="w-3.5 h-3.5" />
              One-click services
            </a>
          </>
        }
      />

      {!ov.dockerOk && (
        <OgAlert variant="warning" title="Docker is not reachable on local host" className="mb-4">
          {ov.dockerError}
        </OgAlert>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_340px] gap-4 items-stretch">
        <div className="flex flex-col gap-4 min-w-0">
          <div className="grid grid-cols-1 lg:grid-cols-[1.35fr_1fr] gap-4">
            <Card>
              <CardHeader>
                <CardTitle>
                  <Activity className="w-4 h-4 text-primary" />
                  Deployment Velocity
                </CardTitle>
                <div className="flex items-center gap-3 text-[11.5px] text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-arc inline-block" />
                    Total
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-primary inline-block" />
                    Succeeded
                  </span>
                </div>
              </CardHeader>
              <BuildFlowChart deployments={deps} />
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>
                  <LayoutGrid className="w-4 h-4 text-arc" />
                  Build Matrix
                </CardTitle>
                <div className="flex items-center gap-2 text-[11px] text-muted">
                  <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-ok" />OK</span>
                  <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-bad" />Fail</span>
                  <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-arc" />Run</span>
                </div>
              </CardHeader>
              <OutputMatrix projects={graph.projects} deployments={deps} />
            </Card>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-[1fr_1.25fr] gap-4">
            <Card>
              <CardHeader>
                <CardTitle>
                  <Network className="w-4 h-4 text-arc" />
                  Fleet Topology
                </CardTitle>
                <a href="#/servers" className="font-mono text-[11px] uppercase tracking-wider text-muted hover:text-foreground">
                  Servers →
                </a>
              </CardHeader>
              <FleetTopology graph={graph} serverContainers={ctrMap} />
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>
                  <Layers className="w-4 h-4 text-gold" />
                  Project Units
                </CardTitle>
                <a href="#/projects" className="font-mono text-[11px] uppercase tracking-wider text-muted hover:text-foreground">
                  All {graph.projects.length} →
                </a>
              </CardHeader>
              {graph.projects.length ? (
                <div className={cn("grid gap-2.5", projectUnitsGrid)}>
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
                        <div>
                          <div className="text-[13px] font-semibold text-foreground truncate" title={p.name}>
                            {p.name}
                          </div>
                          <div className="flex items-center gap-1 text-[11px] text-muted mt-0.5">
                            <BrandIcon name={p.mode === "compose" ? "compose" : "projects"} className="w-3 h-3" />
                            <span className="truncate">{serverNameOf(p.serverId, graph.servers)}</span>
                          </div>
                        </div>
                        <div className="og-surface og-surface--inset !rounded-[var(--og-radius-sm)] py-1.5 px-2 text-center font-mono text-[13px] font-bold">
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
                        </div>
                      </a>
                    );
                  })}
                </div>
              ) : (
                <OgEmptyState compact title="No projects yet" description="Create a project to populate your fleet." />
              )}
            </Card>
          </div>
        </div>

        <aside className="og-card og-beam flex flex-col justify-between gap-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <OgStatus variant={ov.dockerOk ? "success" : "danger"} pulse={ov.dockerOk} pill>
              {ov.dockerOk ? "LIVE FLEET" : "OFFLINE"}
            </OgStatus>
            <Badge variant={me.routing ? "arc" : "default"}>
              <Shield className="w-3 h-3" />
              <span>{me.routing ? "Caddy Active" : "Routing Off"}</span>
            </Badge>
          </div>

          <div className="py-1">
            <ReactorCore running={heroRunning} total={heroTotal} dockerOk={ov.dockerOk} />
          </div>

          <div>
            <div className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
              {fleetLabel}
            </div>
            <div className="text-[40px] font-extrabold leading-[1.05] tracking-tight tabular-nums mt-1">
              <OgTicker>{String(heroRunning)}</OgTicker>{" "}
              <span className="text-xl font-medium text-muted">/ {heroTotal}</span>
            </div>
            <div className="text-xs text-muted mt-1 flex items-center justify-between gap-2 flex-wrap">
              <span>
                Across {graph.servers.length} connected server{graph.servers.length === 1 ? "" : "s"}
              </span>
              {unreachableCount > 0 && (
                <button
                  type="button"
                  onClick={() => setCtrEpoch((e) => e + 1)}
                  className="inline-flex items-center gap-1 text-[11px] text-gold hover:underline cursor-pointer"
                  title="Remote server container poll timed out or aborted; click to retry"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>{unreachableCount} remote unreachable</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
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
        </aside>
      </div>

      <SectionTitle icon={<Zap className="w-3.5 h-3.5 text-primary" />}>Recent deployments</SectionTitle>
      {recentBase.length > 0 && (
        <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
          <SegmentedPills
            label="Filter deployment status"
            value={depStatus}
            onChange={setDepStatus}
            options={[
              { value: "all", label: "All", count: recentBase.length },
              { value: "success", label: "Success", count: recentBase.filter((d) => d.status === "success").length },
              { value: "failed", label: "Failed", count: recentBase.filter((d) => d.status === "failed").length },
              { value: "running", label: "Running" },
            ]}
          />
          <SegmentedPills
            label="Filter deployment trigger"
            value={depTrigger}
            onChange={setDepTrigger}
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
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Build</TableHead>
              <TableHead>Project</TableHead>
              <TableHead>Server</TableHead>
              <TableHead>Commit</TableHead>
              <TableHead>Trigger</TableHead>
              <TableHead>When</TableHead>
              <TableHead className="og-table__num">Duration</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredRecent.map((d) => {
              const p = projectMap[d.projectId];
              return (
                <TableRow
                  key={d.id}
                  onClick={(e) => {
                    if (!(e.target as HTMLElement).closest("a")) location.hash = `#/deployments/${d.id}`;
                  }}
                  className="cursor-pointer"
                >
                  <TableCell className="whitespace-nowrap">
                    {d.number ? <b className="font-mono mr-1.5">#{d.number}</b> : null}
                    <StatusDot state={d.status} pulse />
                  </TableCell>
                  <TableCell>{p ? <ProjectChip project={p} /> : d.projectId}</TableCell>
                  <TableCell><ServerChip serverId={d.serverId || p?.serverId} servers={graph.servers} /></TableCell>
                  <TableCell>
                    <span className="font-mono text-xs mr-1.5">{shortHash(d.commit)}</span>
                    <span className="text-muted">{d.message}</span>
                  </TableCell>
                  <TableCell><Badge>{d.trigger}</Badge></TableCell>
                  <TableCell className="whitespace-nowrap">{ago(d.createdAt)}</TableCell>
                  <TableCell className="og-table__num font-mono text-xs whitespace-nowrap">{duration(d) || "—"}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : (
        <OgEmptyState
          title={recentBase.length ? "No matching deployments" : "No deployments yet"}
          description={recentBase.length ? "Adjust the status or trigger filter above." : "Create a project and hit Deploy."}
        />
      )}
    </div>
  );
}
