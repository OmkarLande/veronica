import { useEffect, useState } from "react";
import { OgAlert, OgBadge, OgButton, OgEmptyState, OgInput, OgSegmented, OgTable, type OgBadgeProps } from "@og-ui/react";
import { Search } from "lucide-react";
import { DatabaseChip, ProjectChip, ServerChip, ServiceChip } from "@/components/EntityChips";
import { FilterSummary } from "@/components/FilterSummary";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { api, loadTopology } from "@/lib/api";
import { useStreamer } from "@/lib/streamer";
import { ago } from "@/lib/utils";
import type { AuditEntry, TopologyGraph } from "@/types";

export function AuditPage({ refreshKey }: { refreshKey: number }) {
  const st = useStreamer();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [graph, setGraph] = useState<TopologyGraph>({ servers: [], projects: [], services: [], databases: [] });
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  const [q, setQ] = useState("");
  const [cat, setCat] = useState("all");
  const [actorFilter, setActorFilter] = useState<"all" | "human" | "mcp" | "system">("all");
  const [outcomeFilter, setOutcomeFilter] = useState<"all" | "alerts">("all");

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setErr("");
    Promise.all([
      api<AuditEntry[]>("GET", "/api/audit", undefined, ctrl.signal),
      loadTopology(ctrl.signal).catch(() => ({
        graph: { servers: [], projects: [], services: [], databases: [] } as TopologyGraph,
      })),
    ])
      .then(([es, t]) => {
        if (ctrl.signal.aborted) return;
        setEntries(Array.isArray(es) ? es : []);
        setGraph(t.graph);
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

  const projByName = Object.fromEntries(graph.projects.map((p) => [p.name, p]));
  const dbByName = Object.fromEntries(graph.databases.map((d) => [d.name, d]));
  const svcByName = Object.fromEntries(graph.services.map((s) => [s.name, s]));
  const srvByName = Object.fromEntries(graph.servers.map((s) => [s.local ? "local" : s.name, s]));

  const isAlertAction = (a = "") =>
    a.includes("fail") || a.includes("delete") || a.includes("revoke") || a.includes("cancel");

  const actionVariant = (a = ""): OgBadgeProps["variant"] =>
    isAlertAction(a) ? "danger" : a.includes("deploy") || a.includes("create") || a.includes("authorize") ? "success" : 6;

  const renderTarget = (e: AuditEntry) => {
    const action = e.action || "";
    const target = e.target || "";
    if (!target) return <span className="text-muted">—</span>;
    if (action.startsWith("project.") && projByName[target]) {
      return <ProjectChip project={projByName[target]} />;
    }
    if (action.startsWith("db.") && dbByName[target]) {
      return <DatabaseChip db={dbByName[target]} />;
    }
    if (action.startsWith("service.") && svcByName[target]) {
      return <ServiceChip service={svcByName[target]} />;
    }
    if (action.startsWith("server.") && srvByName[target]) {
      return <ServerChip serverId={srvByName[target].id} servers={graph.servers} />;
    }
    return <span className="font-mono text-xs">{target}</span>;
  };

  const needle = q.trim().toLowerCase();
  const filtered = entries.filter((e) => {
    const action = e.action || "";
    const user = e.user || "";
    const ip = e.ip || "";
    const target = e.target || "";
    const detail = e.detail || "";
    if (cat !== "all" && !action.startsWith(cat)) return false;
    const isMcp = !!e.client || user.startsWith("mcp:");
    const isSys = user === "veronica" || user === "github" || user === "oauth";
    if (actorFilter === "mcp" && !isMcp) return false;
    if (actorFilter === "system" && !isSys) return false;
    if (actorFilter === "human" && (isMcp || isSys)) return false;
    if (outcomeFilter === "alerts" && !isAlertAction(action)) return false;
    if (needle && !`${user} ${e.client ?? ""} ${ip} ${action} ${target} ${detail}`.toLowerCase().includes(needle)) return false;
    return true;
  });

  const hasActiveFilters = q !== "" || cat !== "all" || actorFilter !== "all" || outcomeFilter !== "all";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Audit log"
        micro="SECURITY TRAIL"
        sub={`${entries.length} recent events across web sessions, MCP clients, and automated backups.`}
      />

      <section className="flex flex-col gap-3">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="relative flex-1 min-w-[240px] max-w-[380px]">
              <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
              <OgInput
                data-page-search="true"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Filter user, action, target, or IP… (Press F)"
                aria-label="Filter audit log"
                className="vero-input-icon"
              />
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <OgSegmented
                label="Filter by actor"
                size="sm"
                value={actorFilter}
                onValueChange={setActorFilter}
                options={[
                  { value: "all", label: "All actors" },
                  { value: "human", label: "Human" },
                  { value: "mcp", label: "MCP / AI" },
                  { value: "system", label: "System" },
                ]}
              />
              <OgSegmented
                label="Filter by outcome"
                size="sm"
                value={outcomeFilter}
                onValueChange={setOutcomeFilter}
                options={[
                  { value: "all", label: "All events" },
                  { value: "alerts", label: "Failed / Destructive", count: entries.filter((e) => isAlertAction(e.action)).length },
                ]}
              />
            </div>
          </div>

          <OgSegmented
            label="Filter by category"
            size="sm"
            value={cat}
            onValueChange={setCat}
            options={[
              { value: "all", label: "All", count: entries.length },
              { value: "project", label: "Projects", count: entries.filter((e) => (e.action || "").startsWith("project")).length },
              { value: "container", label: "Containers", count: entries.filter((e) => (e.action || "").startsWith("container")).length },
              { value: "service", label: "Services", count: entries.filter((e) => (e.action || "").startsWith("service")).length },
              { value: "db", label: "Databases", count: entries.filter((e) => (e.action || "").startsWith("db")).length },
              { value: "server", label: "Servers", count: entries.filter((e) => (e.action || "").startsWith("server")).length },
              { value: "login", label: "Auth", count: entries.filter((e) => (e.action || "").startsWith("login")).length },
            ]}
          />
        </div>

        {!loading && (
          <FilterSummary
            shown={filtered.length}
            total={entries.length}
            label="events"
            hasActiveFilters={hasActiveFilters}
            onReset={() => {
              setQ("");
              setCat("all");
              setActorFilter("all");
              setOutcomeFilter("all");
            }}
          />
        )}

        {err && (
          <OgAlert variant="danger" role="alert" title="Failed to load audit log">
            {err}
          </OgAlert>
        )}

        {loading ? (
          <PageSkeleton cards={2} />
        ) : filtered.length === 0 ? (
          <OgEmptyState
            title="No matching audit entries"
            description="Try clearing your search or category filters."
            actions={
              hasActiveFilters ? (
                <OgButton
                  size="sm"
                  onClick={() => {
                    setQ("");
                    setCat("all");
                    setActorFilter("all");
                    setOutcomeFilter("all");
                  }}
                >
                  Clear filters
                </OgButton>
              ) : undefined
            }
          />
        ) : (
          <OgTable>
            <thead>
              <tr>
                <th>When</th>
                <th>User</th>
                <th>IP</th>
                <th>Action</th>
                <th>Target</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((e, i) => {
                const user = e.user || "";
                const ip = e.ip || "";
                const action = e.action || "";
                const detail = e.detail || "";
                const maskDetail = st.enabled && (detail.includes("@") || /\b\d{1,3}(\.\d{1,3}){3}\b/.test(detail));
                return (
                  <tr key={`${e.time}-${i}`}>
                    <td className="whitespace-nowrap align-middle" title={e.time}>{ago(e.time)}</td>
                    <td className="whitespace-nowrap align-middle">
                      {user.startsWith("mcp:") ? (
                        <OgBadge variant="warning">{st.user(user)}</OgBadge>
                      ) : (
                        <span className="inline-flex items-center gap-2">
                          <strong>{st.user(user) || "—"}</strong>
                          {e.client && <OgBadge variant="warning">via {e.client}</OgBadge>}
                        </span>
                      )}
                    </td>
                    <td className="font-mono text-xs text-muted whitespace-nowrap align-middle">{ip ? st.ip(ip) : "—"}</td>
                    <td className="align-middle"><OgBadge variant={actionVariant(action)}>{action || "—"}</OgBadge></td>
                    <td className="align-middle">{renderTarget(e)}</td>
                    <td className="text-muted text-xs align-middle">{maskDetail ? "redacted" : detail || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </OgTable>
        )}
      </section>
    </div>
  );
}
