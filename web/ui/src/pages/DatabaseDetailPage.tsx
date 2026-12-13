import { useCallback, useEffect, useState } from "react";
import { OgAlert } from "@og-ui/react";
import { HardDrive, Settings, Trash2 } from "lucide-react";
import { ServerChip } from "@/components/EntityChips";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { SqlWorkbench } from "@/components/SqlWorkbench";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { useStreamer } from "@/lib/streamer";
import type { DBConn, DBListResp, ServerItem } from "@/types";

export function DatabaseDetailPage({
  id,
  refreshKey,
  onEditDb,
  onToast,
}: {
  id: string;
  refreshKey: number;
  onEditDb: (db: DBConn) => void;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const st = useStreamer();
  const confirmDialog = useConfirm();
  const [db, setDb] = useState<DBConn | null>(null);
  const [servers, setServers] = useState<ServerItem[]>([]);
  const [backupsTrigger, setBackupsTrigger] = useState(0);
  const [err, setErr] = useState("");
  const [testing, setTesting] = useState(false);
  const [backingUp, setBackingUp] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    const [dbRes, srvRes] = await Promise.all([
      api<DBListResp>("GET", "/api/databases", undefined, signal),
      api<{ servers: ServerItem[] }>("GET", "/api/servers", undefined, signal).catch(() => ({ servers: [] })),
    ]);
    if (signal?.aborted) return;
    const found = (dbRes.databases || []).find((x) => x.id === id);
    if (!found) throw new Error("Connection not found");
    setDb(found);
    setServers(srvRes.servers || []);
  }, [id]);

  useEffect(() => {
    const ctrl = new AbortController();
    setErr("");
    load(ctrl.signal).catch((ex) => {
      if (!ctrl.signal.aborted) setErr(ex instanceof Error ? ex.message : String(ex));
    });
    return () => ctrl.abort();
  }, [load, refreshKey]);

  if (err) return <OgAlert variant="danger" role="alert" title="Connection error">{err}</OgAlert>;
  if (!db) return <PageSkeleton cards={2} />;

  const testDb = async () => {
    setTesting(true);
    try {
      const r = await api<{ msg: string }>("POST", `/api/databases/${db.id}/test`);
      onToast(r.msg);
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    } finally {
      setTesting(false);
    }
  };

  const backupNow = async () => {
    setBackingUp(true);
    try {
      await api("POST", `/api/databases/${db.id}/backup`);
      onToast("Backup started");
      setBackupsTrigger((n) => n + 1);
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    } finally {
      setBackingUp(false);
    }
  };

  const removeDb = async () => {
    const { confirmed } = await confirmDialog({
      title: `Remove connection · ${db.name}`,
      description: "Removes the saved connection from Veronica. The database itself and existing backups are untouched.",
      confirmText: db.name,
      confirmLabel: "Remove connection",
      variant: "danger",
    });
    if (!confirmed) return;
    await api("DELETE", `/api/databases/${db.id}`);
    location.hash = "#/databases";
  };

  return (
    <div>
      <PageHeader
        title={db.name}
        micro={db.kind.toUpperCase()}
        breadcrumbs={
          <>
            <span className="og-breadcrumb__item">
              <a href="#/databases" className="og-breadcrumb__link">Databases</a>
            </span>
            <span className="og-breadcrumb__sep" aria-hidden="true">/</span>
            <span className="og-breadcrumb__item">
              <span className="og-breadcrumb__link" aria-current="page">{db.name}</span>
            </span>
          </>
        }
        sub={
          <>
            <ServerChip serverId={db.serverId} servers={servers} />
            <span className="font-mono text-xs">{st.user(db.user)}@{st.host(db.host)}/{db.database}</span>
            {db.readOnly && <Badge variant="gold">read-only</Badge>}
          </>
        }
        actions={
          <>
            <Button onClick={testDb} loading={testing}>{testing ? "Testing…" : "Test"}</Button>
            <Button variant="gold" onClick={backupNow} loading={backingUp}>
              {!backingUp && <HardDrive className="w-3.5 h-3.5" />}
              {backingUp ? "Starting…" : "Backup now"}
            </Button>
            <Button onClick={() => onEditDb(db)}>
              <Settings className="w-3.5 h-3.5" />
              Settings
            </Button>
            <Button variant="danger" onClick={removeDb}>
              <Trash2 className="w-3.5 h-3.5" />
              Remove
            </Button>
          </>
        }
      />

      <SqlWorkbench db={db} backupsTrigger={backupsTrigger} onToast={onToast} />
    </div>
  );
}
