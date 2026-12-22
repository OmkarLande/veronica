import { useEffect, useState } from "react";
import { OgBadge, OgButton, OgCard, OgChip, OgCopyField, OgEmptyState, OgInput, OgKbd, OgSegmented, OgSkeleton } from "@og-ui/react";
import { Box, Key, Plus, Search, Server, Trash2 } from "lucide-react";
import { DatabaseChip, ProjectChip, SecretCopyBox, ServiceChip } from "@/components/EntityChips";
import { FilterSummary } from "@/components/FilterSummary";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { api, fetchServerContainers, loadTopology } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { normServer } from "@/lib/graph";
import { useStreamer } from "@/lib/streamer";
import { cn } from "@/lib/utils";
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
  const [testingId, setTestingId] = useState<string | null>(null);

  const [q, setQ] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | "local" | "remote">("all");
  const [healthFilter, setHealthFilter] = useState<"all" | "online" | "unreachable">("all");

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    loadTopology(ctrl.signal)
      .then(({ graph: g, serversMeta }) => {
        if (ctrl.signal.aborted) return;
        setGraph(g);
        setMeta(serversMeta);
        setLoading(false);
        if (g.servers.length) {
          fetchServerContainers(g.servers, ctrl.signal).then((m) => {
            if (!ctrl.signal.aborted) setCtrMap(m);
          });
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [refreshKey]);

  const testServer = async (sv: ServerItem) => {
    setTestingId(sv.id);
    try {
      const r = await api<{ msg: string }>("POST", `/api/servers/${sv.id}/test`);
      onToast(r.msg);
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    } finally {
      setTestingId(null);
    }
  };

  const removeServer = async (sv: ServerItem) => {
    const { confirmed } = await confirmDialog({
      title: `Remove server · ${sv.name}`,
      description: "Its containers keep running; Veronica just stops managing it.",
      confirmLabel: "Remove server",
      variant: "danger",
    });
    if (!confirmed) return;
    try {
      await api("DELETE", `/api/servers/${sv.id}`);
      onToast("Server removed");
      onRefresh();
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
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
            <OgKbd>N</OgKbd>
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
              placeholder="Filter name, host, network, or connected app… (Press F)"
              aria-label="Filter servers"
              className="vero-input-icon"
            />
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <OgSegmented
              label="Filter by node kind"
              size="sm"
              value={kindFilter}
              onValueChange={setKindFilter}
              options={[
                { value: "all", label: "All nodes", count: graph.servers.length },
                { value: "local", label: "Local" },
                { value: "remote", label: "Remote SSH" },
              ]}
            />
            <OgSegmented
              label="Filter by node health"
              size="sm"
              value={healthFilter}
              onValueChange={setHealthFilter}
              options={[
                { value: "all", label: "Any status" },
                { value: "online", label: "Online" },
                { value: "unreachable", label: "Unreachable" },
              ]}
            />
          </div>
        </div>

        <FilterSummary
          shown={filtered.length}
          total={graph.servers.length}
          label="servers"
          hasActiveFilters={hasActiveFilters}
          onReset={() => {
            setQ("");
            setKindFilter("all");
            setHealthFilter("all");
          }}
        />

        {loading ? (
          <PageSkeleton cards={2} />
        ) : filtered.length === 0 ? (
          <OgEmptyState
            title="No matching servers"
            description="Clear your filters or add a new SSH Docker host."
            actions={<OgButton size="sm" variant="primary" onClick={onAddServer}>Add server</OgButton>}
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
                        Containers →
                      </a>
                      {!sv.local && (
                        <div className="flex items-center gap-2">
                          <OgButton size="sm" onClick={() => testServer(sv)} disabled={testingId === sv.id}>
                            {testingId === sv.id ? "Testing…" : "Test SSH"}
                          </OgButton>
                          <OgButton size="sm" icon variant="danger" onClick={() => removeServer(sv)} title="Remove server" aria-label={`Remove ${sv.name}`}>
                            <Trash2 className="w-3 h-3" aria-hidden="true" />
                          </OgButton>
                        </div>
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
                            <strong className="text-[15.5px]">{sv.local ? "local" : sv.name}</strong>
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
                        <span className="text-xs text-muted block">Default Network</span>
                        <span className="font-mono text-muted-fg truncate block">{sv.network || "default"}</span>
                      </div>
                      <div className="min-w-0 flex flex-col gap-1">
                        <span className="text-xs text-muted block">Host Key</span>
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

                    <div className="space-y-2">
                      <span className="text-xs uppercase tracking-wider text-muted block">
                        Connected Resources ({totalConnected})
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {totalConnected ? (
                          <>
                            {sProjects.map((p) => <ProjectChip key={p.id} project={p} />)}
                            {sServices.map((s) => <ServiceChip key={s.id} service={s} />)}
                            {sDbs.map((d) => <DatabaseChip key={d.id} db={d} />)}
                          </>
                        ) : (
                          <span className="text-xs text-muted">No projects, services, or databases assigned</span>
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
