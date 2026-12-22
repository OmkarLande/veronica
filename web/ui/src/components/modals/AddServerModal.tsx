import { useEffect, useState } from "react";
import { OgAlert, OgButton, OgCheckbox, OgDialog, OgInput } from "@og-ui/react";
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
    <OgDialog
      open={open}
      onOpenChange={(o) => !saving && onOpenChange(o)}
      onCancel={(e) => {
        if (saving) e.preventDefault();
      }}
      title="Add server"
      className="og-dialog--lg"
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <p className="text-xs text-muted m-0">
          1. On the server, authorize Veronica's SSH key (see the Servers page). 2. Fill this in and scan. 3. Confirm the fingerprint.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <OgInput label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="vps1" required />
          <OgInput label="User" value={user} onChange={(e) => setUser(e.target.value)} placeholder="deploy" required />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <OgInput label="Host / IP" value={host} onChange={(e) => setHost(e.target.value)} placeholder="203.0.113.10" required />
          <OgInput label="SSH port" type="number" value={port} onChange={(e) => setPort(Number(e.target.value))} />
        </div>
        <OgInput
          label="Default Docker network (optional)"
          value={network}
          onChange={(e) => setNetwork(e.target.value)}
          placeholder="e.g. stack_default"
        />

        {keys.length > 0 && (
          <div className="space-y-2">
            <OgAlert variant="warning">
              <span className="flex flex-col gap-1">
            Check this matches the server before trusting it:
                <span className="font-mono text-xs">for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$f"; done</span>
              </span>
            </OgAlert>
            {keys.map((k) => (
              <div
                key={k.fingerprint}
                onClick={() => toggleFp(k.fingerprint)}
                className="og-surface og-surface--inset flex items-start gap-3 rounded-xl border border-border p-3 cursor-pointer has-[input:checked]:border-arc"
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

        {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
        <div className="flex justify-end gap-2 pt-2">
          <OgButton type="button" onClick={scan} loading={scanning}>
            {scanning ? "Scanning…" : "Scan host key"}
          </OgButton>
          {keys.length > 0 && (
            <OgButton variant="primary" type="submit" disabled={selected.size === 0} loading={saving}>
              {saving ? "Adding…" : "Add server"}
            </OgButton>
          )}
        </div>
      </form>
    </OgDialog>
  );
}
