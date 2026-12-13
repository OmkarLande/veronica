import { useEffect, useState } from "react";
import { OgCheckbox } from "@og-ui/react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={editing ? `Settings · ${db?.name}` : "Add database connection"} size="lg">
        <form onSubmit={submit} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs text-muted">
              Name
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="expense-db" required className="mt-1.5" />
            </label>
            <label className="block text-xs text-muted">
              Engine
              <Select value={kind} onChange={(e) => setKind(e.target.value as "postgres" | "mysql")} className="mt-1.5">
                <option value="postgres">postgres</option>
                <option value="mysql">mysql</option>
              </Select>
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs text-muted">
              Server (where queries &amp; backups run)
              <Select value={serverId} onChange={(e) => setServerId(e.target.value)} className="mt-1.5">
                {servers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.local ? "local (this server)" : `${s.name} · ${s.user}@${s.host}`}
                  </option>
                ))}
              </Select>
            </label>
            <label className="block text-xs text-muted">
              Docker network
              <Input
                list="vero-db-nets"
                value={network}
                onChange={(e) => setNetwork(e.target.value)}
                placeholder="default: veronica / server default"
                className="mt-1.5"
              />
              <datalist id="vero-db-nets">
                {networks.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs text-muted">
              Host
              <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="vero-svc-pg or db.example.com" required className="mt-1.5" />
            </label>
            <label className="block text-xs text-muted">
              Port
              <Input type="number" value={port} onChange={(e) => setPort(e.target.value)} placeholder="5432 / 3306" className="mt-1.5" />
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs text-muted">
              User
              <Input value={user} onChange={(e) => setUser(e.target.value)} required className="mt-1.5" />
            </label>
            <label className="block text-xs text-muted">
              Password
              <Input
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={db?.hasPassword ? "•••••• saved — leave empty to keep" : ""}
                className="mt-1.5"
              />
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs text-muted">
              Database
              <Input value={database} onChange={(e) => setDatabase(e.target.value)} required className="mt-1.5" />
            </label>
            <label className="block text-xs text-muted">
              SSL mode (Postgres)
              <Select value={sslMode} onChange={(e) => setSslMode(e.target.value)} className="mt-1.5">
                <option value="">default (prefer)</option>
                <option value="disable">disable</option>
                <option value="prefer">prefer</option>
                <option value="require">require</option>
                <option value="verify-full">verify-full</option>
              </Select>
            </label>
          </div>
          <OgCheckbox
            checked={readOnly}
            onChange={(e) => setReadOnly(e.target.checked)}
            label='Read-only connection (blocks writes even if "allow writes" is ticked)'
          />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block text-xs text-muted">
              Scheduled backups
              <Select
                value={backupSchedule}
                onChange={(e) => setBackupSchedule(e.target.value as "off" | "daily" | "weekly")}
                className="mt-1.5"
              >
                <option value="off">off</option>
                <option value="daily">daily</option>
                <option value="weekly">weekly</option>
              </Select>
            </label>
            <label className="block text-xs text-muted">
              Hour (0–23)
              <Input type="number" min={0} max={23} value={backupHour} onChange={(e) => setBackupHour(Number(e.target.value))} className="mt-1.5" />
            </label>
            <label className="block text-xs text-muted">
              Keep last N
              <Input type="number" min={1} max={365} value={backupKeep} onChange={(e) => setBackupKeep(Number(e.target.value))} className="mt-1.5" />
            </label>
          </div>
          {backupAccounts && backupAccounts.length > 1 && (
            <label className="block text-xs text-muted">
              Backup bucket
              <Select value={backupAccount} onChange={(e) => setBackupAccount(e.target.value)} className="mt-1.5">
                <option value="">Default ({backupAccounts[0].name})</option>
                {backupAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Select>
            </label>
          )}
          {err && <p className="text-xs text-bad">{err}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button variant="primary" type="submit" loading={busy}>
              {busy ? "Saving…" : editing ? "Save" : "Add connection"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
