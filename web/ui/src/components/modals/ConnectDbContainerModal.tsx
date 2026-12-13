import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={`Connect DB container · ${target.container}`}>
        <form onSubmit={submit} className="space-y-3">
          <p className="text-xs text-muted m-0">
            Veronica inspects <span className="font-mono text-foreground">{target.container}</span> on{" "}
            <strong className="text-foreground">{serverNameOf(target.serverId, servers)}</strong> directly so
            credentials never pass through the browser. Added read-only by default.
          </p>
          <label className="block text-xs text-muted">
            Connection name
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              pattern="[a-z][a-z0-9-]{1,30}[a-z0-9]"
              className="mt-1.5"
            />
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs text-muted">
              Database name (optional override)
              <Input
                value={database}
                onChange={(e) => setDatabase(e.target.value)}
                placeholder="auto-detected from env"
                className="mt-1.5"
              />
            </label>
            <label className="block text-xs text-muted">
              Docker network (optional override)
              <Input
                value={network}
                onChange={(e) => setNetwork(e.target.value)}
                placeholder="auto-detected"
                className="mt-1.5"
              />
            </label>
          </div>
          {err && <p className="text-xs text-bad">{err}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button variant="primary" type="submit" loading={busy}>
              {busy ? "Connecting…" : "Connect database"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
