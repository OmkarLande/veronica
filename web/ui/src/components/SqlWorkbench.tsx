import { useCallback, useEffect, useRef, useState } from "react";
import { History, KeyRound, Play, RefreshCw } from "lucide-react";
import { OgBadge, OgButton, OgEmptyState, OgInput, OgSwitch, OgTable } from "@og-ui/react";
import { StatusDot } from "@/components/EntityChips";
import { ListSkeleton } from "@/components/ListSkeleton";
import { LoadError } from "@/components/LoadError";
import { isDangerous } from "@/components/queryText";
import { ResultGrid } from "@/components/ResultGrid";
import { SidePanel } from "@/components/SidePanel";
import { can } from "@/lib/access";
import { api } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { ago, cn, errorText, fmtBytes, storage } from "@/lib/utils";
import type { Backup, DBConn, QueryError, QueryResponse, QueryResultSet, SchemaTable } from "@/types";

interface VeroEditorHandle {
  getValue: () => string;
  setValue: (v: string) => void;
  insert: (text: string) => void;
  focus: () => void;
  setSchema: (tables: SchemaTable[]) => void;
  markError: (line: number, fromOffset: number) => void;
  runCurrent: () => void;
  runAll: () => void;
  destroy?: () => void;
}

declare global {
  interface Window {
    VeroEditor?: {
      create: (
        parent: HTMLElement,
        opts: {
          dialect: string;
          value: string;
          placeholder: string;
          onRun: (target: { text: string; from: number; to: number }) => void;
          onChange: (text: string) => void;
        }
      ) => VeroEditorHandle;
      split: (text: string, dialect: string) => Array<{ from: number; to: number }>;
    };
  }
}

interface HistEntry {
  sql: string;
  at: number;
  ok: boolean;
  ms: number;
}

function loadEditorLib(): Promise<void> {
  if (window.VeroEditor) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "/vendor/editor.js";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Could not load SQL editor"));
    document.head.appendChild(s);
  });
}

export function SqlWorkbench({
  db,
  backupsTrigger,
  onToast,
}: {
  db: DBConn;
  backupsTrigger: number;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const confirmDialog = useConfirm();
  const editorMountRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<VeroEditorHandle | null>(null);

  const [schema, setSchema] = useState<SchemaTable[]>([]);
  const [schemaErr, setSchemaErr] = useState("");
  const [schemaLoading, setSchemaLoading] = useState(true);
  const [schemaFilter, setSchemaFilter] = useState("");

  const [allowWrite, setAllowWrite] = useState(false);
  const [running, setRunning] = useState(false);
  const [runningSql, setRunningSql] = useState("");
  const [results, setResults] = useState<QueryResultSet[]>([]);
  const [notices, setNotices] = useState<string[]>([]);
  const [queryErr, setQueryErr] = useState<QueryError | null>(null);
  const [totalMs, setTotalMs] = useState(0);
  const [activeTab, setActiveTab] = useState(0);

  const [histOpen, setHistOpen] = useState(false);
  const [runId, setRunId] = useState(0);
  const [backups, setBackups] = useState<Backup[] | null>(null);
  const [backupsErr, setBackupsErr] = useState("");
  const [backupsRetry, setBackupsRetry] = useState(0);

  const allowWriteRef = useRef(false);
  allowWriteRef.current = allowWrite;
  const runningRef = useRef(false);
  const schemaCtrlRef = useRef<AbortController | null>(null);

  const loadSchema = useCallback(async () => {
    schemaCtrlRef.current?.abort();
    const ctrl = new AbortController();
    schemaCtrlRef.current = ctrl;
    setSchemaLoading(true);
    setSchemaErr("");
    try {
      const r = await api<{ ok: boolean; tables?: SchemaTable[]; error?: { message: string } }>(
        "GET",
        `/api/databases/${db.id}/schema`,
        undefined,
        ctrl.signal
      );
      if (ctrl.signal.aborted) return;
      if (!r.ok) throw new Error(r.error?.message || "Failed to load schema");
      const tables = r.tables || [];
      setSchema(tables);
      editorRef.current?.setSchema(tables);
    } catch (err) {
      if (!ctrl.signal.aborted) setSchemaErr(errorText(err));
    } finally {
      if (schemaCtrlRef.current === ctrl) setSchemaLoading(false);
    }
  }, [db.id]);

  const runSQL = useCallback(
    async (target: { text: string; from: number; to: number }) => {
      if (runningRef.current) return; // the editor's run shortcut works while the button is busy
      const write = allowWriteRef.current && !db.readOnly;
      if (write && window.VeroEditor) {
        const risky = window.VeroEditor.split(target.text, db.kind)
          .map((p) => target.text.slice(p.from, p.to))
          .filter((s) => isDangerous(s, db.kind));
        if (risky.length) {
          const { confirmed } = await confirmDialog({
            title: "Run destructive SQL?",
            description: "These statements can modify or destroy data.",
            details: (
              <pre className="og-surface og-surface--inset m-0 max-h-44 overflow-auto rounded-lg border border-bad/30 p-3 font-mono text-xs whitespace-pre-wrap text-foreground">
                {risky.map((s) => `• ${s.slice(0, 140)}`).join("\n")}
              </pre>
            ),
            confirmLabel: "Run statements",
            variant: "danger",
          });
          if (!confirmed) return;
        }
      }

      runningRef.current = true;
      setRunning(true);
      setRunningSql(target.text);
      const t0 = performance.now();
      let res: QueryResponse;
      try {
        res = await api<QueryResponse>("POST", `/api/databases/${db.id}/query`, { sql: target.text, write });
      } catch (err) {
        res = { ok: false, results: [], error: { message: errorText(err) } };
      } finally {
        runningRef.current = false;
        setRunning(false);
      }

      const elapsed = Math.round(performance.now() - t0);
      const list = res.results || [];
      setResults(list);
      setNotices(res.notices || []);
      setQueryErr(res.ok ? null : res.error || { message: "Query failed" });
      setTotalMs(elapsed);

      let nextTab = res.ok ? Math.max(0, list.length - 1) : list.length;
      if (res.ok) {
        for (let i = list.length - 1; i >= 0; i--) {
          if (list[i].kind === "rows") {
            nextTab = i;
            break;
          }
        }
      }
      setActiveTab(nextTab);

      if (!res.ok && res.error?.line && editorRef.current) {
        editorRef.current.markError(res.error.line, target.from);
      }

      const hist = storage.get<HistEntry[]>(`vero.hist.${db.id}`, []);
      hist.unshift({ sql: target.text, at: Date.now(), ok: !!res.ok, ms: elapsed });
      storage.set(
        `vero.hist.${db.id}`,
        hist.filter((h, i) => i === 0 || h.sql !== hist[0].sql).slice(0, 50)
      );
      setRunId((n) => n + 1);

      if (/^\s*(CREATE|ALTER|DROP|RENAME)\b/im.test(target.text) && res.ok) {
        loadSchema();
      }
    },
    [db.id, db.kind, db.readOnly, loadSchema]
  );

  const runSqlRef = useRef(runSQL);
  runSqlRef.current = runSQL;

  useEffect(() => {
    let cancelled = false;
    loadEditorLib()
      .then(() => {
        if (cancelled || !editorMountRef.current || !window.VeroEditor) return;
        editorMountRef.current.innerHTML = "";
        const handle = window.VeroEditor.create(editorMountRef.current, {
          dialect: db.kind,
          value: storage.get<string>(`vero.draft.${db.id}`, ""),
          placeholder: db.kind === "mysql" ? "SELECT * FROM users LIMIT 50;" : "SELECT * FROM public.users LIMIT 50;",
          onRun: (target) => runSqlRef.current(target),
          onChange: (text) => storage.set(`vero.draft.${db.id}`, text),
        });
        editorRef.current = handle;
        handle.focus();
        loadSchema();
      })
      .catch((err) => onToast(err.message, true));

    return () => {
      cancelled = true;
      schemaCtrlRef.current?.abort();
      editorRef.current?.destroy?.();
      editorRef.current = null;
    };
  }, [db.id, db.kind, loadSchema, onToast]);

  useEffect(() => {
    let timer: number | undefined;
    let cancelled = false;
    const poll = async () => {
      try {
        const list = await api<Backup[]>("GET", `/api/databases/${db.id}/backups`);
        if (cancelled) return;
        setBackups(list);
        setBackupsErr("");
        if (list.some((b) => b.status === "running")) {
          timer = window.setTimeout(poll, 3000);
        }
      } catch (err) {
        if (!cancelled) setBackupsErr(errorText(err));
      }
    };
    poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [db.id, backupsTrigger, backupsRetry]);

  const tableRef = (t: SchemaTable) => {
    if (db.kind === "mysql") return "`" + t.name.replace(/`/g, "``") + "`";
    const q = (s: string) => (/^[a-z_][a-z0-9_]*$/.test(s) ? s : `"${s.replace(/"/g, '""')}"`);
    return t.schema === "public" ? q(t.name) : `${q(t.schema)}.${q(t.name)}`;
  };

  const quickSelectTable = (t: SchemaTable) => {
    if (!editorRef.current || runningRef.current) return;
    const q = `SELECT * FROM ${tableRef(t)} LIMIT 100;`;
    const cur = editorRef.current.getValue();
    const next = cur.trim() ? `${cur.replace(/\s+$/, "")}\n\n${q}` : q;
    editorRef.current.setValue(next);
    const start = next.length - q.length;
    runSQL({ text: q, from: start, to: next.length });
  };

  const filteredTables = schema.filter((t) => {
    const f = schemaFilter.trim().toLowerCase();
    return !f || t.name.toLowerCase().includes(f) || t.columns.some((c) => c.name.toLowerCase().includes(f));
  });
  const multiSchema = new Set(schema.map((t) => t.schema)).size > 1;

  const activeResult = activeTab >= 0 && activeTab < results.length ? results[activeTab] : null;

  const hist = storage.get<HistEntry[]>(`vero.hist.${db.id}`, []);

  return (
    <>
      <div className="grid grid-cols-1 lg:grid-cols-[270px_minmax(0,1fr)] gap-4 items-stretch">
        <aside className="og-surface overflow-hidden flex flex-col min-h-0 h-[280px] lg:h-0 lg:min-h-full">
          <div className="flex items-center gap-2 px-4 py-3 border-b border-border bg-card-2/40">
            <OgInput
              type="search"
              value={schemaFilter}
              onChange={(e) => setSchemaFilter(e.target.value)}
              placeholder="Filter tables & columns"
              aria-label="Filter tables and columns"
              className="og-input--sm w-full"
            />
            <OgButton
              icon
              size="sm"
              variant="ghost"
              onClick={loadSchema}
              title="Refresh schema"
              aria-label="Refresh schema"
              className="shrink-0"
            >
              <RefreshCw className={cn("w-3.5 h-3.5", schemaLoading && "animate-spin")} aria-hidden="true" />
            </OgButton>
          </div>

          <div className="overflow-y-auto flex-1 text-xs py-2">
            {schemaLoading && !schema.length ? (
              <div className="p-3 text-muted">Loading schema… The first time can take about a minute.</div>
            ) : schemaErr ? (
              <div role="alert" className="flex flex-col items-start gap-3 p-3 text-bad">
                <span className="break-words max-w-full">Could not load the tables: {schemaErr}</span>
                <OgButton size="sm" onClick={loadSchema}>Retry</OgButton>
              </div>
            ) : !schema.length ? (
              <div className="p-3 text-muted">No tables yet. Create one with a query and it shows up here.</div>
            ) : !filteredTables.length ? (
              <div className="flex flex-col items-start gap-3 p-3 text-muted">
                No table or column matches.
                <OgButton size="sm" onClick={() => setSchemaFilter("")}>Clear filter</OgButton>
              </div>
            ) : (
              filteredTables.map((t) => {
                const f = schemaFilter.trim().toLowerCase();
                const autoOpen = !!f && t.columns.some((c) => c.name.toLowerCase().includes(f));
                return (
                  <details key={`${t.schema}.${t.name}`} open={autoOpen} className="group">
                    <summary className="flex items-center gap-2 px-4 py-2 cursor-pointer select-none hover:bg-card-2/60 list-none">
                      <span className="text-xs text-muted w-2.5 group-open:hidden">▸</span>
                      <span className="text-xs text-muted w-2.5 hidden group-open:inline">▾</span>
                      <span className="text-arc">{t.kind === "view" ? "◫" : "▦"}</span>
                      <span className="flex-1 font-mono truncate">
                        {multiSchema && <span className="text-muted">{t.schema}.</span>}
                        {t.name}
                      </span>
                      {t.rowEstimate != null && (
                        <span className="text-xs text-muted">~{t.rowEstimate.toLocaleString()}</span>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          quickSelectTable(t);
                        }}
                        title="SELECT * … LIMIT 100"
                        aria-label={`Preview the first 100 rows of ${t.name}`}
                        className="grid place-items-center w-6 h-6 pointer-coarse:w-11 pointer-coarse:h-11 shrink-0 rounded border border-border bg-card-2 text-muted hover:text-foreground hover:border-arc cursor-pointer"
                      >
                        <Play className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </summary>
                    {t.columns.map((c) => (
                      <button
                        type="button"
                        key={c.name}
                        onClick={() => editorRef.current?.insert(c.name)}
                        title="Insert column name"
                        className="flex w-full items-center justify-between gap-2 text-left pointer-coarse:min-h-11 pl-8 pr-4 py-1 font-mono text-xs cursor-pointer hover:bg-card-2/60 hover:text-arc"
                      >
                        <span className="truncate">
                          {c.pk && <><KeyRound className="inline w-3 h-3 text-gold" role="img" aria-label="Primary key" />{" "}</>}
                          {c.name}
                        </span>
                        <span className="text-xs text-muted truncate max-w-[50%]">
                          {c.type}
                          {c.nullable ? "" : " ·nn"}
                        </span>
                      </button>
                    ))}
                  </details>
                );
              })
            )}
          </div>
        </aside>

        <section className="og-surface overflow-hidden flex flex-col min-w-0 lg:min-h-[560px]">
          <div className="flex items-center gap-3 border-b border-border bg-card-2/40 px-4 py-3 flex-wrap">
            <OgButton size="sm" variant="primary" loading={running} onClick={() => editorRef.current?.runCurrent()}>
              Run
            </OgButton>
            <OgButton size="sm" disabled={running} onClick={() => editorRef.current?.runAll()}>
              Run all
            </OgButton>
            {db.readOnly || !can("db.write", db.id) ? (
              <OgBadge>read-only</OgBadge>
            ) : (
              <OgSwitch
                checked={allowWrite}
                onChange={(e) => setAllowWrite(e.target.checked)}
                label="Allow writes"
              />
            )}
            <span className="flex-1" />
            <OgButton size="sm" variant="ghost" onClick={() => setHistOpen(true)}>
              <History className="w-3.5 h-3.5" aria-hidden="true" />
              History
            </OgButton>
            <span className="hidden xl:inline text-xs text-muted">
              Ctrl+Enter run · Ctrl+Shift+Enter run all · Ctrl+Space complete
            </span>
          </div>

          <div ref={editorMountRef} className="wb-editor h-[260px] min-h-[140px] resize-y overflow-hidden border-b border-border bg-card-2/70" />

          <div className={cn("min-h-[160px] flex flex-col", running && "opacity-60")} aria-busy={running}>
            {running && !results.length && !queryErr && !notices.length ? (
              <div className="p-4 flex items-center gap-3">
                <StatusDot state="running" pulse />
                <span className="text-muted font-mono text-xs truncate">{runningSql.slice(0, 90)}</span>
              </div>
            ) : !results.length && !queryErr && !notices.length ? (
              <OgEmptyState compact title="Ready for queries" description="Run a query to see results here." />
            ) : (
              <>
                <div className="flex items-center gap-1 border-b border-border bg-card-2/35 px-4 overflow-x-auto">
                  {results.map((r, i) => {
                    const lbl =
                      r.kind === "rows"
                        ? `${r.rowCount.toLocaleString()} row${r.rowCount === 1 ? "" : "s"}`
                        : `${r.command}${r.affected != null ? ` · ${r.affected} affected` : ""}`;
                    return (
                      <button
                        key={i}
                        type="button"
                        aria-pressed={activeTab === i}
                        onClick={() => setActiveTab(i)}
                        title={r.sql}
                        className={cn(
                          "inline-flex items-center gap-2 px-3 py-2 pointer-coarse:min-h-11 text-xs border-b-2 -outline-offset-2 whitespace-nowrap cursor-pointer",
                          activeTab === i
                            ? "border-arc text-foreground"
                            : "border-transparent text-muted hover:text-foreground"
                        )}
                      >
                        <span className="inline-block min-w-[18px] px-1 rounded bg-card-2 text-xs text-center">
                          {i + 1}
                        </span>
                        {lbl}
                        <span className="text-muted"> · {r.ms} ms</span>
                      </button>
                    );
                  })}
                  {queryErr && (
                    <button
                      type="button"
                      aria-pressed={activeTab === results.length}
                      onClick={() => setActiveTab(results.length)}
                      className={cn(
                        "px-3 py-2 pointer-coarse:min-h-11 text-xs border-b-2 -outline-offset-2 whitespace-nowrap cursor-pointer text-bad",
                        activeTab === results.length ? "border-bad" : "border-transparent"
                      )}
                    >
                      ✖ Error
                    </button>
                  )}
                  {notices.length > 0 && (
                    <button
                      type="button"
                      aria-pressed={activeTab === -1}
                      onClick={() => setActiveTab(-1)}
                      className={cn(
                        "inline-flex items-center gap-2 px-3 py-2 pointer-coarse:min-h-11 text-xs border-b-2 -outline-offset-2 whitespace-nowrap cursor-pointer",
                        activeTab === -1 ? "border-arc text-foreground" : "border-transparent text-muted"
                      )}
                    >
                      Messages ({notices.length})
                    </button>
                  )}
                  <span className="flex-1" />
                  <span className="text-xs text-muted pr-2 whitespace-nowrap">total {totalMs} ms</span>
                </div>

                {activeTab === -1 ? (
                  <div className="bg-card-2 p-3 font-mono text-xs whitespace-pre-wrap text-foreground">
                    {notices.join("\n")}
                  </div>
                ) : queryErr && activeTab === results.length ? (
                  <div className="p-4 flex flex-col gap-2">
                    <div className="text-bad font-semibold">
                      {queryErr.statement != null ? `Statement ${queryErr.statement + 1}` : "Error"}
                      {queryErr.line ? ` · line ${queryErr.line}${queryErr.column ? `, col ${queryErr.column}` : ""}` : ""}
                      {queryErr.code ? ` · ${queryErr.code}` : ""}
                    </div>
                    <div className="font-mono text-sm whitespace-pre-wrap">{queryErr.message}</div>
                    {queryErr.detail && <div className="text-xs text-muted"><b>Detail:</b> {queryErr.detail}</div>}
                    {queryErr.hint && <div className="text-xs text-gold"><b>Hint:</b> {queryErr.hint}</div>}
                    {queryErr.sql && (
                      <pre className="og-surface og-surface--inset border border-border rounded-lg p-3 font-mono text-xs text-foreground whitespace-pre-wrap overflow-auto max-h-40">
                        {queryErr.sql}
                      </pre>
                    )}
                  </div>
                ) : activeResult?.kind === "command" ? (
                  <div className="p-4 flex flex-col gap-2">
                    <div>
                      <span className="text-ok font-medium">✔ {activeResult.command}</span>
                      {activeResult.affected != null && (
                        <span> — <b>{activeResult.affected}</b> row{activeResult.affected === 1 ? "" : "s"} affected</span>
                      )}
                      {activeResult.insertId && <span> · insert id {activeResult.insertId}</span>}
                      {activeResult.info && <span className="text-muted"> · {activeResult.info}</span>}
                      <span className="text-muted"> · {activeResult.ms} ms</span>
                    </div>
                    <pre className="og-surface og-surface--inset border border-border rounded-lg p-3 font-mono text-xs text-foreground whitespace-pre-wrap">
                      {activeResult.sql}
                    </pre>
                  </div>
                ) : activeResult ? (
                  <ResultGrid key={`${runId}-${activeTab}`} result={activeResult} dbName={db.name} onToast={onToast} />
                ) : null}
              </>
            )}
          </div>
        </section>
      </div>

      <section className="flex flex-col gap-3">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-muted">
          <span>Backups</span>
          <span className="h-px flex-1 bg-border" />
        </div>
        {backupsErr && (
          <LoadError
            title="Could not load the backups"
            error={backupsErr}
            onRetry={() => setBackupsRetry((n) => n + 1)}
          />
        )}
        {!backups ? (
          !backupsErr && <ListSkeleton rows={3} />
        ) : backups.length ? (
          <OgTable className="vero-table-stack">
            <thead>
              <tr>
                <th>Status</th>
                <th>When</th>
                <th>Trigger</th>
                <th>Where</th>
                <th>Size</th>
                <th><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {backups.map((b) => (
                <tr key={b.id}>
                  <td>
                    <div className="flex items-center gap-2 flex-wrap">
                      <StatusDot state={b.status} pulse />
                      {b.error && <span className="text-xs text-bad">{b.error}</span>}
                    </div>
                  </td>
                  <td data-label="When" className="whitespace-nowrap">{ago(b.createdAt)}</td>
                  <td data-label="Trigger"><OgBadge>{b.trigger}</OgBadge></td>
                  <td data-label="Where" className="font-mono text-xs">
                    {b.location === "s3"
                      ? `s3://…/${b.key.split("/").slice(-1)[0]}`
                      : b.location === "local"
                      ? "this server"
                      : "—"}
                  </td>
                  <td data-label="Size" className="whitespace-nowrap font-mono text-xs">
                    {b.size ? fmtBytes(b.size) : "—"}
                  </td>
                  <td className="text-right">
                    {b.location === "local" && b.status === "success" && can("db.write", db.id) && (
                      <a
                        href={`/api/backups/${b.id}/download`}
                        aria-label={`Download the backup from ${ago(b.createdAt)}`}
                        className="og-button og-button--sm inline-flex items-center"
                      >
                        Download
                      </a>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </OgTable>
        ) : (
          <OgEmptyState
            compact
            title="No backups yet"
            description={can("db.write", db.id) ? 'Choose "Back up now" above, or turn on a schedule in Settings.' : "Backups of this database show up here."}
          />
        )}
      </section>

      <SidePanel
        open={histOpen}
        onOpenChange={setHistOpen}
        title="Query history"
        description="Kept in this browser only. Choose a query to put it in the editor."
        footer={hist.length > 0 && (
          <OgButton
            variant="ghost"
            onClick={() => {
              storage.set(`vero.hist.${db.id}`, []);
              setHistOpen(false);
              onToast("History cleared");
            }}
          >
            Clear history
          </OgButton>
        )}
      >
        {hist.length ? (
          <ul className="flex flex-col gap-2">
            {hist.map((h, i) => (
              <li key={i}>
                <button
                  type="button"
                  onClick={() => {
                    editorRef.current?.setValue(h.sql);
                    setHistOpen(false);
                    editorRef.current?.focus();
                  }}
                  className="og-surface og-surface--inset w-full text-left rounded-xl border border-border p-3 cursor-pointer hover:border-arc flex flex-col gap-1"
                >
                  <span className="text-xs text-muted">
                    <span className={h.ok ? "text-ok" : "text-bad"}>{h.ok ? "✔ Worked" : "✖ Failed"}</span>{" "}
                    · {ago(new Date(h.at).toISOString())} · {h.ms} ms
                  </span>
                  <span className="font-mono text-xs whitespace-pre-wrap break-words max-w-full text-foreground">
                    {h.sql.length > 400 ? h.sql.slice(0, 400) + "…" : h.sql}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <OgEmptyState compact title="No queries yet" description="Queries you run will show up here." />
        )}
      </SidePanel>
    </>
  );
}
