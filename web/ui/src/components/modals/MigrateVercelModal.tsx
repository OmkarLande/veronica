import { useEffect, useState } from "react";
import { AlertTriangle, Lock, Rocket } from "lucide-react";
import { OgAlert } from "@og-ui/react";
import { PageSkeleton } from "@/components/PageSkeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { api, loadTopology } from "@/lib/api";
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
      loadTopology(ctrl.signal),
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
        if (!ctrl.signal.aborted) setErr(ex instanceof Error ? ex.message : String(ex));
      });
    return () => ctrl.abort();
  }, [open, pid]);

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
      if (deployNow) {
        const d = await api<Deployment>("POST", `/api/projects/${r.project.id}/deploy`, {});
        location.hash = `#/deployments/${d.id}`;
      } else {
        location.hash = `#/projects/${r.project.id}`;
      }
      onOpenChange(false);
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={`Migrate to VPS · ${plan?.name || ""}`} wide>
        {!plan ? (
          err ? <OgAlert variant="danger">{err}</OgAlert> : <PageSkeleton cards={2} />
        ) : (
          <div className="space-y-4">
            <div className="og-surface og-surface--inset grid grid-cols-2 md:grid-cols-4 gap-2.5 rounded-xl border border-border px-3 py-2.5 text-xs">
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
              <ul className="m-0 pl-0 list-none space-y-1.5">
                {plan.warnings.map((w) => (
                  <li key={w} className="flex gap-2 text-xs text-gold">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{w}</span>
                  </li>
                ))}
              </ul>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Field label="Veronica project name">
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="my-site" />
              </Field>
              <Field label="Server">
                <Select value={serverId} onChange={(e) => setServerId(e.target.value)}>
                  {servers.map((s) => (
                    <option key={s.id} value={s.local ? "local" : s.id}>
                      {s.local ? "local (Veronica's server, Caddy + HTTPS)" : `${s.name} · ${s.user}@${s.host}`}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="How to build">
                <Select
                  value={preset}
                  onChange={(e) => {
                    setPreset(e.target.value);
                    if (PRESET_PORT[e.target.value]) setPort(String(PRESET_PORT[e.target.value]));
                  }}
                >
                  {["nextjs", "static", "node", ""].map((p) => (
                    <option key={p} value={p}>{PRESET_LABEL[p]}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Port the app listens on">
                <Input value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} placeholder="3000" />
              </Field>
              <Field label="Branch">
                <Input value={branch} onChange={(e) => setBranch(e.target.value)} />
              </Field>
              <Field label={isLocal ? "Domain (routed by Veronica's Caddy)" : "Domain (route it with that server's proxy)"}>
                <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="site.example.com" disabled={!isLocal} />
              </Field>
              <Field label="Build command">
                <Input value={buildCmd} onChange={(e) => setBuildCmd(e.target.value)} placeholder="npm run build" className="font-mono text-xs" />
              </Field>
              {preset === "static" && (
                <Field label="Build output folder">
                  <Input value={outputDir} onChange={(e) => setOutputDir(e.target.value)} placeholder="dist" className="font-mono text-xs" />
                </Field>
              )}
            </div>

            <div>
              <div className="text-[10.5px] uppercase tracking-wider text-muted mb-1.5">
                Environment (production) · {plan.env.length} vars · copied server-side, values never shown
              </div>
              <div className="flex flex-wrap gap-1.5">
                {plan.env.map((e) => (
                  <Badge key={e.key} variant={e.readable ? "default" : "gold"}>
                    {!e.readable && <Lock className="w-3 h-3" />}
                    <span className="font-mono">{e.key}</span>
                    {e.public && <span className="text-muted">build</span>}
                  </Badge>
                ))}
                {plan.env.length === 0 && <span className="text-xs text-muted">None.</span>}
              </div>
              {plan.missingEnv.length > 0 && (
                <div className="mt-3 space-y-2">
                  <p className="text-xs text-muted m-0">Vercel never returns sensitive values. Paste them here (stored encrypted), or add them later in project settings.</p>
                  {plan.missingEnv.map((k) => (
                    <Field key={k} label={k} mono>
                      <Input
                        type="password"
                        autoComplete="new-password"
                        value={secrets[k] || ""}
                        onChange={(e) => setSecrets({ ...secrets, [k]: e.target.value })}
                      />
                    </Field>
                  ))}
                </div>
              )}
            </div>

            {err && <p className="text-bad text-sm m-0">{err}</p>}
            <p className="text-xs text-muted m-0">
              Nothing changes on Vercel. Once the new deploy works, point DNS at the VPS, then pause the Vercel project.
            </p>
            <div className="flex justify-end gap-2">
              <Button onClick={() => migrate(false)} disabled={busy || !name.trim()}>Create project</Button>
              <Button variant="primary" onClick={() => migrate(true)} disabled={!name.trim()} loading={busy}>
                {!busy && <Rocket className="w-3.5 h-3.5" />}
                Create &amp; deploy
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Info({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <span className="text-[11px] text-muted block">{label}</span>
      <span className={`block truncate ${mono ? "font-mono" : ""}`} title={value}>{value}</span>
    </div>
  );
}

function Field({ label, mono, children }: { label: string; mono?: boolean; children: React.ReactNode }) {
  return (
    <label className={`block text-xs text-muted space-y-1 ${mono ? "font-mono" : ""}`}>
      <span>{label}</span>
      {children}
    </label>
  );
}
