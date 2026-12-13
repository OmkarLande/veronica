import { useEffect, useState } from "react";
import { OgAlert, OgCheckbox } from "@og-ui/react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { api } from "@/lib/api";
import { parseEnv } from "@/lib/utils";
import type { Project, ServerItem } from "@/types";

export function ProjectFormModal({
  open,
  onOpenChange,
  project,
  servers,
  onSaved,
  onToast,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  project?: Project | null;
  servers: ServerItem[];
  onSaved: (p: Project, isNew: boolean) => void;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const editing = !!project?.id;
  const [name, setName] = useState("");
  const [serverId, setServerId] = useState("local");
  const [mode, setMode] = useState<"image" | "compose">("image");
  const [remoteDir, setRemoteDir] = useState("");
  const [composeFile, setComposeFile] = useState("");
  const [services, setServices] = useState("");
  const [hostSteps, setHostSteps] = useState(false);
  const [repoUrl, setRepoUrl] = useState("");
  const [branch, setBranch] = useState("main");
  const [port, setPort] = useState("");
  const [domain, setDomain] = useState("");
  const [dockerfile, setDockerfile] = useState("Dockerfile");
  const [context, setContext] = useState(".");
  const [testImage, setTestImage] = useState("");
  const [testCommand, setTestCommand] = useState("");
  const [gitToken, setGitToken] = useState("");
  const [envText, setEnvText] = useState("");
  const [autoDeploy, setAutoDeploy] = useState(true);
  const [healthUrl, setHealthUrl] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErr("");
    setName(project?.name || "");
    setServerId(project?.serverId || "local");
    setMode(project?.mode || "image");
    setRemoteDir(project?.remoteDir || "");
    setComposeFile(project?.composeFile || "");
    setServices(project?.services || "");
    setHostSteps(!!project?.hostSteps);
    setRepoUrl(project?.repoUrl || "");
    setBranch(project?.branch || "main");
    setPort(project?.port ? String(project.port) : "");
    setDomain(project?.domain || "");
    setDockerfile(project?.dockerfile || "Dockerfile");
    setContext(project?.context || ".");
    setTestImage(project?.testImage || "");
    setTestCommand(project?.testCommand || "");
    setGitToken("");
    setEnvText("");
    setAutoDeploy(project ? !!project.autoDeploy : true);
    setHealthUrl(project?.healthUrl ?? "");
  }, [open, project]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      const body = {
        name: name.trim(),
        serverId,
        mode,
        remoteDir: remoteDir.trim(),
        composeFile: composeFile.trim(),
        services: services.trim(),
        hostSteps,
        repoUrl: repoUrl.trim(),
        branch: branch.trim(),
        port: mode === "compose" ? 0 : port ? Number(port) : 0,
        domain: mode === "compose" ? "" : domain.trim(),
        dockerfile: dockerfile.trim(),
        context: context.trim(),
        testImage: testImage.trim(),
        testCommand: testCommand.trim(),
        gitToken: gitToken ? gitToken : editing ? null : "",
        env: envText.trim() ? parseEnv(envText) : editing ? null : {},
        autoDeploy,
        healthUrl: healthUrl.trim(),
      };
      if (editing && project) {
        const r = await api<{ project: Project; routeWarning?: string }>("PUT", `/api/projects/${project.id}`, body);
        if (r.routeWarning) onToast("Saved, but routing failed: " + r.routeWarning, true);
        else onToast("Saved");
        onOpenChange(false);
        onSaved(r.project, false);
      } else {
        const created = await api<Project>("POST", "/api/projects", body);
        onToast(`Project ${created.name} created`);
        onOpenChange(false);
        onSaved(created, true);
      }
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={editing ? `Settings · ${project?.name}` : "New project"} size="lg">
        <form onSubmit={submit} className="space-y-3">
          {!editing && (
            <label className="block text-xs text-muted">
              Name
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="expense-api"
                required
                pattern="[a-z][a-z0-9-]{1,30}[a-z0-9]"
                className="mt-1.5"
              />
            </label>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
            <label className="block text-xs text-muted">
              How to deploy
              <Select value={mode} onChange={(e) => setMode(e.target.value as "image" | "compose")} className="mt-1.5">
                <option value="image">Veronica builds &amp; runs it (Dockerfile)</option>
                <option value="compose">git pull + docker compose (existing app)</option>
              </Select>
            </label>
          </div>

          {mode === "compose" && (
            <div className="space-y-3">
              <OgAlert variant="warning">
                On deploy, Veronica runs on the server: <span className="font-mono">cd &lt;dir&gt; &amp;&amp; git fetch &amp;&amp; git reset --hard origin/&lt;branch&gt; &amp;&amp; docker compose up -d --build</span>.
              </OgAlert>
              <label className="block text-xs text-muted">
                App directory on the server
                <Input
                  value={remoteDir}
                  onChange={(e) => setRemoteDir(e.target.value)}
                  placeholder="/home/deploy/myapp"
                  className="mt-1.5"
                />
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block text-xs text-muted">
                  Compose file
                  <Input
                    value={composeFile}
                    onChange={(e) => setComposeFile(e.target.value)}
                    placeholder="docker-compose.yml"
                    className="mt-1.5"
                  />
                </label>
                <label className="block text-xs text-muted">
                  Only these services (optional)
                  <Input
                    value={services}
                    onChange={(e) => setServices(e.target.value)}
                    placeholder="api worker"
                    className="mt-1.5"
                  />
                </label>
              </div>
              <OgCheckbox
                checked={hostSteps}
                onChange={(e) => setHostSteps(e.target.checked)}
                label={<span>Allow <span className="font-mono">on: server</span> pipeline steps (host shell on the server)</span>}
              />
            </div>
          )}

          <label className="block text-xs text-muted">
            Repository URL
            <Input
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              placeholder="https://github.com/you/app"
              className="mt-1.5"
            />
          </label>
          {mode === "compose" && (
            <p className="text-xs text-muted -mt-1">Optional for compose projects: only needed to run tests here before deploying.</p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs text-muted">
              Branch
              <Input value={branch} onChange={(e) => setBranch(e.target.value)} className="mt-1.5" />
            </label>
            {mode === "image" && (
              <label className="block text-xs text-muted">
                App port
                <Input type="number" value={port} onChange={(e) => setPort(e.target.value)} placeholder="8080" className="mt-1.5" />
              </label>
            )}
          </div>

          {mode === "image" && (
            <div className="space-y-3">
              <label className="block text-xs text-muted">
                Domain (optional, local server only)
                <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="api.example.com" className="mt-1.5" />
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block text-xs text-muted">
                  Dockerfile
                  <Input value={dockerfile} onChange={(e) => setDockerfile(e.target.value)} className="mt-1.5" />
                </label>
                <label className="block text-xs text-muted">
                  Build context
                  <Input value={context} onChange={(e) => setContext(e.target.value)} className="mt-1.5" />
                </label>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs text-muted">
              Test image
              <Input value={testImage} onChange={(e) => setTestImage(e.target.value)} placeholder="golang:1.24" className="mt-1.5" />
            </label>
            <label className="block text-xs text-muted">
              Test command
              <Input value={testCommand} onChange={(e) => setTestCommand(e.target.value)} placeholder="go test ./..." className="mt-1.5" />
            </label>
          </div>

          <label className="block text-xs text-muted">
            GitHub token (private repos)
            <Input
              type="password"
              autoComplete="off"
              value={gitToken}
              onChange={(e) => setGitToken(e.target.value)}
              placeholder={project?.hasGitToken ? "•••••• saved — leave empty to keep" : "fine-grained token, read-only Contents"}
              className="mt-1.5"
            />
          </label>

          {editing ? (
            <p className="text-xs text-muted m-0">
              Environment variables are managed one by one on the project page.
            </p>
          ) : (
            <label className="block text-xs text-muted">
              Environment variables
              <Textarea
                value={envText}
                onChange={(e) => setEnvText(e.target.value)}
                placeholder={"DATABASE_URL=postgres://app:pass@pg:5432/app\nNODE_ENV=production"}
                className="mt-1.5"
              />
            </label>
          )}

          <label className="block text-xs text-muted">
            Health check URL (optional)
            <Input value={healthUrl} onChange={(e) => setHealthUrl(e.target.value)} placeholder="https://app.example.com/healthz" className="mt-1.5" />
            <span className="block mt-1">Checked every minute; you are notified after 3 failures in a row.</span>
          </label>

          <OgCheckbox
            checked={autoDeploy}
            onChange={(e) => setAutoDeploy(e.target.checked)}
            label="Auto-deploy on push (GitHub webhook)"
          />

          {err && <p className="text-xs text-bad m-0">{err}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button variant="primary" type="submit" loading={busy}>
              {busy ? "Saving…" : editing ? "Save" : "Create project"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
