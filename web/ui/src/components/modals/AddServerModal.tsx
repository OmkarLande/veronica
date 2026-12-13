import { useEffect, useState } from "react";
import { OgAlert, OgCheckbox } from "@og-ui/react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import type { ServerItem } from "@/types";

interface ScannedKey {
  type: string;
  fingerprint: string;
}

export function AddServerModal({
  open,
  onOpenChange,
  onAdded,
  onToast,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onAdded: () => void;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const [name, setName] = useState("");
  const [user, setUser] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState(22);
  const [network, setNetwork] = useState("");
  const [keys, setKeys] = useState<ScannedKey[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!open) return;
    setName("");
    setUser("");
    setHost("");
    setPort(22);
    setNetwork("");
    setKeys([]);
    setSelected(new Set());
    setErr("");
  }, [open]);

  const scan = async () => {
    setErr("");
    setScanning(true);
    try {
      const r = await api<{ keys: ScannedKey[] }>("POST", "/api/servers/scan", {
        host: host.trim(),
        port: Number(port) || 22,
      });
      setKeys(r.keys || []);
      setSelected(new Set());
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setScanning(false);
    }
  };

  const toggleFp = (fp: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(fp)) next.delete(fp);
      else next.add(fp);
      return next;
    });
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setSaving(true);
    try {
      const sv = await api<ServerItem>("POST", "/api/servers", {
        name: name.trim(),
        user: user.trim(),
        host: host.trim(),
        port: Number(port) || 22,
        network: network.trim(),
        fingerprints: Array.from(selected),
      });
      onOpenChange(false);
      onToast(`Added ${sv.name}. Testing…`);
      try {
        const res = await api<{ msg: string }>("POST", `/api/servers/${sv.id}/test`);
        onToast(res.msg);
      } catch (tErr) {
        onToast(tErr instanceof Error ? tErr.message : String(tErr), true);
      }
      onAdded();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Add server" size="lg">
        <form onSubmit={submit} className="space-y-3">
          <p className="text-xs text-muted m-0">
            1. On the server, authorize Veronica's SSH key (see the Servers page). 2. Fill this in and scan. 3. Confirm the fingerprint.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs text-muted">
              Name
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="vps1" required className="mt-1.5" />
            </label>
            <label className="block text-xs text-muted">
              User
              <Input value={user} onChange={(e) => setUser(e.target.value)} placeholder="deploy" required className="mt-1.5" />
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs text-muted">
              Host / IP
              <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="203.0.113.10" required className="mt-1.5" />
            </label>
            <label className="block text-xs text-muted">
              SSH port
              <Input type="number" value={port} onChange={(e) => setPort(Number(e.target.value))} className="mt-1.5" />
            </label>
          </div>
          <label className="block text-xs text-muted">
            Default Docker network (optional)
            <Input value={network} onChange={(e) => setNetwork(e.target.value)} placeholder="e.g. stack_default" className="mt-1.5" />
          </label>

          {keys.length > 0 && (
            <div className="space-y-2">
              <OgAlert variant="warning">
                Check this matches the server before trusting it:
                <div className="font-mono mt-1 text-xs">for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$f"; done</div>
              </OgAlert>
              {keys.map((k) => (
                <div
                  key={k.fingerprint}
                  onClick={() => toggleFp(k.fingerprint)}
                  className="og-surface og-surface--inset flex items-start gap-2.5 rounded-xl border border-border p-2.5 cursor-pointer has-[input:checked]:border-arc"
                >
                  <OgCheckbox
                    checked={selected.has(k.fingerprint)}
                    onChange={() => toggleFp(k.fingerprint)}
                    aria-label={k.type}
                  />
                  <span className="text-xs">
                    <b className="text-foreground">{k.type}</b>
                    <br />
                    <span className="font-mono text-muted break-all">{k.fingerprint}</span>
                  </span>
                </div>
              ))}
            </div>
          )}

          {err && <p className="text-xs text-bad">{err}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" onClick={scan} loading={scanning}>
              {scanning ? "Scanning…" : "Scan host key"}
            </Button>
            {keys.length > 0 && (
              <Button variant="primary" type="submit" disabled={selected.size === 0} loading={saving}>
                {saving ? "Adding…" : "Add server"}
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
