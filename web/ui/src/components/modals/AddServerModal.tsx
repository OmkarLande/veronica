import { useEffect, useRef, useState } from "react";
import { OgAlert, OgButton, OgCheckbox, OgInput } from "@og-ui/react";
import { FormPanel } from "@/components/FormPanel";
import { api } from "@/lib/api";
import { errorText } from "@/lib/utils";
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
  const scanIdRef = useRef(0); // goes up when the address changes or a new scan starts, so stale scans are dropped

  useEffect(() => {
    scanIdRef.current++;
    setScanning(false);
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
    const id = ++scanIdRef.current;
    setErr("");
    setScanning(true);
    try {
      const r = await api<{ keys: ScannedKey[] }>("POST", "/api/servers/scan", {
        host: host.trim(),
        port: Number(port) || 22,
      });
      if (scanIdRef.current !== id) return;
      setKeys(r.keys || []);
      setSelected(new Set());
    } catch (ex) {
      if (scanIdRef.current === id) setErr(errorText(ex));
    } finally {
      if (scanIdRef.current === id) setScanning(false);
    }
  };

  // Fingerprints belong to the address they were read from
  const forgetKeys = () => {
    scanIdRef.current++;
    setScanning(false);
    setErr("");
    setKeys([]);
    setSelected(new Set());
  };

  const toggleFp = (fp: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(fp)) next.delete(fp);
      else next.add(fp);
      return next;
    });
  };

  const submit = async () => {
    setErr("");
    setSaving(true);
    let sv: ServerItem;
    try {
      sv = await api<ServerItem>("POST", "/api/servers", {
        name: name.trim(),
        user: user.trim(),
        host: host.trim(),
        port: Number(port) || 22,
        network: network.trim(),
        fingerprints: Array.from(selected),
      });
    } catch (ex) {
      setErr(errorText(ex));
      return;
    } finally {
      setSaving(false);
    }
    onOpenChange(false);
    onToast(`Added ${sv.name}. Testing…`);
    try {
      const res = await api<{ msg: string }>("POST", `/api/servers/${sv.id}/test`);
      onToast(res.msg);
    } catch (tErr) {
      onToast(errorText(tErr), true);
    }
    onAdded();
  };

  return (
    <FormPanel
      open={open}
      onClose={() => onOpenChange(false)}
      title="Add server"
      submitLabel={keys.length ? "Add server" : "Scan host key"}
      submitDisabled={keys.length > 0 && selected.size === 0}
      busy={scanning || saving}
      error={err}
      onSubmit={keys.length ? submit : scan}
      actions={keys.length > 0 && <OgButton onClick={scan} disabled={scanning || saving}>Scan again</OgButton>}
    >
      <p className="text-xs text-muted">
        First let Veronica's SSH key in on that server: the command is at the bottom of the Servers page. Then fill this in,
        scan, and confirm the fingerprint.
      </p>
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <OgInput label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="vps1" required />
          <OgInput label="User" value={user} onChange={(e) => setUser(e.target.value)} placeholder="deploy" required />
          <OgInput
            label="Host or IP"
            value={host}
            onChange={(e) => {
              setHost(e.target.value);
              forgetKeys();
            }}
            placeholder="203.0.113.10"
            required
          />
          <OgInput
            label="SSH port"
            type="number"
            value={port}
            onChange={(e) => {
              setPort(Number(e.target.value));
              forgetKeys();
            }}
          />
        </div>
        <OgInput
          label="Default Docker network (optional)"
          value={network}
          onChange={(e) => setNetwork(e.target.value)}
          placeholder="e.g. stack_default"
        />
      </div>

      {keys.length > 0 && (
        <div className="flex flex-col gap-3">
          <OgAlert variant="warning" title="Do these match the server?">
            <span className="flex flex-col gap-1">
              Run this on the server and tick the ones that are the same:
              <span className="font-mono text-xs break-all">for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$f"; done</span>
            </span>
          </OgAlert>
          {keys.map((k) => (
            <OgCheckbox
              key={k.fingerprint}
              checked={selected.has(k.fingerprint)}
              onChange={() => toggleFp(k.fingerprint)}
              label={
                <span className="text-xs">
                  <b className="block text-foreground">{k.type}</b>
                  <span className="font-mono text-muted break-all">{k.fingerprint}</span>
                </span>
              }
            />
          ))}
        </div>
      )}
    </FormPanel>
  );
}
