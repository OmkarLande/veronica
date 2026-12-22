import { useEffect, useState } from "react";
import { OgAlert, OgButton, OgDialog, OgInput } from "@og-ui/react";
import { api, serverNameOf } from "@/lib/api";
import type { DBConn, ServerItem } from "@/types";

export function ConnectDbContainerModal({
  open,
  onOpenChange,
  target,
  servers,
  onConnected,
  onToast,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  target: { container: string; serverId: string; kind: "postgres" | "mysql" } | null;
  servers: ServerItem[];
  onConnected: (c: DBConn) => void;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const [name, setName] = useState("");
  const [database, setDatabase] = useState("");
  const [network, setNetwork] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !target) return;
    const clean =
      target.container
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 32) || "app-db";
    setName(clean);
    setDatabase("");
    setNetwork("");
    setErr("");
  }, [open, target]);

  if (!target) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      const c = await api<DBConn>("POST", "/api/databases/from-container", {
        serverId: target.serverId,
        container: target.container,
        name: name.trim(),
        database: database.trim(),
        network: network.trim(),
      });
      onToast(`Connected ${c.name} (read-only)`);
      onOpenChange(false);
      onConnected(c);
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
      title={`Connect DB container · ${target.container}`}
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <p className="text-xs text-muted m-0">
          Veronica inspects <span className="font-mono text-foreground">{target.container}</span> on{" "}
          <strong className="text-foreground">{serverNameOf(target.serverId, servers)}</strong> directly so
          credentials never pass through the browser. Added read-only by default.
        </p>
        <OgInput
          label="Connection name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          pattern="[a-z][a-z0-9-]{1,30}[a-z0-9]"
        />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <OgInput
            label="Database name (optional override)"
            value={database}
            onChange={(e) => setDatabase(e.target.value)}
            placeholder="auto-detected from env"
          />
          <OgInput
            label="Docker network (optional override)"
            value={network}
            onChange={(e) => setNetwork(e.target.value)}
            placeholder="auto-detected"
          />
        </div>
        {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
        <div className="flex justify-end gap-2 pt-2">
          <OgButton variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</OgButton>
          <OgButton variant="primary" type="submit" loading={busy}>
            {busy ? "Connecting…" : "Connect database"}
          </OgButton>
        </div>
      </form>
    </OgDialog>
  );
}
