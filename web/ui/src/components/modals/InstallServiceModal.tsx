import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { api } from "@/lib/api";
import type { ServerItem, Service, Template } from "@/types";

export function InstallServiceModal({
  open,
  onOpenChange,
  template,
  servers,
  onInstalled,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  template: Template | null;
  servers: ServerItem[];
  onInstalled: () => void;
}) {
  const [name, setName] = useState("");
  const [serverId, setServerId] = useState("local");
  const [domain, setDomain] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    service: Service;
    values: Record<string, string>;
    routeWarning?: string;
  } | null>(null);

  useEffect(() => {
    if (!open || !template) return;
    setName(template.id.replace(/[^a-z0-9-]/g, ""));
    setServerId("local");
    setDomain("");
    const init: Record<string, string> = {};
    for (const f of template.fields) init[f.key] = f.default || "";
    setValues(init);
    setErr("");
    setBusy(false);
    setResult(null);
  }, [open, template]);

  if (!template) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      const r = await api<{ service: Service; values: Record<string, string>; routeWarning?: string }>(
        "POST",
        "/api/services",
        { template: template.id, name: name.trim(), domain: domain.trim(), serverId, values }
      );
      setResult(r);
      onInstalled();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={result ? `${template.name} is up` : `Install ${template.name}`} size="lg">
        {result ? (
          <div className="space-y-3 text-sm">
            <p className="m-0">
              Reachable inside the server at{" "}
              <span className="font-mono text-arc">
                {result.service.container}:{result.service.port}
              </span>
              {result.service.domain && (
                <>
                  {" "}
                  and at{" "}
                  <a href={`https://${result.service.domain}`} target="_blank" rel="noopener" className="text-arc underline">
                    {result.service.domain}
                  </a>
                </>
              )}
              .
            </p>
            {Object.keys(result.values).length > 0 && (
              <>
                <p className="m-0 text-xs text-muted-fg">
                  <strong>Save these now.</strong> They're stored on the server in the service's{" "}
                  <span className="font-mono">.env</span> file, but this is the only time Veronica shows them.
                </p>
                <div className="og-surface og-surface--inset rounded-xl border border-dashed border-gold/55 p-3 font-mono text-xs break-all">
                  {Object.entries(result.values).map(([k, v]) => (
                    <div key={k}>
                      {k}={v}
                    </div>
                  ))}
                </div>
              </>
            )}
            {result.routeWarning && <p className="text-xs text-bad">{result.routeWarning}</p>}
            <div className="flex justify-end">
              <Button variant="primary" onClick={() => onOpenChange(false)}>Done</Button>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-3">
            <p className="text-xs text-muted m-0">{template.description}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block text-xs text-muted">
                Name
                <Input value={name} onChange={(e) => setName(e.target.value)} required className="mt-1.5" />
              </label>
              <label className="block text-xs text-muted">
                Server
                <Select value={serverId} onChange={(e) => setServerId(e.target.value)} className="mt-1.5">
                  {servers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.local ? "local (this server)" : `${s.name} · ${s.user}@${s.host}`}
                    </option>
                  ))}
                </Select>
              </label>
            </div>
            <p className="text-xs text-muted -mt-1">
              Other apps on that server reach it at <span className="font-mono">vero-svc-&lt;name&gt;:{template.port}</span>.
            </p>
            <label className="block text-xs text-muted">
              Domain {template.public ? "(recommended)" : "(usually leave empty for databases)"}
              <Input
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                placeholder={template.public ? "status.example.com" : ""}
                className="mt-1.5"
              />
            </label>
            {template.fields.map((f) => (
              <label key={f.key} className="block text-xs text-muted">
                {f.label}
                <Input
                  type={f.secret ? "password" : "text"}
                  autoComplete={f.secret ? "new-password" : "off"}
                  value={values[f.key] || ""}
                  onChange={(e) => setValues((prev) => ({ ...prev, [f.key]: e.target.value }))}
                  placeholder={f.generate ? "leave empty to generate" : ""}
                  className="mt-1.5"
                />
              </label>
            ))}
            {err && <p className="text-xs text-bad">{err}</p>}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button variant="primary" type="submit" loading={busy}>
                {busy ? "Deploying… (pulling image)" : `Deploy ${template.name}`}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
