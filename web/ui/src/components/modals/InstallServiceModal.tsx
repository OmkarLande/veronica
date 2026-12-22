import { useEffect, useState } from "react";
import { OgAlert, OgButton, OgDialog, OgInput, OgSelect } from "@og-ui/react";
import { OgPasswordInput } from "@/components/OgPasswordInput";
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
    <OgDialog
      open={open}
      onOpenChange={(o) => !busy && onOpenChange(o)}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
      title={result ? `${template.name} is up` : `Install ${template.name}`}
      className="og-dialog--lg"
    >
      {result ? (
        <div className="flex flex-col gap-3 text-sm">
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
          {result.routeWarning && <OgAlert variant="warning">{result.routeWarning}</OgAlert>}
          <div className="flex justify-end">
            <OgButton variant="primary" onClick={() => onOpenChange(false)}>Done</OgButton>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4">
          <p className="text-xs text-muted m-0">{template.description}</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <OgInput label="Name" value={name} onChange={(e) => setName(e.target.value)} required />
            <OgSelect label="Server" value={serverId} onChange={(e) => setServerId(e.target.value)}>
              {servers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.local ? "local (this server)" : `${s.name} · ${s.user}@${s.host}`}
                </option>
              ))}
            </OgSelect>
          </div>
          <p className="text-xs text-muted">
            Other apps on that server reach it at <span className="font-mono">vero-svc-&lt;name&gt;:{template.port}</span>.
          </p>
          <OgInput
            label={`Domain ${template.public ? "(recommended)" : "(usually leave empty for databases)"}`}
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder={template.public ? "status.example.com" : ""}
          />
          {template.fields.map((f) =>
            f.secret ? (
              <OgPasswordInput
                key={f.key}
                label={f.label}
                autoComplete="new-password"
                value={values[f.key] || ""}
                onChange={(e) => setValues((prev) => ({ ...prev, [f.key]: e.target.value }))}
                placeholder={f.generate ? "leave empty to generate" : ""}
              />
            ) : (
              <OgInput
                key={f.key}
                label={f.label}
                type="text"
                autoComplete="off"
                value={values[f.key] || ""}
                onChange={(e) => setValues((prev) => ({ ...prev, [f.key]: e.target.value }))}
                placeholder={f.generate ? "leave empty to generate" : ""}
              />
            )
          )}
          {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
          <div className="flex justify-end gap-2 pt-2">
            <OgButton variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</OgButton>
            <OgButton variant="primary" type="submit" loading={busy}>
              {busy ? "Deploying… (pulling image)" : `Deploy ${template.name}`}
            </OgButton>
          </div>
        </form>
      )}
    </OgDialog>
  );
}
