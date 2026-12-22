import { useEffect, useState } from "react";
import { OgAlert, OgBadge, OgButton, OgCard, OgEmptyState, OgInput, OgKbd, OgSegmented, OgSelect } from "@og-ui/react";
import { HardDrive, Plus, Search, Sparkles, Terminal } from "lucide-react";
import { ContainerChip, ServerChip, ServiceChip } from "@/components/EntityChips";
import { FilterSummary } from "@/components/FilterSummary";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { BrandIcon } from "@/components/TechIcon";
import { can, isAdmin } from "@/lib/access";
import { api, loadTopology } from "@/lib/api";
import { normServer } from "@/lib/graph";
import { useStreamer } from "@/lib/streamer";
import { ago, balancedCardSpan, balancedGridClass } from "@/lib/utils";
import type { DBConn, DBListResp, Service, TopologyGraph } from "@/types";

export function DatabasesPage({
  refreshKey,
  onNewDb,
  onRefresh,
  onToast,
}: {
  refreshKey: number;
  onNewDb: () => void;
  onRefresh: () => void;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const st = useStreamer();
  const [graph, setGraph] = useState<TopologyGraph>({ servers: [], projects: [], services: [], databases: [] });
  const [s3Configured, setS3Configured] = useState(true);
  const [loading, setLoading] = useState(true);

  const [q, setQ] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | "postgres" | "mysql">("all");
  const [srvFilter, setSrvFilter] = useState("all");
  const [accessFilter, setAccessFilter] = useState<"all" | "ro" | "rw">("all");
  const [backupFilter, setBackupFilter] = useState<"all" | "scheduled" | "off">("all");
  const [sortBy, setSortBy] = useState<"name" | "host" | "backup">("name");

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    Promise.all([
      api<DBListResp>("GET", "/api/databases", undefined, ctrl.signal),
      loadTopology(ctrl.signal),
    ])
      .then(([dbRes, t]) => {
        if (ctrl.signal.aborted) return;
        setS3Configured(dbRes.s3);
        setGraph({ ...t.graph, databases: dbRes.databases || [] });
        setLoading(false);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [refreshKey]);

  const admin = isAdmin();
  const addedNames = new Set(graph.databases.map((d) => d.name));
  const candidates = graph.services.filter(
    (s) => (s.template === "postgres" || s.template === "mysql") && !addedNames.has(s.name)
  );

  const addFromService = async (s: Service) => {
    try {
      const c = await api<DBConn>("POST", `/api/services/${s.id}/add-database`);
      onToast(`Added ${c.name} with daily backups at 03:00`);
      location.hash = `#/databases/${c.id}`;
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    }
  };

  const triggerBackup = async (d: DBConn) => {
    try {
      await api("POST", `/api/databases/${d.id}/backup`);
      onToast(`Backup started for ${d.name}`);
      onRefresh();
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    }
  };

  const needle = q.trim().toLowerCase();
  const filtered = graph.databases
    .filter((d) => {
      if (kindFilter !== "all" && d.kind !== kindFilter) return false;
      if (srvFilter !== "all" && normServer(d.serverId) !== srvFilter) return false;
      if (accessFilter === "ro" && !d.readOnly) return false;
      if (accessFilter === "rw" && d.readOnly) return false;
      if (backupFilter === "scheduled" && d.backupSchedule === "off") return false;
      if (backupFilter === "off" && d.backupSchedule !== "off") return false;
      if (needle && !`${d.name} ${d.host} ${d.database} ${d.user} ${d.network}`.toLowerCase().includes(needle)) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (sortBy === "host") return a.host.localeCompare(b.host);
      if (sortBy === "backup") {
        const ta = a.lastBackupAt && !a.lastBackupAt.startsWith("0001") ? new Date(a.lastBackupAt).getTime() : 0;
        const tb = b.lastBackupAt && !b.lastBackupAt.startsWith("0001") ? new Date(b.lastBackupAt).getTime() : 0;
        return tb - ta;
      }
      return a.name.localeCompare(b.name);
    });

  const hasActiveFilters =
    q !== "" || kindFilter !== "all" || srvFilter !== "all" || accessFilter !== "all" || backupFilter !== "all";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Databases"
        micro="SQL WORKBENCH & BACKUPS"
        sub="Browse schemas, run queries safely, and schedule encrypted S3 or local backups."
        actions={admin && (
          <OgButton variant="primary" shine onClick={onNewDb}>
            <Plus className="w-4 h-4" aria-hidden="true" />
            Add connection
            <OgKbd>N</OgKbd>
          </OgButton>
        )}
      />

      {admin && !s3Configured && (
        <OgAlert variant="warning" title="Local backup mode">
          S3 isn't configured, so backups are kept on this server only.{" "}
          <a href="#/settings" className="og-link font-medium">Add S3 in Settings</a> for off-site backups.
        </OgAlert>
      )}

      {candidates.length > 0 && (
        <OgCard>
          <h3 className="text-sm font-semibold flex items-center gap-2 m-0">
            <Sparkles className="w-4 h-4 text-gold" aria-hidden="true" />
            Found databases installed by Veronica
          </h3>
          <p className="text-xs text-muted m-0">Add them in one click — credentials are read directly from the service.</p>
          <div className="flex flex-wrap gap-2">
            {candidates.map((c) => (
              <OgButton key={c.id} size="sm" className="og-button--warning" onClick={() => addFromService(c)}>
                + {c.name} ({c.template})
              </OgButton>
            ))}
          </div>
        </OgCard>
      )}

      <section className="flex flex-col gap-3">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="relative flex-1 min-w-[240px] max-w-[380px]">
              <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" aria-hidden="true" />
              <OgInput
                data-page-search="true"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Filter name, host, database, or network… (Press F)"
                aria-label="Filter databases"
                className="vero-input-icon"
              />
            </div>
            <OgSelect
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as "name" | "host" | "backup")}
              className="w-auto text-xs"
              aria-label="Sort databases"
            >
              <option value="name">Sort: Name A–Z</option>
              <option value="host">Sort: Host container</option>
              <option value="backup">Sort: Last backup</option>
            </OgSelect>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <OgSegmented
              label="Filter by engine"
              size="sm"
              value={kindFilter}
              onValueChange={setKindFilter}
              options={[
                { value: "all", label: "All engines", count: graph.databases.length },
                { value: "postgres", label: "Postgres", count: graph.databases.filter((d) => d.kind === "postgres").length },
                { value: "mysql", label: "MySQL", count: graph.databases.filter((d) => d.kind === "mysql").length },
              ]}
            />
            {admin && <OgSegmented
              label="Filter by server"
              size="sm"
              value={srvFilter}
              onValueChange={setSrvFilter}
              options={[
                { value: "all", label: "All servers" },
                ...graph.servers.map((sv) => ({
                  value: normServer(sv.id),
                  label: sv.local ? "local" : sv.name,
                })),
              ]}
            />}
            <OgSegmented
              label="Filter by access"
              size="sm"
              value={accessFilter}
              onValueChange={setAccessFilter}
              options={[
                { value: "all", label: "Any access" },
                { value: "ro", label: "Read-only" },
                { value: "rw", label: "Read/Write" },
              ]}
            />
            <OgSegmented
              label="Filter by backups"
              size="sm"
              value={backupFilter}
              onValueChange={setBackupFilter}
              options={[
                { value: "all", label: "All backups" },
                { value: "scheduled", label: "Scheduled" },
                { value: "off", label: "Off" },
              ]}
            />
          </div>
        </div>

        <FilterSummary
          shown={filtered.length}
          total={graph.databases.length}
          label="connections"
          hasActiveFilters={hasActiveFilters}
          onReset={() => {
            setQ("");
            setKindFilter("all");
            setSrvFilter("all");
            setAccessFilter("all");
            setBackupFilter("all");
          }}
        />

        {loading ? (
          <PageSkeleton cards={3} />
        ) : filtered.length === 0 ? (
          <OgEmptyState
            title={graph.databases.length ? "No matching database connections" : "No databases yet"}
            description={admin ? "Add a hosted database, connect a running DB container, or clear active filters." : hasActiveFilters ? "Clear your active filters." : "Ask an admin to give you access to one."}
            actions={admin && <OgButton size="sm" variant="primary" onClick={onNewDb}>Add connection</OgButton>}
          />
        ) : (
          <div className={balancedGridClass(filtered.length)}>
            {filtered.map((d, idx) => {
              const sid = normServer(d.serverId);
              const matchingSvc = graph.services.find(
                (s) => normServer(s.serverId) === sid && s.container === d.host
              );
              return (
                <OgCard
                  key={d.id}
                  className={balancedCardSpan(idx, filtered.length)}
                  footer={
                    <div className="og-card__footer--divided flex items-center gap-2">
                      {can("db.write", d.id) && <OgButton size="sm" className="og-button--warning" onClick={() => triggerBackup(d)}>
                        <HardDrive className="w-3 h-3" aria-hidden="true" />
                        Backup
                      </OgButton>}
                      <a href={`#/databases/${d.id}`} className="og-button og-button--primary og-button--sm">
                        <Terminal className="w-3 h-3" aria-hidden="true" />
                        Open SQL
                      </a>
                    </div>
                  }
                >
                  <div className="flex flex-col gap-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 rounded-xl border border-[color-mix(in_oklab,var(--og-color-success)_35%,transparent)] bg-[color-mix(in_oklab,var(--og-color-success)_12%,transparent)] text-ok flex items-center justify-center shrink-0">
                          <BrandIcon name={d.kind} className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <a href={`#/databases/${d.id}`} className="font-bold text-[15.5px] text-foreground hover:text-primary truncate">
                              {d.name}
                            </a>
                            {d.readOnly || !can("db.write", d.id) ? <OgBadge variant="warning">read-only</OgBadge> : <OgBadge variant="success">rw</OgBadge>}
                          </div>
                          <div className="font-mono text-xs text-muted truncate">
                            {st.host(d.host)}:{d.port || (d.kind === "postgres" ? 5432 : 3306)}/{d.database}
                          </div>
                        </div>
                      </div>
                      <ServerChip serverId={d.serverId} servers={graph.servers} />
                    </div>

                    <div className="og-surface og-surface--inset grid grid-cols-2 gap-3 !rounded-[var(--og-radius-md)] px-3 py-3 text-xs">
                      <div className="min-w-0">
                        <span className="text-xs text-muted block">Backups</span>
                        <span className="font-medium text-muted-fg truncate block">
                          {d.backupSchedule === "off"
                            ? "Off"
                            : `${d.backupSchedule} @ ${String(d.backupHour).padStart(2, "0")}:00 · keep ${d.backupKeep || 7}`}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <span className="text-xs text-muted block">Last Backup</span>
                        <span className="font-medium text-muted-fg truncate block">{ago(d.lastBackupAt)}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {matchingSvc && <ServiceChip service={matchingSvc} />}
                      <ContainerChip name={st.host(d.host)} serverId={sid} />
                      {d.network && <OgBadge>{d.network}</OgBadge>}
                    </div>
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
