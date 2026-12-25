import { useEffect, useState } from "react";
import { OgAlert, OgButton, OgInput, OgSelect } from "@og-ui/react";
import { FormPanel, ServerOptions } from "@/components/FormPanel";
import { OgPasswordInput } from "@/components/OgPasswordInput";
import { SafeDialog } from "@/components/SafeDialog";
import { api } from "@/lib/api";
import { useStreamer } from "@/lib/streamer";
import { errorText } from "@/lib/utils";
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
  const st = useStreamer();
  const [name, setName] = useState("");
  const [serverId, setServerId] = useState("local");
  const [domain, setDomain] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState("");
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
    setCopied("");
  }, [open, template]);

  if (!template) return null;

  const submit = async () => {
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
      setErr(errorText(ex));
    } finally {
      setBusy(false);
    }
  };

  if (result) {
    const secrets = Object.entries(result.values).map(([k, v]) => `${k}=${v}`).join("\n");
    const displaySecrets = st.enabled
      ? Object.entries(result.values).map(([k, v]) => `${k}=${st.secret(v)}`).join("\n")
      : secrets;
    return (
      <SafeDialog
        sticky
        open={open}
        onOpenChange={onOpenChange}
        title={`${template.name} is up`}
        className="og-dialog--lg"
        footer={
          <>
            {secrets && (
              <OgButton
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(secrets);
                    setCopied("Copied");
                  } catch {
                    setCopied(st.enabled ? "Could not copy (turn off Streamer mode to read them)" : "Could not copy, select the text instead");
                  }
                }}
              >
                {copied || "Copy"}
              </OgButton>
            )}
            <OgButton variant="primary" data-og-close>Done</OgButton>
          </>
        }
      >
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
                  {st.domain(result.service.domain)}
                </a>
              </>
            )}
            .
          </p>
          {secrets && (
            <>
              <p className="m-0 text-xs text-muted-fg">
                <strong>Save these now.</strong> They're stored on the server in the service's{" "}
                <span className="font-mono">.env</span> file, but this is the only time Veronica shows them.
              </p>
              <div className="og-surface og-surface--inset rounded-xl border border-dashed border-gold/55 p-3 font-mono text-xs break-all whitespace-pre-wrap">
                {displaySecrets}
              </div>
            </>
          )}
          {result.routeWarning && (
            <OgAlert variant="warning">
              {st.enabled && result.service.domain
                ? result.routeWarning.split(result.service.domain).join(st.domain(result.service.domain))
                : result.routeWarning}
            </OgAlert>
          )}
        </div>
      </SafeDialog>
    );
  }

  return (
    <FormPanel
      open={open}
      onClose={() => onOpenChange(false)}
      title={`Install ${template.name}`}
      submitLabel={busy ? "Installing… (pulling the image)" : `Install ${template.name}`}
      busy={busy}
      error={err}
      onSubmit={submit}
    >
      <div className="flex flex-col gap-4">
        <p className="text-xs text-muted m-0">{template.description}</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <OgInput label="Name" value={name} onChange={(e) => setName(e.target.value)} required />
          <OgSelect label="Server" value={serverId} onChange={(e) => setServerId(e.target.value)}>
            <ServerOptions servers={servers} value={serverId} />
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
      </div>
    </FormPanel>
  );
}
