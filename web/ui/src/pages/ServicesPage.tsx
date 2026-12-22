import { useCallback, useEffect, useState } from "react";
import { OgAlert, OgBadge, OgButton, OgCard, OgChip, OgEmptyState, OgInput, OgSegmented, OgSkeleton } from "@og-ui/react";
import { Copy, Database, ExternalLink, LayoutGrid, Play, Plus, RefreshCw, RotateCcw, Search, Sparkles, Square, Terminal, Trash2 } from "lucide-react";
import { ContainerChip, DatabaseChip, ServerChip, StatusDot } from "@/components/EntityChips";
import { FilterSummary } from "@/components/FilterSummary";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { BrandIcon } from "@/components/TechIcon";
import { api, fetchServerContainers, loadTopology } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { normServer, parseLabels, serviceDatabase } from "@/lib/graph";
import { useStreamer } from "@/lib/streamer";
import { balancedCardSpan, balancedGridClass } from "@/lib/utils";
import type { Container, DBConn, Service, Template, TopologyGraph } from "@/types";

export function ServicesPage({
  refreshKey,
  onInstallTemplate,
  onShowLogs,
  onRefresh,
  onToast,
}: {
  refreshKey: number;
  onInstallTemplate: (tpl: Template) => void;
  onShowLogs: (title: string, text: string) => void;
  onRefresh: () => void;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const st = useStreamer();
  const confirmDialog = useConfirm();
  const [graph, setGraph] = useState<TopologyGraph>({ servers: [], projects: [], services: [], databases: [] });
  const [templates, setTemplates] = useState<Template[]>([]);
  const [ctrMap, setCtrMap] = useState<Map<string, Container[] | null>>(new Map());
  const [ctrEpoch, setCtrEpoch] = useState(0);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  const [instQ, setInstQ] = useState("");
  const [instSrv, setInstSrv] = useState("all");
  const [instState, setInstState] = useState<"all" | "running" | "stopped">("all");

  const [catFilter, setCatFilter] = useState("all");
  const [exposureFilter, setExposureFilter] = useState<"all" | "public" | "internal">("all");
  const [q, setQ] = useState("");

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setErr("");
    try {
      const [t, tpls] = await Promise.all([
        loadTopology(signal),
        api<Template[]>("GET", "/api/templates", undefined, signal),
      ]);
      if (signal?.aborted) return;
      setGraph(t.graph);
      setTemplates(tpls || []);
      setLoading(false);

      if (t.graph.services.length) {
        const neededIds = new Set(t.graph.services.map((s) => normServer(s.serverId)));
        const targets = t.graph.servers.filter((sv) => neededIds.has(normServer(sv.id)));
        fetchServerContainers(targets, signal).then((m) => {
          if (!signal?.aborted) setCtrMap(m);
        });
      }
    } catch (ex) {
      if (!signal?.aborted) {
        setErr(ex instanceof Error ? ex.message : String(ex));
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal);
    return () => ctrl.abort();
  }, [load, refreshKey, ctrEpoch]);

  const svcOp = async (s: Service, op: "start" | "stop" | "restart" | "update") => {
    try {
      await api("POST", `/api/services/${s.id}/${op}`);
      onToast(`Service ${s.name}: ${op} done`);
      onRefresh();
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    }
  };

  const svcLogs = async (s: Service) => {
    try {
      const r = await api<{ logs: string }>("GET", `/api/services/${s.id}/logs`);
      onShowLogs(`Logs · ${s.name}`, r.logs);
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    }
  };

  const svcDelete = async (s: Service) => {
    const { confirmed, checked: vols } = await confirmDialog({
      title: `Delete service · ${s.name}`,
      description: "This stops and removes the service container.",
      confirmText: s.name,
      confirmLabel: "Delete service",
      variant: "danger",
      checkbox: {
        label: "Also delete its data volumes (cannot be undone)",
      },
    });
    if (!confirmed) return;
    try {
      await api("DELETE", `/api/services/${s.id}?volumes=${vols}`);
      onToast("Service deleted");
      onRefresh();
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    }
  };

  const addDbFromSvc = async (s: Service) => {
    try {
      const c = await api<DBConn>("POST", `/api/services/${s.id}/add-database`);
      onToast(`Added ${c.name} with daily backups at 03:00`);
      location.hash = `#/databases/${c.id}`;
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    }
  };

  const liveContainerOf = (s: Service) => {
    const sid = normServer(s.serverId);
    const ctrs = ctrMap.get(sid);
    return Array.isArray(ctrs)
      ? ctrs.find(
          (c) =>
            c.name === s.container ||
            parseLabels(c.labels)["com.docker.compose.project"] === s.container
        )
      : undefined;
  };

  const instNeedle = instQ.trim().toLowerCase();
  const filteredInstalled = graph.services.filter((s) => {
    if (instSrv !== "all" && normServer(s.serverId) !== instSrv) return false;
    const liveCtr = liveContainerOf(s);
    if (instState === "running" && liveCtr?.state !== "running") return false;
    if (instState === "stopped" && liveCtr?.state === "running") return false;
    if (instNeedle && !`${s.name} ${s.template} ${s.domain} ${s.container}`.toLowerCase().includes(instNeedle)) {
      return false;
    }
    return true;
  });

  const cats = ["all", ...Array.from(new Set(templates.map((t) => t.category).filter(Boolean)))];
  const needle = q.trim().toLowerCase();
  const filteredCatalog = templates.filter((t) => {
    if (catFilter !== "all" && t.category !== catFilter) return false;
    if (exposureFilter === "public" && !t.public) return false;
    if (exposureFilter === "internal" && t.public) return false;
    if (needle && !`${t.name} ${t.description} ${t.category}`.toLowerCase().includes(needle)) return false;
    return true;
  });

  if (err) {
    return (
      <OgAlert variant="danger" role="alert" title="Failed to load services">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="min-w-0 break-words">{err}</span>
          <OgButton size="sm" onClick={() => load()}>Retry</OgButton>
        </div>
      </OgAlert>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Services"
        micro="ONE-CLICK STACKS"
        sub="Managed databases, monitoring, and automation containers linked to your servers."
      />

      <section className="flex flex-col gap-3">
        <SectionTitle icon={<LayoutGrid className="w-3.5 h-3.5 text-gold" />}>
          Installed ({graph.services.length})
        </SectionTitle>

        {graph.services.length > 0 && (
          <>
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="relative flex-1 min-w-[220px] max-w-[340px]">
                <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
                <OgInput
                  value={instQ}
                  onChange={(e) => setInstQ(e.target.value)}
                  placeholder="Filter installed services…"
                  aria-label="Filter installed services"
                  className="vero-input-icon"
                />
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <OgSegmented
                  label="Filter installed by server"
                  size="sm"
                  value={instSrv}
                  onValueChange={setInstSrv}
                  options={[
                    { value: "all", label: "All servers" },
                    ...graph.servers.map((sv) => ({
                      value: normServer(sv.id),
                      label: sv.local ? "local" : sv.name,
                    })),
                  ]}
                />
                <OgSegmented
                  label="Filter installed by state"
                  size="sm"
                  value={instState}
                  onValueChange={setInstState}
                  options={[
                    { value: "all", label: "All" },
                    { value: "running", label: "Running" },
                    { value: "stopped", label: "Stopped" },
                  ]}
                />
              </div>
            </div>
            <FilterSummary
              shown={filteredInstalled.length}
              total={graph.services.length}
              label="installed services"
              hasActiveFilters={instQ !== "" || instSrv !== "all" || instState !== "all"}
              onReset={() => {
                setInstQ("");
                setInstSrv("all");
                setInstState("all");
              }}
            />
          </>
        )}

        {loading ? (
          <PageSkeleton cards={2} />
        ) : graph.services.length === 0 ? (
          <OgEmptyState compact title="Nothing installed yet" description="Pick any one-click stack from the catalog below." />
        ) : filteredInstalled.length === 0 ? (
          <OgEmptyState compact title="No matching installed services" description="Adjust your search or state filters above." />
        ) : (
          <div className={balancedGridClass(filteredInstalled.length)}>
            {filteredInstalled.map((s, idx) => {
              const sid = normServer(s.serverId);
              const ctrs = ctrMap.get(sid);
              const liveCtr = liveContainerOf(s);
              const linkedDb = serviceDatabase(s, graph.databases);
              const isDbTpl = s.template === "postgres" || s.template === "mysql";
              const addr = `${s.container}:${s.port}`;

              return (
                <OgCard
                  key={s.id}
                  className={balancedCardSpan(idx, filteredInstalled.length)}
                  footer={
                    <div className="og-card__footer--divided flex items-center gap-2 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap">
                        <OgButton size="sm" onClick={() => svcLogs(s)}>
                          <Terminal className="w-3 h-3" aria-hidden="true" />
                          Logs
                        </OgButton>
                        <OgButton size="sm" onClick={() => svcOp(s, "update")}>Update</OgButton>
                        {liveCtr?.state === "running" ? (
                          <>
                            <OgButton size="sm" icon onClick={() => svcOp(s, "restart")} title="Restart" aria-label={`Restart ${s.name}`}>
                              <RotateCcw className="w-3 h-3" aria-hidden="true" />
                            </OgButton>
                            <OgButton size="sm" icon variant="danger" onClick={() => svcOp(s, "stop")} title="Stop" aria-label={`Stop ${s.name}`}>
                              <Square className="w-3 h-3" aria-hidden="true" />
                            </OgButton>
                          </>
                        ) : ctrs !== undefined && ctrs !== null ? (
                          <OgButton size="sm" icon onClick={() => svcOp(s, "start")} title="Start" aria-label={`Start ${s.name}`}>
                            <Play className="w-3 h-3" aria-hidden="true" />
                          </OgButton>
                        ) : null}
                      </div>
                      <OgButton size="sm" icon variant="danger" onClick={() => svcDelete(s)} title="Delete service" aria-label={`Delete ${s.name}`}>
                        <Trash2 className="w-3 h-3" aria-hidden="true" />
                      </OgButton>
                    </div>
                  }
                >
                  <div className="flex flex-col gap-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 rounded-xl border border-[color-mix(in_oklab,var(--og-color-warning)_35%,transparent)] bg-[color-mix(in_oklab,var(--og-color-warning)_12%,transparent)] text-gold flex items-center justify-center shrink-0">
                          <BrandIcon name={s.template} className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <strong className="text-[15.5px] truncate">{s.name}</strong>
                            <OgBadge>{s.template}</OgBadge>
                          </div>
                          <div className="font-mono text-xs text-muted truncate">{addr}</div>
                        </div>
                      </div>
                      <ServerChip serverId={s.serverId} servers={graph.servers} />
                    </div>

                    <div className="og-surface og-surface--inset grid grid-cols-2 gap-3 !rounded-[var(--og-radius-md)] px-3 py-3 text-xs">
                      <div className="min-w-0 flex flex-col gap-1">
                        <span className="text-xs text-muted block">Live Container</span>
                        {liveCtr ? (
                          <div className="flex items-center gap-2">
                            <StatusDot state={liveCtr.state} />
                            {liveCtr.cpu && <span className="font-mono text-muted">· {liveCtr.cpu}</span>}
                          </div>
                        ) : ctrs === undefined ? (
                          <OgSkeleton shape="text" className="w-20" />
                        ) : ctrs === null ? (
                          <button
                            type="button"
                            onClick={() => {
                              setCtrMap(new Map());
                              setCtrEpoch((e) => e + 1);
                            }}
                            className="inline-flex items-center gap-1 text-gold hover:underline cursor-pointer self-start"
                            title="Remote server unreachable; click to retry"
                          >
                            <RefreshCw className="w-3 h-3" aria-hidden="true" />
                            <span>server unreachable · Retry</span>
                          </button>
                        ) : (
                          <span className="text-muted">stopped</span>
                        )}
                      </div>
                      <div className="min-w-0 flex flex-col gap-1">
                        <span className="text-xs text-muted block">Public Domain</span>
                        <span className="truncate block">
                          {s.domain ? (
                            <a href={`https://${s.domain}`} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-arc hover:underline">
                              {st.domain(s.domain)}
                              <ExternalLink className="w-3 h-3" aria-hidden="true" />
                            </a>
                          ) : (
                            <span className="text-muted">Internal only</span>
                          )}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <OgChip
                        icon={<Copy className="w-3 h-3" />}
                        onClick={async () => {
                          await navigator.clipboard.writeText(addr);
                          onToast("Internal address copied");
                        }}
                      >
                        Copy addr
                      </OgChip>
                      <ContainerChip name={s.container} serverId={sid} state={liveCtr?.state} />
                      {linkedDb ? (
                        <DatabaseChip db={linkedDb} />
                      ) : isDbTpl ? (
                        <OgChip
                          variant="success"
                          icon={<Database className="w-3 h-3" />}
                          onClick={() => addDbFromSvc(s)}
                        >
                          + Add to Databases
                        </OgChip>
                      ) : null}
                    </div>
                  </div>
                </OgCard>
              );
            })}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <SectionTitle icon={<Sparkles className="w-3.5 h-3.5 text-arc" />}>
          Service Catalog ({templates.length})
        </SectionTitle>

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="relative flex-1 min-w-[240px] max-w-[380px]">
              <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
              <OgInput
                data-page-search="true"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search catalog templates… (Press F)"
                aria-label="Search catalog templates"
                className="vero-input-icon"
              />
            </div>
            <OgSegmented
              label="Filter catalog exposure"
              size="sm"
              value={exposureFilter}
              onValueChange={setExposureFilter}
              options={[
                { value: "all", label: "All types" },
                { value: "public", label: "Domain-ready" },
                { value: "internal", label: "Internal" },
              ]}
            />
          </div>
          <OgSegmented
            label="Filter catalog category"
            size="sm"
            value={catFilter}
            onValueChange={setCatFilter}
            options={cats.map((c) => ({
              value: c,
              label: c === "all" ? "All" : c,
              count: c === "all" ? templates.length : templates.filter((t) => t.category === c).length,
            }))}
          />
        </div>

        <FilterSummary
          shown={filteredCatalog.length}
          total={templates.length}
          label="templates"
          hasActiveFilters={q !== "" || catFilter !== "all" || exposureFilter !== "all"}
          onReset={() => {
            setQ("");
            setCatFilter("all");
            setExposureFilter("all");
          }}
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {filteredCatalog.map((t) => (
            <OgCard
              key={t.id}
              footer={
                <div className="og-card__footer--divided flex items-center gap-2">
                  <span className="text-xs text-muted">{t.public ? "Domain-ready" : "Internal network"}</span>
                  <OgButton size="sm" variant="primary" onClick={() => onInstallTemplate(t)}>
                    <Plus className="w-3 h-3" aria-hidden="true" />
                    Install
                  </OgButton>
                </div>
              }
            >
              <div className="flex flex-col gap-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl border border-[var(--og-surface-inset-border)] bg-[var(--og-surface-inset-fill)] text-arc flex items-center justify-center shrink-0">
                      <BrandIcon name={t.id} className="w-5 h-5" />
                    </div>
                    <div className="min-w-0 flex flex-col gap-1">
                      <div className="font-bold text-[15px] truncate">{t.name}</div>
                      <OgBadge className="self-start">{t.category}</OgBadge>
                    </div>
                  </div>
                  <span className="font-mono text-xs text-muted">:{t.port}</span>
                </div>
                <p className="text-xs text-muted m-0">{t.description}</p>
              </div>
            </OgCard>
          ))}
        </div>
      </section>
    </div>
  );
}
