import { useEffect, useState } from "react";
import { OgAlert, OgButton, OgCheckbox, OgDialog, OgInput, OgSelect, OgTextarea } from "@og-ui/react";
import { OgPasswordInput } from "@/components/OgPasswordInput";
import { can } from "@/lib/access";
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
  const [deployBranches, setDeployBranches] = useState("");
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
    setDeployBranches((project?.deployBranches ?? []).join(", "));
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

  const place = can("project.place"); // where it comes from, where it runs and how it is built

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
        deployBranches: deployBranches.split(/[\s,]+/).filter(Boolean),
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
    <OgDialog
      open={open}
      onOpenChange={(o) => !busy && onOpenChange(o)}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
      title={editing ? `Settings · ${project?.name}` : "New project"}
      className="og-dialog--lg"
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        {!editing && (
          <OgInput
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="expense-api"
            required
            pattern="[a-z][a-z0-9-]{1,30}[a-z0-9]"
          />
        )}
        {place && (<>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <OgSelect label="Server" value={serverId} onChange={(e) => setServerId(e.target.value)}>
            {servers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.local ? "local (this server)" : `${s.name} · ${s.user}@${s.host}`}
              </option>
            ))}
          </OgSelect>
          <OgSelect label="How to deploy" value={mode} onChange={(e) => setMode(e.target.value as "image" | "compose")}>
            <option value="image">Veronica builds &amp; runs it (Dockerfile)</option>
            <option value="compose">git pull + docker compose (existing app)</option>
          </OgSelect>
        </div>

        {mode === "compose" && (
          <div className="flex flex-col gap-4">
            <OgAlert variant="warning">
              On deploy, Veronica runs on the server: <span className="font-mono">cd &lt;dir&gt; &amp;&amp; git fetch &amp;&amp; git reset --hard origin/&lt;branch&gt; &amp;&amp; docker compose up -d --build</span>.
            </OgAlert>
            <OgInput
              label="App directory on the server"
              value={remoteDir}
              onChange={(e) => setRemoteDir(e.target.value)}
              placeholder="/home/deploy/myapp"
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <OgInput
                label="Compose file"
                value={composeFile}
                onChange={(e) => setComposeFile(e.target.value)}
                placeholder="docker-compose.yml"
              />
              <OgInput
                label="Only these services (optional)"
                value={services}
                onChange={(e) => setServices(e.target.value)}
                placeholder="api worker"
              />
            </div>
            <OgCheckbox
              checked={hostSteps}
              onChange={(e) => setHostSteps(e.target.checked)}
              label={<span>Allow <span className="font-mono">on: server</span> pipeline steps (host shell on the server)</span>}
            />
          </div>
        )}

        <OgInput
          label="Repository URL"
          value={repoUrl}
          onChange={(e) => setRepoUrl(e.target.value)}
          placeholder="https://github.com/you/app"
          hint={mode === "compose" ? "Optional for compose projects: only needed to run tests here before deploying." : undefined}
        />
        </>)}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <OgInput label="Branch" value={branch} onChange={(e) => setBranch(e.target.value)} />
          {mode === "image" && (
            <OgInput label="App port" type="number" value={port} onChange={(e) => setPort(e.target.value)} placeholder="8080" />
          )}
        </div>

        <OgInput
          label="Branches people with Deploy access may ship (optional)"
          value={deployBranches}
          onChange={(e) => setDeployBranches(e.target.value)}
          placeholder={branch || "main"}
          hint={`Separate them with commas. Empty means only ${branch || "main"}; with a list, add ${branch || "main"} too if they may ship it. Manage access can ship any branch.`}
        />

        {place && (<>
        {mode === "image" && (
          <div className="flex flex-col gap-4">
            <OgInput
              label="Domain (optional, local server only)"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="api.example.com"
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <OgInput label="Dockerfile" value={dockerfile} onChange={(e) => setDockerfile(e.target.value)} />
              <OgInput label="Build context" value={context} onChange={(e) => setContext(e.target.value)} />
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <OgInput label="Test image" value={testImage} onChange={(e) => setTestImage(e.target.value)} placeholder="golang:1.24" />
          <OgInput label="Test command" value={testCommand} onChange={(e) => setTestCommand(e.target.value)} placeholder="go test ./..." />
        </div>

        <OgPasswordInput
          label="GitHub token (private repos)"
          autoComplete="off"
          value={gitToken}
          onChange={(e) => setGitToken(e.target.value)}
          placeholder={project?.hasGitToken ? "•••••• saved — leave empty to keep" : "fine-grained token, read-only Contents"}
        />
        </>)}

        {editing ? (
          <p className="text-xs text-muted m-0">
            Environment variables are managed one by one on the project page.
          </p>
        ) : (
          <OgTextarea
            label="Environment variables"
            value={envText}
            onChange={(e) => setEnvText(e.target.value)}
            placeholder={"DATABASE_URL=postgres://app:pass@pg:5432/app\nNODE_ENV=production"}
            className="font-mono text-[12.5px]"
          />
        )}

        <OgInput
          label="Health check URL (optional)"
          value={healthUrl}
          onChange={(e) => setHealthUrl(e.target.value)}
          placeholder="https://app.example.com/healthz"
          hint="Checked every minute; you are notified after 3 failures in a row."
        />

        <OgCheckbox
          checked={autoDeploy}
          onChange={(e) => setAutoDeploy(e.target.checked)}
          label="Auto-deploy on push (GitHub webhook)"
        />

        {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
        <div className="flex justify-end gap-2">
          <OgButton variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</OgButton>
          <OgButton variant="primary" type="submit" loading={busy}>
            {busy ? "Saving…" : editing ? "Save" : "Create project"}
          </OgButton>
        </div>
      </form>
    </OgDialog>
  );
}
