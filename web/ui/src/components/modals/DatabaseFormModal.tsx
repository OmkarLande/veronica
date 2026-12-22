import { useEffect, useState } from "react";
import { OgAlert, OgButton, OgCheckbox, OgDialog, OgInput, OgSelect } from "@og-ui/react";
import { OgPasswordInput } from "@/components/OgPasswordInput";
import { useAccounts } from "@/components/AccountPicker";
import { api } from "@/lib/api";
import type { DBConn, ServerItem } from "@/types";

export function DatabaseFormModal({
  open,
  onOpenChange,
  db,
  servers,
  onSaved,
  onToast,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  db?: DBConn | null;
  servers: ServerItem[];
  onSaved: (c: DBConn, isNew: boolean) => void;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const editing = !!db?.id;
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"postgres" | "mysql">("postgres");
  const [serverId, setServerId] = useState("local");
  const [network, setNetwork] = useState("");
  const [networks, setNetworks] = useState<string[]>([]);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("");
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [database, setDatabase] = useState("");
  const [sslMode, setSslMode] = useState("");
  const [readOnly, setReadOnly] = useState(false);
  const [backupSchedule, setBackupSchedule] = useState<"off" | "daily" | "weekly">("off");
  const [backupHour, setBackupHour] = useState(3);
  const [backupKeep, setBackupKeep] = useState(7);
  const [backupAccount, setBackupAccount] = useState("");
  const backupAccounts = useAccounts("backup");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErr("");
    setName(db?.name || "");
    setKind(db?.kind || "postgres");
    setServerId(db?.serverId || "local");
    setNetwork(db?.network || "");
    setHost(db?.host || "");
    setPort(db?.port ? String(db.port) : "");
    setUser(db?.user || "");
    setPassword("");
    setDatabase(db?.database || "");
    setSslMode(db?.sslMode || "");
    setReadOnly(!!db?.readOnly);
    setBackupSchedule(db?.backupSchedule || "off");
    setBackupHour(db?.backupHour ?? 3);
    setBackupKeep(db?.backupKeep || 7);
    setBackupAccount(db?.backupAccount || "");
  }, [open, db]);

  useEffect(() => {
    if (!open) return;
    api<string[]>("GET", `/api/servers/${encodeURIComponent(serverId || "local")}/networks`)
      .then((nets) => setNetworks(nets || []))
      .catch(() => setNetworks([]));
  }, [open, serverId]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      const payload = {
        name: name.trim(),
        kind,
        serverId,
        network: network.trim(),
        host: host.trim(),
        port: port ? Number(port) : 0,
        user: user.trim(),
        password: password ? password : editing ? null : "",
        database: database.trim(),
        sslMode,
        readOnly,
        backupSchedule,
        backupHour: Number(backupHour),
        backupKeep: Number(backupKeep),
        backupAccount,
      };
      const c = await api<DBConn>(editing ? "PUT" : "POST", editing ? `/api/databases/${db!.id}` : "/api/databases", payload);
      onToast(editing ? "Saved" : `Added ${c.name}`);
      onOpenChange(false);
      onSaved(c, !editing);
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <OgDialog
      open={open}
      onOpenChange={(o) => !busy && onOpenChange(o)}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
      title={editing ? `Settings · ${db?.name}` : "Add database connection"}
      className="og-dialog--lg"
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <OgInput label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="expense-db" required />
          <OgSelect label="Engine" value={kind} onChange={(e) => setKind(e.target.value as "postgres" | "mysql")}>
            <option value="postgres">postgres</option>
            <option value="mysql">mysql</option>
          </OgSelect>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <OgSelect label="Server (where queries & backups run)" value={serverId} onChange={(e) => setServerId(e.target.value)}>
            {servers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.local ? "local (this server)" : `${s.name} · ${s.user}@${s.host}`}
              </option>
            ))}
          </OgSelect>
          <div>
            <OgInput
              label="Docker network"
              list="vero-db-nets"
              value={network}
              onChange={(e) => setNetwork(e.target.value)}
              placeholder="default: veronica / server default"
            />
            <datalist id="vero-db-nets">
              {networks.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <OgInput label="Host" value={host} onChange={(e) => setHost(e.target.value)} placeholder="vero-svc-pg or db.example.com" required />
          <OgInput label="Port" type="number" value={port} onChange={(e) => setPort(e.target.value)} placeholder="5432 / 3306" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <OgInput label="User" value={user} onChange={(e) => setUser(e.target.value)} required />
          <OgPasswordInput
            label="Password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={db?.hasPassword ? "•••••• saved — leave empty to keep" : ""}
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <OgInput label="Database" value={database} onChange={(e) => setDatabase(e.target.value)} required />
          <OgSelect label="SSL mode (Postgres)" value={sslMode} onChange={(e) => setSslMode(e.target.value)}>
            <option value="">default (prefer)</option>
            <option value="disable">disable</option>
            <option value="prefer">prefer</option>
            <option value="require">require</option>
            <option value="verify-full">verify-full</option>
          </OgSelect>
        </div>
        <OgCheckbox
          checked={readOnly}
          onChange={(e) => setReadOnly(e.target.checked)}
          label='Read-only connection (blocks writes even if "allow writes" is ticked)'
        />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <OgSelect
            label="Scheduled backups"
            value={backupSchedule}
            onChange={(e) => setBackupSchedule(e.target.value as "off" | "daily" | "weekly")}
          >
            <option value="off">off</option>
            <option value="daily">daily</option>
            <option value="weekly">weekly</option>
          </OgSelect>
          <OgInput label="Hour (0–23)" type="number" min={0} max={23} value={backupHour} onChange={(e) => setBackupHour(Number(e.target.value))} />
          <OgInput label="Keep last N" type="number" min={1} max={365} value={backupKeep} onChange={(e) => setBackupKeep(Number(e.target.value))} />
        </div>
        {backupAccounts && backupAccounts.length > 1 && (
          <OgSelect label="Backup bucket" value={backupAccount} onChange={(e) => setBackupAccount(e.target.value)}>
            <option value="">Default ({backupAccounts[0].name})</option>
            {backupAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </OgSelect>
        )}
        {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
        <div className="flex justify-end gap-2 pt-2">
          <OgButton variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</OgButton>
          <OgButton variant="primary" type="submit" loading={busy}>
            {busy ? "Saving…" : editing ? "Save" : "Add connection"}
          </OgButton>
        </div>
      </form>
    </OgDialog>
  );
}
