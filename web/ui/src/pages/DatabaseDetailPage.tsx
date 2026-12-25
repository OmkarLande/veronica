import { useCallback, useEffect, useState } from "react";
import { OgAlert, OgBadge, OgButton, OgMenuItem, OgMenuSeparator } from "@og-ui/react";
import { HardDrive, PlugZap, Settings, Trash2 } from "lucide-react";
import { ServerChip } from "@/components/EntityChips";
import { MoreMenu } from "@/components/MoreMenu";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { SqlWorkbench } from "@/components/SqlWorkbench";
import { can, isAdmin } from "@/lib/access";
import { api } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { useStreamer } from "@/lib/streamer";
import { errorText } from "@/lib/utils";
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
  const [retry, setRetry] = useState(0);
  const [testing, setTesting] = useState(false);
  const [backingUp, setBackingUp] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    const [dbRes, srvRes] = await Promise.all([
      api<DBListResp>("GET", "/api/databases", undefined, signal),
      isAdmin() ? api<{ servers: ServerItem[] }>("GET", "/api/servers", undefined, signal).catch(() => ({ servers: [] })) : { servers: [] },
    ]);
    if (signal?.aborted) return;
    const found = (dbRes.databases || []).find((x) => x.id === id);
    if (!found) throw new Error("Connection not found");
    setDb(found);
    setServers(srvRes.servers || []);
  }, [id]);

  useEffect(() => {
    setDb(null);
    setErr("");
  }, [id]);

  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal).then(
      () => setErr(""),
      (ex) => {
        if (!ctrl.signal.aborted) setErr(errorText(ex));
      }
    );
    return () => ctrl.abort();
  }, [load, refreshKey, retry]);

  const loadError = err && (
    <OgAlert variant="danger" role="alert" title={db ? "Could not refresh, showing the last known state" : "Could not open this database"}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="min-w-0 break-words">{err}</span>
        <OgButton size="sm" onClick={() => setRetry((n) => n + 1)}>Retry</OgButton>
      </div>
    </OgAlert>
  );
  if (!db) return loadError || <PageSkeleton cards={2} />;

  const testDb = async () => {
    setTesting(true);
    try {
      const r = await api<{ msg: string }>("POST", `/api/databases/${db.id}/test`);
      onToast(r.msg);
    } catch (ex) {
      onToast(errorText(ex), true);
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
      onToast(errorText(ex), true);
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
    try {
      await api("DELETE", `/api/databases/${db.id}`);
      location.hash = "#/databases";
    } catch (ex) {
      onToast(errorText(ex), true);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {loadError}

      <PageHeader
        title={db.name}
        micro={db.kind.toUpperCase()}
        breadcrumbs={[
          { label: "Databases", href: "#/databases" },
          { label: db.name },
        ]}
        sub={
          <>
            <ServerChip serverId={db.serverId} servers={servers} />
            <span className="font-mono text-xs">{st.user(db.user)}@{st.host(db.host)}/{db.database}</span>
            {(db.readOnly || !can("db.write", db.id)) && <OgBadge>read-only</OgBadge>}
          </>
        }
        actions={
          <>
            {can("db.write", db.id) && <OgButton onClick={backupNow} loading={backingUp}>
              <HardDrive className="w-3.5 h-3.5" aria-hidden="true" />
              Back up now
            </OgButton>}
            {can("db.admin") && <OgButton onClick={() => onEditDb(db)}>
              <Settings className="w-3.5 h-3.5" aria-hidden="true" />
              Settings
            </OgButton>}
            <MoreMenu label={`More actions for ${db.name}`}>
              <OgMenuItem disabled={testing} onClick={testDb}>
                <PlugZap className="w-4 h-4" aria-hidden="true" />
                Test connection
              </OgMenuItem>
              {can("db.admin") && <>
                <OgMenuSeparator />
                <OgMenuItem danger onClick={removeDb}>
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                  Remove connection…
                </OgMenuItem>
              </>}
            </MoreMenu>
          </>
        }
      />

      <SqlWorkbench db={db} backupsTrigger={backupsTrigger} onToast={onToast} />
    </div>
  );
}
