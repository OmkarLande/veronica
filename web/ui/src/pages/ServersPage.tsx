import { useEffect, useState } from "react";
import { OgBadge, OgButton, OgCard, OgChip, OgCopyField, OgEmptyState, OgInput, OgKbd, OgMenuItem, OgMenuSeparator, OgSelect, OgSkeleton } from "@og-ui/react";
import { Box, Key, PlugZap, Plus, Search, Server, Trash2 } from "lucide-react";
import { DatabaseChip, ProjectChip, SecretCopyBox, ServiceChip } from "@/components/EntityChips";
import { FilterSummary } from "@/components/FilterSummary";
import { ListSkeleton } from "@/components/ListSkeleton";
import { LoadError } from "@/components/LoadError";
import { MoreMenu } from "@/components/MoreMenu";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { api, fetchServerContainers, loadTopology } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { normServer } from "@/lib/graph";
import { useStreamer } from "@/lib/streamer";
import { cn, errorText } from "@/lib/utils";
import type { Container, ServerItem, ServersResp, TopologyGraph } from "@/types";

export function ServersPage({
  refreshKey,
  onAddServer,
  onRefresh,
  onToast,
}: {
  refreshKey: number;
  onAddServer: () => void;
  onRefresh: () => void;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const st = useStreamer();
  const confirmDialog = useConfirm();
  const [graph, setGraph] = useState<TopologyGraph>({ servers: [], projects: [], services: [], databases: [] });
  const [meta, setMeta] = useState<ServersResp | null>(null);
  const [ctrMap, setCtrMap] = useState<Map<string, Container[] | null>>(new Map());
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [testingId, setTestingId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const [q, setQ] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | "local" | "remote">("all");
  const [healthFilter, setHealthFilter] = useState<"all" | "online" | "unreachable">("all");

  useEffect(() => {
    const ctrl = new AbortController();
    loadTopology(["servers", "projects", "services", "databases"])
      .then(({ graph: g, serversMeta }) => {
        if (ctrl.signal.aborted) return;
        if (!serversMeta) throw new Error("The server list could not be loaded.");
        setGraph(g);
        setMeta(serversMeta);
        setErr("");
        setLoading(false);
        if (g.servers.length) {
          fetchServerContainers(g.servers, ctrl.signal).then((m) => {
            if (!ctrl.signal.aborted) setCtrMap(m);
          });
        }
      })
      .catch((ex) => {
        if (ctrl.signal.aborted) return;
        setErr(errorText(ex));
        setLoading(false);
      });
    return () => ctrl.abort();
  }, [refreshKey]);

  const testServer = async (sv: ServerItem) => {
    if (testingId) return;
    setTestingId(sv.id);
    try {
      const r = await api<{ msg: string }>("POST", `/api/servers/${sv.id}/test`);
      onToast(r.msg);
    } catch (ex) {
      onToast(errorText(ex), true);
    } finally {
      setTestingId(null);
    }
  };

  const removeServer = async (sv: ServerItem) => {
    if (removingId) return;
    const { confirmed } = await confirmDialog({
      title: `Remove server · ${sv.name}`,
      description: "Its containers keep running; Veronica just stops managing it.",
      confirmLabel: "Remove server",
      variant: "danger",
    });
    if (!confirmed) return;
    setRemovingId(sv.id);
    try {
      await api("DELETE", `/api/servers/${sv.id}`);
      onToast("Server removed");
      onRefresh();
    } catch (ex) {
      onToast(errorText(ex), true);
    } finally {
      setRemovingId(null);
    }
  };

  const needle = q.trim().toLowerCase();
  const filtered = graph.servers.filter((sv) => {
    const sid = normServer(sv.id);
    if (kindFilter === "local" && !sv.local) return false;
    if (kindFilter === "remote" && sv.local) return false;
    const ctrs = ctrMap.get(sid);
    if (healthFilter === "online" && !Array.isArray(ctrs)) return false;
    if (healthFilter === "unreachable" && ctrs !== null) return false;
    if (needle) {
      const sProjects = graph.projects.filter((p) => normServer(p.serverId) === sid).map((p) => p.name).join(" ");
      const sServices = graph.services.filter((s) => normServer(s.serverId) === sid).map((s) => s.name).join(" ");
      const sDbs = graph.databases.filter((d) => normServer(d.serverId) === sid).map((d) => d.name).join(" ");
      const hay = `${sv.name} ${sv.host} ${sv.user} ${sv.network} ${sProjects} ${sServices} ${sDbs}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });

  const hasActiveFilters = q !== "" || kindFilter !== "all" || healthFilter !== "all";

  const clearFilters = () => {
    setQ("");
    setKindFilter("all");
    setHealthFilter("all");
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Servers"
        micro="SSH DOCKER NODES"
        sub="Machines Veronica manages over SSH, linked directly to the projects, services, and databases running on each."
        actions={
          <OgButton variant="primary" shine onClick={onAddServer}>
            <Plus className="w-4 h-4" aria-hidden="true" />
            Add server
            <OgKbd className="max-sm:!hidden !bg-transparent !text-inherit">N</OgKbd>
          </OgButton>
        }
      />

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="relative flex-1 min-w-[240px] max-w-[380px]">
            <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" aria-hidden="true" />
            <OgInput
              data-page-search="true"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Filter servers… (press F)"
              aria-label="Filter servers"
              className="vero-input-icon"
            />
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <OgSelect
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value as typeof kindFilter)}
              className="w-auto text-xs"
              aria-label="Filter by kind of server"
            >
              <option value="all">Kind: any</option>
              <option value="local">Kind: this server</option>
              <option value="remote">Kind: over SSH</option>
            </OgSelect>
            <OgSelect
              value={healthFilter}
              onChange={(e) => setHealthFilter(e.target.value as typeof healthFilter)}
              className="w-auto text-xs"
              aria-label="Filter by status"
            >
              <option value="all">Status: any</option>
              <option value="online">Status: online</option>
              <option value="unreachable">Status: unreachable</option>
            </OgSelect>
          </div>
        </div>

        <FilterSummary
          shown={filtered.length}
          total={graph.servers.length}
          label="servers"
          hasActiveFilters={hasActiveFilters}
          onReset={clearFilters}
        />

        {err && <LoadError title="Could not load the servers" error={err} onRetry={onRefresh} />}

        {loading ? (
          <ListSkeleton cards={3} />
        ) : graph.servers.length === 0 ? (
          !err && <OgEmptyState
            title="No servers yet"
            description="Add a server you can reach over SSH, and Veronica can run containers on it."
            actions={<OgButton size="sm" onClick={onAddServer}>Add server</OgButton>}
          />
        ) : filtered.length === 0 ? (
          <OgEmptyState
            title="No servers match"
            description="Nothing fits the filters you picked."
            actions={<OgButton size="sm" onClick={clearFilters}>Clear filters</OgButton>}
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filtered.map((sv) => {
              const sid = normServer(sv.id);
              const sProjects = graph.projects.filter((p) => normServer(p.serverId) === sid);
              const sServices = graph.services.filter((s) => normServer(s.serverId) === sid);
              const sDbs = graph.databases.filter((d) => normServer(d.serverId) === sid);
              const ctrs = ctrMap.get(sid);
              const upCount = Array.isArray(ctrs) ? ctrs.filter((c) => c.state === "running").length : null;
              const totalCount = Array.isArray(ctrs) ? ctrs.length : null;
              const totalConnected = sProjects.length + sServices.length + sDbs.length;
              const fp = sv.fingerprints?.[0];

              return (
                <OgCard
                  key={sv.id}
                  footer={
                    <div className="og-card__footer--divided flex items-center gap-2">
                      <a href={`#/containers/${sid}`} className="og-button og-button--sm">
                        <Box className="w-3 h-3" aria-hidden="true" />
                        Containers
                      </a>
                      {!sv.local && (
                        <MoreMenu label={`More actions for ${sv.name}`} size="sm">
                          <OgMenuItem onClick={() => testServer(sv)} disabled={!!testingId}>
                            <PlugZap className="w-4 h-4" aria-hidden="true" />
                            {testingId === sv.id ? "Testing…" : "Test connection"}
                          </OgMenuItem>
                          <OgMenuSeparator />
                          <OgMenuItem danger disabled={!!removingId} onClick={() => removeServer(sv)}>
                            <Trash2 className="w-4 h-4" aria-hidden="true" />
                            Remove…
                          </OgMenuItem>
                        </MoreMenu>
                      )}
                    </div>
                  }
                >
                  <div className="flex flex-col gap-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={cn(
                            "w-9 h-9 rounded-xl border flex items-center justify-center shrink-0",
                            sv.local
                              ? "border-[color-mix(in_oklab,var(--og-color-accent)_40%,transparent)] bg-[color-mix(in_oklab,var(--og-color-accent)_12%,transparent)] text-primary"
                              : "border-[var(--og-surface-inset-border)] bg-[var(--og-surface-inset-fill)] text-arc"
                          )}
                        >
                          <Server className="w-5 h-5" aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <strong className="text-base">{sv.local ? "local" : sv.name}</strong>
                            {sv.local && <OgBadge variant={6}>control host</OgBadge>}
                          </div>
                          <div className="font-mono text-xs text-muted break-words">
                            {sv.local
                              ? "this server · Veronica runs here"
                              : `${st.user(sv.user)}@${st.host(sv.host)}:${sv.port}`}
                          </div>
                        </div>
                      </div>
                      {totalCount !== null ? (
                        <OgChip href={`#/containers/${sid}`} variant="success" dot className="font-mono">
                          {`${upCount}/${totalCount} up`}
                        </OgChip>
                      ) : ctrs === null ? (
                        <OgChip href={`#/containers/${sid}`} variant="danger" dot className="font-mono">
                          unreachable
                        </OgChip>
                      ) : (
                        <OgSkeleton className="w-16 h-6 rounded-full" />
                      )}
                    </div>

                    <div className="og-surface og-surface--inset grid grid-cols-1 sm:grid-cols-2 gap-3 !rounded-[var(--og-radius-md)] px-3 py-3 text-xs">
                      <div className="min-w-0 flex flex-col gap-1">
                        <span className="text-xs text-muted block">Default network</span>
                        <span className="font-mono text-muted-fg truncate block">{sv.network || "default"}</span>
                      </div>
                      <div className="min-w-0 flex flex-col gap-1">
                        <span className="text-xs text-muted block">Host key</span>
                        {sv.local ? (
                          <span className="font-mono text-muted-fg block">Local socket</span>
                        ) : fp ? (
                          <div title={st.enabled ? undefined : fp}>
                            <OgCopyField
                              value={fp}
                              secret={st.enabled}
                              onCopy={() => onToast("Host key fingerprint copied")}
                              className="!min-h-7 !py-1 !pl-3 !pr-1"
                            />
                          </div>
                        ) : (
                          <span className="font-mono text-muted-fg block">Pinned</span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-col gap-2">
                      <span className="text-xs text-muted block">
                        Runs here ({totalConnected})
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {totalConnected ? (
                          <>
                            {sProjects.map((p) => <ProjectChip key={p.id} project={p} />)}
                            {sServices.map((s) => <ServiceChip key={s.id} service={s} />)}
                            {sDbs.map((d) => <DatabaseChip key={d.id} db={d} />)}
                          </>
                        ) : (
                          <span className="text-xs text-muted">No projects, services or databases yet</span>
                        )}
                      </div>
                    </div>
                  </div>
                </OgCard>
              );
            })}
          </div>
        )}
      </section>

      {meta && (
        <section className="flex flex-col gap-3">
          <SectionTitle icon={<Key className="w-3.5 h-3.5 text-gold" />}>Veronica's SSH key</SectionTitle>
          <OgCard>
            <p className="text-xs text-muted">
              Authorize this key on each server you add (as the user Veronica will log in as; that user must be in the{" "}
              <span className="font-mono">docker</span> group).
            </p>
            <SecretCopyBox value={meta.publicKey} onCopied={() => onToast("Public key copied")} />
            <div className="flex flex-col gap-1">
              <p className="text-xs text-muted">Run on the server:</p>
              <SecretCopyBox value={meta.authorize} onCopied={() => onToast("Command copied")} />
            </div>
          </OgCard>
        </section>
      )}
    </div>
  );
}
