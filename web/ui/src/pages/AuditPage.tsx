import { useEffect, useRef, useState } from "react";
import { OgAlert, OgBadge, OgButton, OgEmptyState, OgInput, OgSegmented, OgSelect, OgTable, type OgBadgeProps } from "@og-ui/react";
import { Search } from "lucide-react";
import { DatabaseChip, ProjectChip, ServerChip, ServiceChip } from "@/components/EntityChips";
import { FilterSummary } from "@/components/FilterSummary";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { api, loadTopology } from "@/lib/api";
import { useStreamer } from "@/lib/streamer";
import { ago, errorText } from "@/lib/utils";
import type { AuditEntry, TopologyGraph } from "@/types";

const CATEGORIES = [
  ["project", "Projects"],
  ["container", "Containers"],
  ["service", "Services"],
  ["db", "Databases"],
  ["server", "Servers"],
  ["login", "Sign-ins"],
];

/** One page of the log, newest first. `next` is empty on the last page, and always on servers without paging. */
async function loadAudit(before: string, signal?: AbortSignal): Promise<{ entries: AuditEntry[]; next: string }> {
  const path = before ? `/api/audit?before=${encodeURIComponent(before)}` : "/api/audit";
  // api() returns only the body, and the cursor is a header.
  const res = await fetch(path, { headers: { "X-Veronica": "1" }, credentials: "same-origin", signal });
  if (res.status === 401) await api("GET", path, undefined, signal); // it knows what to do when a session ended
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new Error((body as { error?: string } | null)?.error || res.statusText || `Error ${res.status}`);
  return { entries: Array.isArray(body) ? body : [], next: res.headers.get("X-Next-Cursor") ?? "" };
}

export function AuditPage({ refreshKey }: { refreshKey: number }) {
  const st = useStreamer();
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [next, setNext] = useState("");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const page = useRef(0); // goes up on every first page, so a late older page isn't added to a newer list
  const olderCtrl = useRef<AbortController | null>(null);
  const [graph, setGraph] = useState<TopologyGraph>({ servers: [], projects: [], services: [], databases: [] });
  const [retry, setRetry] = useState(0);
  const [err, setErr] = useState("");
  const [olderErr, setOlderErr] = useState("");

  const [q, setQ] = useState("");
  const [cat, setCat] = useState("all");
  const [actorFilter, setActorFilter] = useState<"all" | "human" | "mcp" | "system">("all");
  const [outcomeFilter, setOutcomeFilter] = useState<"all" | "alerts">("all");

  useEffect(() => {
    const ctrl = new AbortController();
    olderCtrl.current?.abort();
    setLoadingOlder(false);
    Promise.all([
      loadAudit("", ctrl.signal),
      loadTopology(ctrl.signal).catch(() => ({
        graph: { servers: [], projects: [], services: [], databases: [] } as TopologyGraph,
      })),
    ])
      .then(([first, t]) => {
        if (ctrl.signal.aborted) return;
        page.current++;
        setEntries(first.entries);
        setNext(first.next);
        setGraph(t.graph);
        setErr("");
        setOlderErr("");
      })
      .catch((ex) => {
        if (!ctrl.signal.aborted) setErr(errorText(ex));
      });
    return () => {
      ctrl.abort();
      olderCtrl.current?.abort();
    };
  }, [refreshKey, retry]);

  const loadOlder = async () => {
    if (loadingOlder || !next) return;
    const from = page.current;
    const { signal } = (olderCtrl.current = new AbortController());
    setLoadingOlder(true);
    try {
      const older = await loadAudit(next, signal);
      if (signal.aborted || page.current !== from) return;
      setEntries((es) => [...(es ?? []), ...older.entries]);
      setNext(older.next);
      setOlderErr("");
    } catch (ex) {
      if (!signal.aborted && page.current === from) setOlderErr(errorText(ex));
    } finally {
      if (!signal.aborted) setLoadingOlder(false);
    }
  };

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
  const all = entries ?? [];
  const filtered = all.filter((e) => {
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
  const reset = () => {
    setQ("");
    setCat("all");
    setActorFilter("all");
    setOutcomeFilter("all");
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Audit log"
        micro="SECURITY TRAIL"
        sub="Who did what, and when: people, connected AI apps and Veronica itself."
      />

      <section className="flex flex-col gap-3">
        {entries && all.length > 0 && (
          <>
            <div className="flex items-center gap-2 flex-wrap">
              <div className="relative flex-1 min-w-[220px] max-w-[380px]">
                <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
                <OgInput
                  data-page-search="true"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search user, action, target or IP (F)"
                  aria-label="Search the loaded events"
                  className="vero-input-icon"
                />
              </div>
              <OgSegmented
                label="Filter by outcome"
                size="sm"
                value={outcomeFilter}
                onValueChange={setOutcomeFilter}
                options={[
                  { value: "all", label: "All events" },
                  { value: "alerts", label: "Failed or destructive", count: all.filter((e) => isAlertAction(e.action)).length },
                ]}
              />
              <OgSelect value={actorFilter} onChange={(e) => setActorFilter(e.target.value as typeof actorFilter)} className="og-select--sm w-auto" aria-label="Filter by who did it">
                <option value="all">Anyone</option>
                <option value="human">People</option>
                <option value="mcp">AI apps (MCP)</option>
                <option value="system">Veronica itself</option>
              </OgSelect>
              <OgSelect value={cat} onChange={(e) => setCat(e.target.value)} className="og-select--sm w-auto" aria-label="Filter by category">
                <option value="all">Any category</option>
                {CATEGORIES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </OgSelect>
            </div>
            <FilterSummary
              shown={filtered.length}
              total={all.length}
              label={next ? "loaded events. Search and filters cover only these." : "events"}
              hasActiveFilters={hasActiveFilters}
              onReset={reset}
            />
          </>
        )}

        {entries && (err || olderErr) && (
          <OgAlert variant="danger" role="alert" title={err ? "Couldn't refresh the log" : "Couldn't load more of the log"}>
            {err || olderErr}
          </OgAlert>
        )}

        {!entries ? (
          err ? (
            <OgEmptyState
              title="Couldn't load the audit log"
              description={err}
              actions={<OgButton variant="primary" onClick={() => { setErr(""); setRetry((n) => n + 1); }}>Try again</OgButton>}
            />
          ) : (
            <PageSkeleton rows={8} header={false} />
          )
        ) : all.length === 0 ? (
          <OgEmptyState title="Nothing recorded yet" description="Sign-ins, deploys and changes to your servers show up here as they happen." />
        ) : filtered.length === 0 ? (
          <OgEmptyState
            title="No loaded events match"
            description={next ? "Clear the filters, or load older events below." : "Try another search or category."}
            actions={<OgButton onClick={reset}>Clear filters</OgButton>}
          />
        ) : (
          <OgTable>
            <thead>
              <tr>
                <th className="hidden md:table-cell">When</th>
                <th className="hidden md:table-cell">User</th>
                <th className="hidden md:table-cell">IP</th>
                <th>Action</th>
                <th>Target</th>
                <th className="hidden md:table-cell">Detail</th>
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
                    <td className="hidden md:table-cell whitespace-nowrap align-middle" title={e.time}>{ago(e.time)}</td>
                    <td className="hidden md:table-cell whitespace-nowrap align-middle">
                      {user.startsWith("mcp:") ? (
                        <OgBadge variant="warning">{st.user(user)}</OgBadge>
                      ) : (
                        <span className="inline-flex items-center gap-2">
                          <strong>{st.user(user) || "—"}</strong>
                          {e.client && <OgBadge variant="warning">via {e.client}</OgBadge>}
                        </span>
                      )}
                    </td>
                    <td className="hidden md:table-cell font-mono text-xs text-muted whitespace-nowrap align-middle">{ip ? st.ip(ip) : "—"}</td>
                    <td className="align-middle whitespace-normal!">
                      <OgBadge variant={actionVariant(action)}>{action || "—"}</OgBadge>
                      <div className="md:hidden text-xs text-muted break-words">
                        {[st.user(user), e.client && `via ${e.client}`, ago(e.time), ip && st.ip(ip)].filter(Boolean).join(" · ")}
                      </div>
                    </td>
                    <td className="align-middle whitespace-normal! break-words">
                      {renderTarget(e)}
                      {detail && <div className="md:hidden text-xs text-muted break-words">{maskDetail ? "redacted" : detail}</div>}
                    </td>
                    <td className="hidden md:table-cell text-muted text-xs align-middle whitespace-normal!">{maskDetail ? "redacted" : detail || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </OgTable>
        )}

        {next && (
          <OgButton className="self-center" loading={loadingOlder} onClick={() => void loadOlder()}>
            Load older
          </OgButton>
        )}
      </section>
    </div>
  );
}
