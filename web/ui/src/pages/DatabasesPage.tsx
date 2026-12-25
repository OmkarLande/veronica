import { useEffect, useState } from "react";
import { OgAlert, OgBadge, OgButton, OgCard, OgEmptyState, OgInput, OgKbd, OgMenuItem, OgSegmented, OgSelect } from "@og-ui/react";
import { HardDrive, Plus, Search, Sparkles, Terminal } from "lucide-react";
import { ContainerChip, ServerChip, ServiceChip } from "@/components/EntityChips";
import { FilterSummary } from "@/components/FilterSummary";
import { ListSkeleton } from "@/components/ListSkeleton";
import { LoadError } from "@/components/LoadError";
import { MoreMenu } from "@/components/MoreMenu";
import { PageHeader } from "@/components/PageHeader";
import { BrandIcon } from "@/components/TechIcon";
import { can, isAdmin } from "@/lib/access";
import { api, loadTopology } from "@/lib/api";
import { normServer } from "@/lib/graph";
import { useStreamer } from "@/lib/streamer";
import { ago, balancedCardSpan, balancedGridClass, errorText } from "@/lib/utils";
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
  const [err, setErr] = useState("");
  const [adding, setAdding] = useState("");
  const [backingUpId, setBackingUpId] = useState("");

  const [q, setQ] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | "postgres" | "mysql">("all");
  const [srvFilter, setSrvFilter] = useState("all");
  const [accessFilter, setAccessFilter] = useState<"all" | "ro" | "rw">("all");
  const [backupFilter, setBackupFilter] = useState<"all" | "scheduled" | "off">("all");
  const [sortBy, setSortBy] = useState<"name" | "host" | "backup">("name");

  useEffect(() => {
    const ctrl = new AbortController();
    Promise.all([
      api<DBListResp>("GET", "/api/databases", undefined, ctrl.signal),
      loadTopology(ctrl.signal),
    ])
      .then(([dbRes, t]) => {
        if (ctrl.signal.aborted) return;
        setS3Configured(dbRes.s3);
        setGraph({ ...t.graph, databases: dbRes.databases || [] });
        setErr("");
        setLoading(false);
      })
      .catch((ex) => {
        if (ctrl.signal.aborted) return;
        setErr(errorText(ex));
        setLoading(false);
      });
    return () => ctrl.abort();
  }, [refreshKey]);

  const admin = isAdmin();
  const addedNames = new Set(graph.databases.map((d) => d.name));
  const candidates = graph.services.filter(
    (s) => (s.template === "postgres" || s.template === "mysql") && !addedNames.has(s.name)
  );

  const addFromService = async (s: Service) => {
    setAdding(s.id);
    try {
      const c = await api<DBConn>("POST", `/api/services/${s.id}/add-database`);
      onToast(`Added ${c.name} with daily backups at 03:00`);
      location.hash = `#/databases/${c.id}`;
    } catch (ex) {
      onToast(errorText(ex), true);
    } finally {
      setAdding("");
    }
  };

  const triggerBackup = async (d: DBConn) => {
    if (backingUpId) return;
    setBackingUpId(d.id);
    try {
      await api("POST", `/api/databases/${d.id}/backup`);
      onToast(`Backup started for ${d.name}`);
      onRefresh();
    } catch (ex) {
      onToast(errorText(ex), true);
    } finally {
      setBackingUpId("");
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

  const clearFilters = () => {
    setQ("");
    setKindFilter("all");
    setSrvFilter("all");
    setAccessFilter("all");
    setBackupFilter("all");
  };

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
            <OgKbd className="max-sm:!hidden !bg-transparent !text-inherit">N</OgKbd>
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
            Databases Veronica installed that aren't added yet
          </h3>
          <p className="text-xs text-muted m-0">The sign-in details are read directly from the service.</p>
          <div className="flex flex-wrap gap-2">
            {candidates.map((c) => (
              <OgButton key={c.id} size="sm" loading={adding === c.id} disabled={!!adding} onClick={() => addFromService(c)}>
                <Plus className="w-3 h-3" aria-hidden="true" />
                Add {c.name} ({c.template})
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
            {admin && graph.servers.length > 1 && (
              <OgSelect value={srvFilter} onChange={(e) => setSrvFilter(e.target.value)} className="w-auto text-xs" aria-label="Filter by server">
                <option value="all">Server: all</option>
                {graph.servers.map((sv) => (
                  <option key={sv.id} value={normServer(sv.id)}>Server: {sv.local ? "local" : sv.name}</option>
                ))}
              </OgSelect>
            )}
            <OgSelect
              value={accessFilter}
              onChange={(e) => setAccessFilter(e.target.value as typeof accessFilter)}
              className="w-auto text-xs"
              aria-label="Filter by access"
            >
              <option value="all">Access: any</option>
              <option value="ro">Access: read-only</option>
              <option value="rw">Access: read and write</option>
            </OgSelect>
            <OgSelect
              value={backupFilter}
              onChange={(e) => setBackupFilter(e.target.value as typeof backupFilter)}
              className="w-auto text-xs"
              aria-label="Filter by backups"
            >
              <option value="all">Backups: any</option>
              <option value="scheduled">Backups: scheduled</option>
              <option value="off">Backups: off</option>
            </OgSelect>
          </div>
        </div>

        <FilterSummary
          shown={filtered.length}
          total={graph.databases.length}
          label="connections"
          hasActiveFilters={hasActiveFilters}
          onReset={clearFilters}
        />

        {err && (
          <LoadError
            title={graph.databases.length ? "Could not refresh, showing the last known databases" : "Could not load the databases"}
            error={err}
            onRetry={onRefresh}
          />
        )}

        {loading ? (
          <ListSkeleton cards={3} />
        ) : graph.databases.length === 0 ? (
          !err && (
            <OgEmptyState
              title="No databases yet"
              description={admin ? "Add one to browse its tables, run queries and schedule backups." : "Ask an admin to give you access to one."}
              actions={admin && <OgButton size="sm" onClick={onNewDb}>Add connection</OgButton>}
            />
          )
        ) : filtered.length === 0 ? (
          <OgEmptyState
            title="No databases match"
            description="Nothing fits the filters you picked."
            actions={<OgButton size="sm" onClick={clearFilters}>Clear filters</OgButton>}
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
                      <a href={`#/databases/${d.id}`} aria-label={`Open ${d.name}`} className="og-button og-button--sm">
                        <Terminal className="w-3 h-3" aria-hidden="true" />
                        Open
                      </a>
                      {can("db.write", d.id) && (
                        <MoreMenu label={`More actions for ${d.name}`} size="sm">
                          <OgMenuItem disabled={backingUpId === d.id} onClick={() => triggerBackup(d)}>
                            <HardDrive className="w-4 h-4" aria-hidden="true" />
                            {backingUpId === d.id ? "Starting backup…" : "Back up now"}
                          </OgMenuItem>
                        </MoreMenu>
                      )}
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
                            {d.readOnly || !can("db.write", d.id) ? <OgBadge>read-only</OgBadge> : <OgBadge>read and write</OgBadge>}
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
                        <span className="text-xs text-muted block">Last backup</span>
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
