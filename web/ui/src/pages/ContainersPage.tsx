import { useCallback, useEffect, useState } from "react";
import { OgAlert, OgBadge, OgButton, OgEmptyState, OgInput, OgSegmented, OgSelect, OgTable } from "@og-ui/react";
import { Layers, Play, RefreshCw, RotateCcw, Search, Square, Terminal } from "lucide-react";
import {
  ControlPlaneChip,
  DatabaseChip,
  ProjectChip,
  ServerChip,
  ServiceChip,
  StatusDot,
} from "@/components/EntityChips";
import { FilterSummary } from "@/components/FilterSummary";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { BrandIcon } from "@/components/TechIcon";
import { api, fetchServerContainers, loadTopology, serverNameOf } from "@/lib/api";
import { matchContainer, normServer } from "@/lib/graph";
import { storage } from "@/lib/utils";
import type { Container, ContainerLink, TopologyGraph } from "@/types";

interface CtrEntry {
  c: Container;
  sid: string;
  link: ContainerLink;
}

function parseCpu(s?: string): number {
  const n = parseFloat(String(s || "").replace("%", ""));
  return Number.isNaN(n) ? -1 : n;
}

function parseMemMiB(s?: string): number {
  const head = String(s || "").split("/")[0]?.trim() || "";
  const m = head.match(/^([\d.]+)\s*([KMGT]?i?B)/i);
  if (!m) return -1;
  const val = parseFloat(m[1]);
  const unit = m[2].toUpperCase();
  if (unit.startsWith("G")) return val * 1024;
  if (unit.startsWith("K")) return val / 1024;
  if (unit === "B") return val / (1024 * 1024);
  return val;
}

export function ContainersPage({
  routeServerId,
  refreshKey,
  onShowLogs,
  onConnectDbContainer,
  onRefresh,
  onToast,
}: {
  routeServerId?: string;
  refreshKey: number;
  onShowLogs: (title: string, text: string) => void;
  onConnectDbContainer: (target: { container: string; serverId: string; kind: "postgres" | "mysql" }) => void;
  onRefresh: () => void;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const [graph, setGraph] = useState<TopologyGraph>({ servers: [], projects: [], services: [], databases: [] });
  const [entries, setEntries] = useState<CtrEntry[]>([]);
  const [unreachableServers, setUnreachableServers] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  const [q, setQ] = useState("");
  const [stateFilter, setStateFilter] = useState<"all" | "running" | "stopped">("all");
  const [ownerFilter, setOwnerFilter] = useState<"all" | "project" | "service" | "database" | "control" | "unlinked">("all");
  const [sortBy, setSortBy] = useState<"name" | "state" | "cpu" | "mem">("name");
  const [groupByProject, setGroupByProject] = useState(false);

  const selectedServer = routeServerId || storage.get<string>("vero.ctrServer", "local");

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setErr("");
    setUnreachableServers([]);
    try {
      const t = await loadTopology(signal);
      if (signal?.aborted) return;
      setGraph(t.graph);

      let sid = selectedServer;
      if (sid !== "all" && !t.graph.servers.some((s) => normServer(s.id) === sid)) {
        sid = "local";
      }

      const list: CtrEntry[] = [];
      const failed: string[] = [];
      if (sid === "all") {
        const map = await fetchServerContainers(t.graph.servers, signal);
        if (signal?.aborted) return;
        for (const sv of t.graph.servers) {
          const id = normServer(sv.id);
          const rows = map.get(id);
          if (rows === null) {
            failed.push(sv.local ? "local" : sv.name);
            continue;
          }
          for (const c of rows || []) {
            list.push({ c, sid: id, link: matchContainer(c, id, t.graph) });
          }
        }
      } else {
        const cs = await api<Container[]>("GET", `/api/containers?server=${encodeURIComponent(sid)}`, undefined, signal);
        if (signal?.aborted) return;
        for (const c of cs || []) {
          list.push({ c, sid, link: matchContainer(c, sid, t.graph) });
        }
      }
      setEntries(list);
      setUnreachableServers(failed);
      setLoading(false);
    } catch (ex) {
      if (!signal?.aborted) {
        setErr(ex instanceof Error ? ex.message : String(ex));
        setLoading(false);
      }
    }
  }, [selectedServer]);

  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal);
    return () => ctrl.abort();
  }, [load, refreshKey]);

  const switchServer = (sid: string) => {
    storage.set("vero.ctrServer", sid);
    location.hash = sid === "all" || sid === "local" ? "#/containers" : `#/containers/${sid}`;
    if (!routeServerId && sid === "all") onRefresh();
  };

  const ctrLogs = async (cname: string, sid: string) => {
    try {
      const r = await api<{ logs: string }>("GET", `/api/containers/${encodeURIComponent(cname)}/logs?server=${encodeURIComponent(sid)}`);
      onShowLogs(`Logs · ${cname} (${serverNameOf(sid, graph.servers)})`, r.logs);
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    }
  };

  const ctrOp = async (cname: string, sid: string, op: "start" | "stop" | "restart") => {
    try {
      await api("POST", `/api/containers/${encodeURIComponent(cname)}/${op}?server=${encodeURIComponent(sid)}`);
      onToast(`${cname}: ${op} complete`);
      onRefresh();
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    }
  };

  const needle = q.trim().toLowerCase();
  const filtered = entries
    .filter(({ c, link }) => {
      if (stateFilter === "running" && c.state !== "running") return false;
      if (stateFilter === "stopped" && c.state === "running") return false;
      if (ownerFilter === "project" && !link.project) return false;
      if (ownerFilter === "service" && !link.service) return false;
      if (ownerFilter === "database" && link.databases.length === 0 && !link.dbCandidate) return false;
      if (ownerFilter === "control" && !link.isControlPlane) return false;
      if (ownerFilter === "unlinked" && (link.project || link.service || link.databases.length > 0 || link.isControlPlane)) {
        return false;
      }
      if (needle) {
        const hay = `${c.name} ${c.image} ${c.status} ${link.project?.name || ""} ${link.service?.name || ""} ${link.databases.map((d) => d.name).join(" ")} ${link.composeService}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (sortBy === "cpu") return parseCpu(b.c.cpu) - parseCpu(a.c.cpu);
      if (sortBy === "mem") return parseMemMiB(b.c.mem) - parseMemMiB(a.c.mem);
      if (sortBy === "state") return (a.c.state === "running" ? 0 : 1) - (b.c.state === "running" ? 0 : 1);
      return a.c.name.localeCompare(b.c.name);
    });

  const hasActiveFilters = q !== "" || stateFilter !== "all" || ownerFilter !== "all";

  const renderTable = (rows: CtrEntry[]) => (
    <OgTable>
      <thead>
        <tr>
          <th>Container</th>
          <th>Connected To</th>
          <th>Image</th>
          <th>State</th>
          <th className="og-table__num">CPU</th>
          <th className="og-table__num">Memory</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {rows.map(({ c, sid, link }) => {
          const cname = c.name || c.id?.slice(0, 12) || "unnamed";
          return (
          <tr key={`${sid}:${c.id}:${cname}`}>
            <td className="align-middle">
              <strong>{cname}</strong>
              <div className="text-xs text-muted">{c.status}</div>
            </td>
            <td className="align-middle">
              <div className="flex flex-wrap gap-2">
                {selectedServer === "all" && <ServerChip serverId={sid} servers={graph.servers} />}
                {link.project && (
                  <ProjectChip project={link.project} extra={link.composeService || undefined} />
                )}
                {link.service && <ServiceChip service={link.service} />}
                {link.databases.map((d) => <DatabaseChip key={d.id} db={d} />)}
                {link.isControlPlane && !link.project && !link.service && <ControlPlaneChip />}
                {selectedServer !== "all" &&
                  !link.project &&
                  !link.service &&
                  link.databases.length === 0 &&
                  !link.isControlPlane && <span className="text-xs text-muted">Unlinked</span>}
              </div>
            </td>
            <td className="font-mono text-xs align-middle">{c.image}</td>
            <td className="align-middle"><StatusDot state={c.state} /></td>
            <td className="og-table__num font-mono text-xs whitespace-nowrap align-middle">{c.cpu || "—"}</td>
            <td className="og-table__num font-mono text-xs whitespace-nowrap align-middle">{c.mem || "—"}</td>
            <td className="align-middle">
              <div className="flex items-center justify-end gap-2">
                {link.databases.length === 0 && link.dbCandidate && (
                  <OgButton
                    size="sm"
                    className="og-button--warning"
                    onClick={() => onConnectDbContainer({ container: cname, serverId: sid, kind: link.dbCandidate! })}
                  >
                    + Connect DB
                  </OgButton>
                )}
                <OgButton size="sm" onClick={() => ctrLogs(cname, sid)}>
                  <Terminal className="w-3 h-3" aria-hidden="true" />
                  Logs
                </OgButton>
                {c.state === "running" ? (
                  <>
                    <OgButton size="sm" icon onClick={() => ctrOp(cname, sid, "restart")} title="Restart" aria-label={`Restart ${cname}`}>
                      <RotateCcw className="w-3 h-3" aria-hidden="true" />
                    </OgButton>
                    <OgButton size="sm" icon variant="danger" onClick={() => ctrOp(cname, sid, "stop")} title="Stop" aria-label={`Stop ${cname}`}>
                      <Square className="w-3 h-3" aria-hidden="true" />
                    </OgButton>
                  </>
                ) : (
                  <OgButton size="sm" icon onClick={() => ctrOp(cname, sid, "start")} title="Start" aria-label={`Start ${cname}`}>
                    <Play className="w-3 h-3" aria-hidden="true" />
                  </OgButton>
                )}
              </div>
            </td>
          </tr>
          );
        })}
      </tbody>
    </OgTable>
  );

  const grouped = (() => {
    const map = new Map<string, { title: string; href?: string; icon: string; items: CtrEntry[] }>();
    for (const item of filtered) {
      const m = item.link;
      const key = m.project
        ? `proj:${m.project.id}`
        : m.service
        ? `svc:${m.service.id}`
        : m.databases.length
        ? `db:${m.databases[0].id}`
        : m.isControlPlane
        ? "ctrl"
        : "standalone";
      if (!map.has(key)) {
        map.set(key, {
          title: m.project
            ? m.project.name
            : m.service
            ? m.service.name
            : m.isControlPlane
            ? "Veronica Control Plane"
            : "Standalone Containers",
          href: m.project ? `#/projects/${m.project.id}` : m.service ? "#/services" : undefined,
          icon: m.project
            ? m.project.mode === "compose"
              ? "compose"
              : "projects"
            : m.service
            ? m.service.template
            : m.isControlPlane
            ? "shield"
            : "containers",
          items: [],
        });
      }
      map.get(key)!.items.push(item);
    }
    return Array.from(map.values());
  })();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Containers"
        micro="DOCKER FLEET"
        sub="Every container across your servers, automatically linked to its Project, Service, or Databases."
        actions={
          <OgButton onClick={onRefresh}>
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh
          </OgButton>
        }
      />

      <section className="flex flex-col gap-3">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <OgSegmented
              label="Filter by server"
              size="sm"
              value={selectedServer}
              onValueChange={switchServer}
              options={[
                { value: "all", label: "All servers" },
                ...graph.servers.map((sv) => ({
                  value: normServer(sv.id),
                  label: sv.local ? "local" : sv.name,
                })),
              ]}
            />

            <div className="flex items-center gap-2 flex-wrap">
              <OgSelect
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as "name" | "state" | "cpu" | "mem")}
                className="w-auto text-xs"
                aria-label="Sort containers"
              >
                <option value="name">Sort: Name A–Z</option>
                <option value="state">Sort: Running first</option>
                <option value="cpu">Sort: CPU ↓</option>
                <option value="mem">Sort: Memory ↓</option>
              </OgSelect>

              <OgButton
                size="sm"
                variant={groupByProject ? "primary" : undefined}
                onClick={() => setGroupByProject((v) => !v)}
              >
                <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                Group by project
              </OgButton>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="relative flex-1 min-w-[240px] max-w-[380px]">
              <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" aria-hidden="true" />
              <OgInput
                data-page-search="true"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Filter container, image, project, or DB… (Press F)"
                aria-label="Filter containers"
                className="vero-input-icon"
              />
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <OgSegmented
                label="Filter by state"
                size="sm"
                value={stateFilter}
                onValueChange={setStateFilter}
                options={[
                  { value: "all", label: "All", count: entries.length },
                  { value: "running", label: "Running", count: entries.filter((e) => e.c.state === "running").length },
                  { value: "stopped", label: "Stopped", count: entries.filter((e) => e.c.state !== "running").length },
                ]}
              />
              <OgSegmented
                label="Filter by owner"
                size="sm"
                value={ownerFilter}
                onValueChange={setOwnerFilter}
                options={[
                  { value: "all", label: "All owners" },
                  { value: "project", label: "Projects" },
                  { value: "service", label: "Services" },
                  { value: "database", label: "Databases" },
                  { value: "control", label: "Control" },
                  { value: "unlinked", label: "Unlinked" },
                ]}
              />
            </div>
          </div>
        </div>

        {unreachableServers.length > 0 && (
          <OgAlert variant="warning" title="Some remote nodes did not respond">
            Could not fetch containers from: {unreachableServers.join(", ")}.
          </OgAlert>
        )}

        {!loading && !err && (
          <FilterSummary
            shown={filtered.length}
            total={entries.length}
            label="containers"
            hasActiveFilters={hasActiveFilters}
            onReset={() => {
              setQ("");
              setStateFilter("all");
              setOwnerFilter("all");
            }}
          />
        )}

        {err ? (
          <OgAlert variant="danger" role="alert" title="Could not fetch containers">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="min-w-0 break-words">{err}</span>
              <OgButton size="sm" onClick={onRefresh}>Retry</OgButton>
            </div>
          </OgAlert>
        ) : loading ? (
          <PageSkeleton cards={3} />
        ) : filtered.length === 0 ? (
          <OgEmptyState
            title="No containers match"
            description="Try switching server or clearing your active filters."
            actions={
              hasActiveFilters ? (
                <OgButton
                  size="sm"
                  onClick={() => {
                    setQ("");
                    setStateFilter("all");
                    setOwnerFilter("all");
                  }}
                >
                  Clear filters
                </OgButton>
              ) : undefined
            }
          />
        ) : !groupByProject ? (
          renderTable(filtered)
        ) : (
          <div className="space-y-6">
            {grouped.map((g) => (
              <div className="flex flex-col gap-3" key={g.title}>
                <SectionTitle icon={<BrandIcon name={g.icon} className="w-3.5 h-3.5 text-arc" />} right={<OgBadge>{g.items.length}</OgBadge>}>
                  {g.href ? (
                    <a href={g.href} className="text-foreground hover:text-arc">{g.title}</a>
                  ) : (
                    <span>{g.title}</span>
                  )}
                </SectionTitle>
                {renderTable(g.items)}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
