import { useCallback, useEffect, useRef, useState } from "react";
import { OgBadge, OgButton, OgCard, OgChip, OgEmptyState, OgInput, OgMenuItem, OgMenuSeparator, OgSegmented, OgSelect, OgSkeleton } from "@og-ui/react";
import { ArrowUpCircle, Copy, Database, ExternalLink, LayoutGrid, Play, Plus, RefreshCw, RotateCcw, Search, Sparkles, Square, Terminal, Trash2 } from "lucide-react";
import { ContainerChip, DatabaseChip, ServerChip, StatusDot } from "@/components/EntityChips";
import { FilterSummary } from "@/components/FilterSummary";
import { ListSkeleton } from "@/components/ListSkeleton";
import { LoadError } from "@/components/LoadError";
import { MoreMenu } from "@/components/MoreMenu";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { BrandIcon } from "@/components/TechIcon";
import { api, fetchServerContainers, loadTopology } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { normServer, parseLabels, serviceDatabase } from "@/lib/graph";
import { useStreamer } from "@/lib/streamer";
import { balancedCardSpan, balancedGridClass, errorText } from "@/lib/utils";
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
  const [busy, setBusy] = useState<{ id: string; kind: "logs" | "op" } | null>(null);
  const logsCtrl = useRef<AbortController | null>(null);
  useEffect(() => () => logsCtrl.current?.abort(), []);
  const catalogSearch = useRef<HTMLDivElement>(null);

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
      const [t, services, tpls] = await Promise.all([
        loadTopology(signal),
        api<Service[]>("GET", "/api/services", undefined, signal), // loadTopology turns a failed list into an empty one
        api<Template[]>("GET", "/api/templates", undefined, signal),
      ]);
      if (signal?.aborted) return;
      setGraph({ ...t.graph, services: services || [] });
      setTemplates(tpls || []);
      setLoading(false);

      if (services?.length) {
        const neededIds = new Set(services.map((s) => normServer(s.serverId)));
        const targets = t.graph.servers.filter((sv) => neededIds.has(normServer(sv.id)));
        fetchServerContainers(targets, signal).then((m) => {
          if (!signal?.aborted) setCtrMap(m);
        });
      }
    } catch (ex) {
      if (!signal?.aborted) {
        setErr(errorText(ex));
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
    if (busy) return;
    setBusy({ id: s.id, kind: "op" });
    try {
      await api("POST", `/api/services/${s.id}/${op}`);
      onToast(`Service ${s.name}: ${op} done`);
      onRefresh();
    } catch (ex) {
      onToast(errorText(ex), true);
    } finally {
      setBusy(null);
    }
  };

  const svcStop = async (s: Service) => {
    if (busy) return;
    const { confirmed } = await confirmDialog({
      title: `Stop ${s.name}?`,
      description: "Apps that use it lose their connection until you start it again.",
      confirmLabel: "Stop service",
      variant: "danger",
    });
    if (confirmed) await svcOp(s, "stop");
  };

  const svcLogs = async (s: Service) => {
    if (busy) return;
    const ctrl = new AbortController();
    logsCtrl.current = ctrl;
    setBusy({ id: s.id, kind: "logs" });
    try {
      const r = await api<{ logs: string }>("GET", `/api/services/${s.id}/logs`, undefined, ctrl.signal);
      if (!ctrl.signal.aborted) onShowLogs(`Logs · ${s.name}`, r.logs);
    } catch (ex) {
      if (!ctrl.signal.aborted) onToast(errorText(ex), true);
    } finally {
      setBusy(null);
    }
  };

  const svcDelete = async (s: Service) => {
    if (busy) return;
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
    setBusy({ id: s.id, kind: "op" });
    try {
      await api("DELETE", `/api/services/${s.id}?volumes=${vols}`);
      onToast("Service deleted");
      onRefresh();
    } catch (ex) {
      onToast(errorText(ex), true);
    } finally {
      setBusy(null);
    }
  };

  const addDbFromSvc = async (s: Service) => {
    if (busy) return;
    setBusy({ id: s.id, kind: "op" });
    try {
      const c = await api<DBConn>("POST", `/api/services/${s.id}/add-database`);
      onToast(`Added ${c.name} with daily backups at 03:00`);
      location.hash = `#/databases/${c.id}`;
    } catch (ex) {
      onToast(errorText(ex), true);
    } finally {
      setBusy(null);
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
    if (instState !== "all" && !ctrMap.get(normServer(s.serverId))) return false;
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

  const firstLoad = loading && !templates.length;
  const clearInstalled = () => {
    setInstQ("");
    setInstSrv("all");
    setInstState("all");
  };
  const clearCatalog = () => {
    setQ("");
    setCatFilter("all");
    setExposureFilter("all");
  };
  const goToCatalog = () => {
    catalogSearch.current?.scrollIntoView({ block: "center" });
    catalogSearch.current?.querySelector("input")?.focus({ preventScroll: true });
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Services"
        micro="ONE-CLICK STACKS"
        sub="Managed databases, monitoring, and automation containers linked to your servers."
        actions={
          <OgButton variant="primary" onClick={goToCatalog}>
            <Plus className="w-4 h-4" aria-hidden="true" />
            Install a service
          </OgButton>
        }
      />

      {err && (
        <LoadError
          title="Could not load the services"
          error={err}
          onRetry={() => setCtrEpoch((n) => n + 1)}
        />
      )}

      <section className="flex flex-col gap-3">
        <SectionTitle icon={<LayoutGrid className="w-3.5 h-3.5 text-gold" />}>
          Installed{!firstLoad && ` (${graph.services.length})`}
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
                {graph.servers.length > 1 && (
                  <OgSelect
                    value={instSrv}
                    onChange={(e) => setInstSrv(e.target.value)}
                    className="w-auto text-xs"
                    aria-label="Filter installed services by server"
                  >
                    <option value="all">Server: all</option>
                    {graph.servers.map((sv) => (
                      <option key={sv.id} value={normServer(sv.id)}>Server: {sv.local ? "local" : sv.name}</option>
                    ))}
                  </OgSelect>
                )}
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
              onReset={clearInstalled}
            />
          </>
        )}

        {firstLoad ? (
          <ListSkeleton cards={3} />
        ) : graph.services.length === 0 ? (
          !err && <OgEmptyState compact title="Nothing installed yet" description="Pick a database, monitor or automation tool from the catalog below." />
        ) : filteredInstalled.length === 0 ? (
          <OgEmptyState
            compact
            title="No installed services match"
            description="Nothing fits the filters you picked."
            actions={<OgButton size="sm" onClick={clearInstalled}>Clear filters</OgButton>}
          />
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
                    <div className="og-card__footer--divided flex items-center gap-2">
                      <OgButton
                        size="sm"
                        loading={busy?.id === s.id && busy.kind === "logs"}
                        disabled={!!busy && !(busy.id === s.id && busy.kind === "logs")}
                        aria-label={`Logs of ${s.name}`}
                        onClick={() => svcLogs(s)}
                      >
                        <Terminal className="w-3 h-3" aria-hidden="true" />
                        Logs
                      </OgButton>
                      <MoreMenu label={`More actions for ${s.name}`} size="sm">
                        {liveCtr?.state === "running" ? (
                          <OgMenuItem disabled={!!busy} onClick={() => svcOp(s, "restart")}>
                            <RotateCcw className="w-4 h-4" aria-hidden="true" />
                            Restart
                          </OgMenuItem>
                        ) : ctrs ? (
                          <OgMenuItem disabled={!!busy} onClick={() => svcOp(s, "start")}>
                            <Play className="w-4 h-4" aria-hidden="true" />
                            Start
                          </OgMenuItem>
                        ) : null}
                        <OgMenuItem disabled={!!busy} onClick={() => svcOp(s, "update")}>
                          <ArrowUpCircle className="w-4 h-4" aria-hidden="true" />
                          Update
                        </OgMenuItem>
                        <OgMenuSeparator />
                        {liveCtr?.state === "running" && (
                          <OgMenuItem danger disabled={!!busy} onClick={() => svcStop(s)}>
                            <Square className="w-4 h-4" aria-hidden="true" />
                            Stop…
                          </OgMenuItem>
                        )}
                        <OgMenuItem danger disabled={!!busy} onClick={() => svcDelete(s)}>
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                          Delete…
                        </OgMenuItem>
                      </MoreMenu>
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
                            <strong className="text-base truncate">{s.name}</strong>
                            <OgBadge>{s.template}</OgBadge>
                          </div>
                          <div className="font-mono text-xs text-muted truncate">{addr}</div>
                        </div>
                      </div>
                      <ServerChip serverId={s.serverId} servers={graph.servers} />
                    </div>

                    <div className="og-surface og-surface--inset grid grid-cols-2 gap-3 !rounded-[var(--og-radius-md)] px-3 py-3 text-xs">
                      <div className="min-w-0 flex flex-col gap-1">
                        <span className="text-xs text-muted block">Container</span>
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
                        <span className="text-xs text-muted block">Public address</span>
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
                          try {
                            await navigator.clipboard.writeText(addr);
                            onToast("Internal address copied");
                          } catch {
                            onToast("Could not copy. Your browser blocked access to the clipboard.", true);
                          }
                        }}
                      >
                        Copy address
                      </OgChip>
                      <ContainerChip name={s.container} serverId={sid} state={liveCtr?.state} />
                      {linkedDb ? (
                        <DatabaseChip db={linkedDb} />
                      ) : isDbTpl ? (
                        <OgChip
                          icon={<Database className="w-3 h-3" />}
                          onClick={() => addDbFromSvc(s)}
                        >
                          Add to databases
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
          Catalog{templates.length > 0 && ` (${templates.length})`}
        </SectionTitle>

        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div ref={catalogSearch} className="relative flex-1 min-w-[240px] max-w-[380px]">
              <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
              <OgInput
                data-page-search="true"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search the catalog… (press F)"
                aria-label="Search the catalog"
                className="vero-input-icon"
              />
            </div>
            <OgSelect
              value={exposureFilter}
              onChange={(e) => setExposureFilter(e.target.value as typeof exposureFilter)}
              className="w-auto text-xs"
              aria-label="Filter the catalog by who can reach it"
            >
              <option value="all">Reachable from: anywhere</option>
              <option value="public">Reachable from: the internet</option>
              <option value="internal">Reachable from: your apps only</option>
            </OgSelect>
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
          onReset={clearCatalog}
        />

        {firstLoad && <ListSkeleton cards={6} />}
        {templates.length > 0 && filteredCatalog.length === 0 && (
          <OgEmptyState
            compact
            title="Nothing in the catalog matches"
            description="Try another word or category."
            actions={<OgButton size="sm" onClick={clearCatalog}>Clear filters</OgButton>}
          />
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {filteredCatalog.map((t) => (
            <OgCard
              key={t.id}
              footer={
                <div className="og-card__footer--divided flex items-center gap-2">
                  <span className="text-xs text-muted">{t.public ? "Can have a domain" : "Your apps only"}</span>
                  <OgButton size="sm" aria-label={`Install ${t.name}`} onClick={() => onInstallTemplate(t)}>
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
                      <div className="font-bold text-base truncate">{t.name}</div>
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
