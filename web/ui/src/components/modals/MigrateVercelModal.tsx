import { useEffect, useState } from "react";
import { AlertTriangle, Lock } from "lucide-react";
import { OgBadge, OgButton, OgInput, OgSelect } from "@og-ui/react";
import { FormPanel, FormSection } from "@/components/FormPanel";
import { ListSkeleton } from "@/components/ListSkeleton";
import { LoadError } from "@/components/LoadError";
import { OgPasswordInput } from "@/components/OgPasswordInput";
import { api, loadTopology } from "@/lib/api";
import { errorText } from "@/lib/utils";
import type { Deployment, Project, ServerItem, VercelMigrationPlan } from "@/types";

const PRESET_LABEL: Record<string, string> = {
  nextjs: "Next.js (next start, port 3000)",
  static: "Static site (built, served by Caddy, port 80)",
  node: "Node server (npm start, port 3000)",
  "": "Use the repo's own Dockerfile",
};
const PRESET_PORT: Record<string, number> = { nextjs: 3000, static: 80, node: 3000 };

export function MigrateVercelModal({
  open,
  onOpenChange,
  pid,
  onToast,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pid: string;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const [plan, setPlan] = useState<VercelMigrationPlan | null>(null);
  const [servers, setServers] = useState<ServerItem[]>([]);
  const [err, setErr] = useState("");
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);

  const [name, setName] = useState("");
  const [serverId, setServerId] = useState("local");
  const [preset, setPreset] = useState<string>("");
  const [port, setPort] = useState("");
  const [domain, setDomain] = useState("");
  const [branch, setBranch] = useState("");
  const [buildCmd, setBuildCmd] = useState("");
  const [outputDir, setOutputDir] = useState("");
  const [secrets, setSecrets] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    setPlan(null);
    setErr("");
    Promise.all([
      api<VercelMigrationPlan>("GET", `/api/vercel/projects/${pid}/migration`, undefined, ctrl.signal),
      loadTopology(["servers"]),
    ])
      .then(([p, t]) => {
        if (ctrl.signal.aborted) return;
        setPlan(p);
        setServers(t.graph.servers || []);
        setName(p.suggestedName);
        setServerId("local");
        setPreset(p.preset);
        setPort(p.port ? String(p.port) : "");
        setDomain((p.domains || [])[0] || "");
        setBranch(p.branch);
        setBuildCmd(p.buildCommand || "");
        setOutputDir(p.output || "");
        setSecrets({});
      })
      .catch((ex) => {
        if (!ctrl.signal.aborted) setErr(errorText(ex));
      });
    return () => ctrl.abort();
  }, [open, pid, retry]);

  const isLocal = !serverId || serverId === "local";

  const migrate = async (deployNow: boolean) => {
    if (!plan) return;
    setBusy(true);
    setErr("");
    try {
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(secrets)) if (v) env[k] = v;
      const r = await api<{ project: Project; copiedEnv: number; missingEnv: string[] }>(
        "POST",
        `/api/vercel/projects/${pid}/migrate`,
        {
          name: name.trim(),
          serverId: isLocal ? "" : serverId,
          preset,
          port: Number(port) || 0,
          domain: isLocal ? domain.trim() : "",
          branch: branch.trim(),
          buildCommand: buildCmd.trim(),
          outputDir: outputDir.trim(),
          env,
        }
      );
      const miss = r.missingEnv.length ? ` · still missing: ${r.missingEnv.join(", ")}` : "";
      onToast(`Created ${r.project.name} with ${r.copiedEnv} env vars${miss}`, r.missingEnv.length > 0);
      onOpenChange(false);
      location.hash = `#/projects/${r.project.id}`;
      if (!deployNow) return;
      // The project exists by now, so a failed start is reported there instead of offering to create it again
      try {
        const d = await api<Deployment>("POST", `/api/projects/${r.project.id}/deploy`, {});
        location.hash = `#/deployments/${d.id}`;
      } catch (ex) {
        onToast(`The project was created, but the deploy did not start: ${errorText(ex)}`, true);
      }
    } catch (ex) {
      setErr(errorText(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormPanel
      open={open}
      onClose={() => onOpenChange(false)}
      title={plan ? `Move ${plan.name} to your server` : "Move to your server"}
      submitLabel="Create and deploy"
      submitDisabled={!plan || !name.trim()}
      busy={busy}
      error={plan ? err : undefined}
      onSubmit={() => migrate(true)}
      actions={plan && <OgButton onClick={() => migrate(false)} disabled={busy || !name.trim()}>Create only</OgButton>}
    >
      {!plan ? (
        err ? (
          <LoadError
            title="Could not read the Vercel project"
            error={err}
            onRetry={() => setRetry((n) => n + 1)}
          />
        ) : (
          <ListSkeleton rows={6} />
        )
      ) : (
        <>
          <p className="text-xs text-muted">
            Nothing changes on Vercel. Once the new deploy works, point DNS at your server, then pause the Vercel project.
          </p>
          <div className="og-surface og-surface--inset grid grid-cols-2 gap-3 rounded-xl border border-border px-3 py-3 text-xs">
            <Info label="Framework" value={plan.framework || "none"} />
            <Info label="Repo" value={plan.repo || "—"} mono />
            <Info label="Root directory" value={plan.rootDirectory || "/"} mono />
            <Info label="Node" value={plan.nodeVersion || "—"} />
            <Info label="Build command" value={plan.buildCommand || "default"} mono />
            <Info label="Install command" value={plan.installCommand || "auto"} mono />
            <Info label="Output" value={plan.outputDirectory || "default"} mono />
            <Info label="Domains" value={(plan.domains || []).join(", ") || "—"} />
          </div>

          {plan.warnings.length > 0 && (
            <ul className="m-0 pl-0 list-none flex flex-col gap-2">
              {plan.warnings.map((w) => (
                <li key={w} className="flex gap-2 text-xs text-gold">
                  <span className="h-[1lh] flex items-center shrink-0"><AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" /></span>
                  <span>{w}</span>
                </li>
              ))}
            </ul>
          )}

          <FormSection title="New project">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <OgInput label="Veronica project name" value={name} onChange={(e) => setName(e.target.value)} placeholder="my-site" />
            <OgSelect label="Server" value={serverId} onChange={(e) => setServerId(e.target.value)}>
              {servers.length ? servers.map((s) => (
                <option key={s.id} value={s.local ? "local" : s.id}>
                  {s.local ? "local (Veronica's server, Caddy + HTTPS)" : `${s.name} · ${s.user}@${s.host}`}
                </option>
              )) : (
                <option value={serverId || "local"}>
                  {!serverId || serverId === "local" ? "local (Veronica's server, Caddy + HTTPS)" : serverId}
                </option>
              )}
            </OgSelect>
            <OgSelect
              label="How to build"
              value={preset}
              onChange={(e) => {
                setPreset(e.target.value);
                if (PRESET_PORT[e.target.value]) setPort(String(PRESET_PORT[e.target.value]));
              }}
            >
              {["nextjs", "static", "node", ""].map((p) => (
                <option key={p} value={p}>{PRESET_LABEL[p]}</option>
              ))}
            </OgSelect>
            <OgInput inputMode="numeric" label="Port the app listens on" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} placeholder="3000" />
            <OgInput label="Branch" value={branch} onChange={(e) => setBranch(e.target.value)} />
            <OgInput
              label={isLocal ? "Domain (routed by Veronica's Caddy)" : "Domain (route it with that server's proxy)"}
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="site.example.com"
              disabled={!isLocal}
            />
            <OgInput label="Build command" value={buildCmd} onChange={(e) => setBuildCmd(e.target.value)} placeholder="npm run build" className="font-mono text-xs" />
            {preset === "static" && (
              <OgInput label="Build output folder" value={outputDir} onChange={(e) => setOutputDir(e.target.value)} placeholder="dist" className="font-mono text-xs" />
            )}
          </div>
          </FormSection>

          <FormSection title="Environment variables">
            <p className="text-xs text-muted">
              {plan.env.length} production variables, copied from server to server. Their values are never shown.
            </p>
            <div className="flex flex-wrap gap-2">
              {plan.env.map((e) => (
                <OgBadge key={e.key} variant={e.readable ? undefined : "warning"}>
                  {!e.readable && <Lock className="w-3 h-3" aria-hidden="true" />}
                  <span className="font-mono">{e.key}</span>
                  {e.public && <span className="text-muted">build</span>}
                </OgBadge>
              ))}
              {plan.env.length === 0 && <span className="text-xs text-muted">None.</span>}
            </div>
            {plan.missingEnv.length > 0 && (
              <div className="flex flex-col gap-2">
                <p className="text-xs text-muted m-0">Vercel never returns sensitive values. Paste them here (stored encrypted), or add them later in project settings.</p>
                {plan.missingEnv.map((k) => (
                  <OgPasswordInput
                    key={k}
                    label={<span className="font-mono">{k}</span>}
                    autoComplete="new-password"
                    value={secrets[k] || ""}
                    onChange={(e) => setSecrets({ ...secrets, [k]: e.target.value })}
                  />
                ))}
              </div>
            )}
          </FormSection>
        </>
      )}
    </FormPanel>
  );
}

function Info({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <span className="text-xs text-muted block">{label}</span>
      <span className={`block truncate ${mono ? "font-mono" : ""}`} title={value}>{value}</span>
    </div>
  );
}
