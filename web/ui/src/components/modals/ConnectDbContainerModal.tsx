import { useEffect, useState } from "react";
import { OgAlert, OgButton, OgDialog, OgInput } from "@og-ui/react";
import { api, serverNameOf } from "@/lib/api";
import { errorText } from "@/lib/utils";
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
      setErr(errorText(ex));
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
      title={`Connect ${target.container} as a database`}
      footer={
        <>
          <OgButton data-og-close disabled={busy}>Cancel</OgButton>
          <OgButton variant="primary" type="submit" form="connect-db" loading={busy}>Connect database</OgButton>
        </>
      }
    >
      <form id="connect-db" onSubmit={submit} className="flex flex-col gap-4">
        <p className="text-xs text-muted m-0">
          Veronica inspects <span className="font-mono text-foreground">{target.container}</span> on{" "}
          <strong className="text-foreground">{serverNameOf(target.serverId, servers)}</strong> directly, so
          the password never passes through the browser. The connection starts read-only.
        </p>
        <OgInput
          label="Connection name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          pattern="[a-z][a-z0-9-]{1,30}[a-z0-9]"
        />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <OgInput
            label="Database name (optional)"
            value={database}
            onChange={(e) => setDatabase(e.target.value)}
            placeholder="found automatically"
          />
          <OgInput
            label="Docker network (optional)"
            value={network}
            onChange={(e) => setNetwork(e.target.value)}
            placeholder="found automatically"
          />
        </div>
        {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
      </form>
    </OgDialog>
  );
}
