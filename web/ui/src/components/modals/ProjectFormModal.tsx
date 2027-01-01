import { useEffect, useState } from "react";
import { OgAlert, OgCheckbox, OgInput, OgSelect, OgTextarea } from "@og-ui/react";
import { FormPanel, FormSection, MoreOptions, ServerOptions } from "@/components/FormPanel";
import { OgPasswordInput } from "@/components/OgPasswordInput";
import { can } from "@/lib/access";
import { api } from "@/lib/api";
import { errorText, parseEnv } from "@/lib/utils";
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
  const [dataPath, setDataPath] = useState("");
  const [locked, setLocked] = useState(false);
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
    setDataPath(project?.dataPath ?? "");
    setLocked(!!project?.locked);
  }, [open, project]);

  // Where it comes from, where it runs and how it is built
  const place = can("project.place");

  const submit = async () => {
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
        dataPath: mode === "compose" ? "" : dataPath.trim(),
        locked: mode === "image" && locked,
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
      setErr(errorText(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormPanel
      open={open}
      onClose={() => onOpenChange(false)}
      title={editing ? `Settings · ${project?.name}` : "New project"}
      submitLabel={editing ? "Save settings" : "Create project"}
      busy={busy}
      error={err}
      onSubmit={submit}
    >
      <FormSection title="Source">
        {!editing && (
          <OgInput
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="expense-api"
            hint="3 to 32 lowercase letters, numbers and dashes, starting with a letter."
            autoCapitalize="none"
            required
            pattern="[a-z][a-z0-9-]{1,30}[a-z0-9]"
          />
        )}
        {place && (
          <OgInput
            label="Repository URL"
            value={repoUrl}
            onChange={(e) => setRepoUrl(e.target.value)}
            placeholder="https://github.com/you/app"
            hint={mode === "compose" ? "Optional for compose projects: needed for a private repo to use the GitHub token saved here, or to run tests before deploying." : undefined}
          />
        )}
        <OgInput label="Branch" value={branch} onChange={(e) => setBranch(e.target.value)} />
        {place && (
          <OgPasswordInput
            label="GitHub token (private repos)"
            autoComplete="off"
            value={gitToken}
            onChange={(e) => setGitToken(e.target.value)}
            placeholder={project?.hasGitToken ? "•••••• saved — leave empty to keep" : "fine-grained token, read-only Contents"}
          />
        )}
        <OgCheckbox
          checked={autoDeploy}
          onChange={(e) => setAutoDeploy(e.target.checked)}
          label="Auto-deploy on push (GitHub webhook)"
        />
      </FormSection>

      <FormSection title="Where it runs">
        {place && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <OgSelect label="Server" value={serverId} onChange={(e) => setServerId(e.target.value)}>
              <ServerOptions servers={servers} value={serverId} />
            </OgSelect>
            <OgSelect label="How to deploy" value={mode} onChange={(e) => setMode(e.target.value as "image" | "compose")}>
              <option value="image">Veronica builds &amp; runs it (Dockerfile)</option>
              <option value="compose">git pull + docker compose (existing app)</option>
            </OgSelect>
          </div>
        )}
        {place && mode === "compose" && (
          <>
            <OgAlert variant="warning">
              On deploy, Veronica runs on the server: <span className="font-mono break-words">cd &lt;dir&gt; &amp;&amp; git fetch &amp;&amp; git reset --hard origin/&lt;branch&gt; &amp;&amp; docker compose up -d --build</span>.
            </OgAlert>
            <OgInput
              label="App directory on the server"
              value={remoteDir}
              onChange={(e) => setRemoteDir(e.target.value)}
              placeholder="/home/deploy/myapp"
            />
          </>
        )}
        {mode === "image" && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <OgInput label="App port" type="number" value={port} onChange={(e) => setPort(e.target.value)} placeholder="8080" />
            {place && (
              <OgInput
                label="Domain (optional, local server only)"
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                placeholder="api.example.com"
              />
            )}
          </div>
        )}
        {place && mode === "image" && (
          <OgInput
            label="Folder to keep across deploys (optional)"
            value={dataPath}
            onChange={(e) => setDataPath(e.target.value)}
            placeholder="/data"
            hint="A path inside the container, stored in a Docker volume on the server. Everything else in the container is lost on each deploy. The old and new containers share it briefly during a deploy. Takes effect on the next deploy."
          />
        )}
        {editing ? (
          <p className="text-xs text-muted">Environment variables are managed one by one on the project page.</p>
        ) : (
          <OgTextarea
            label="Environment variables"
            value={envText}
            onChange={(e) => setEnvText(e.target.value)}
            placeholder={"DATABASE_URL=postgres://app:pass@pg:5432/app\nNODE_ENV=production"}
            className="font-mono"
          />
        )}
      </FormSection>

      <MoreOptions
        key={`${open}-${project?.id ?? "new"}`}
        title="Build, tests and health check"
        open={!!(
          project?.testCommand ||
          project?.testImage ||
          project?.healthUrl ||
          project?.deployBranches?.length ||
          project?.composeFile ||
          project?.services ||
          project?.hostSteps ||
          project?.locked ||
          (project?.dockerfile && project.dockerfile !== "Dockerfile") ||
          (project?.context && project.context !== ".")
        )}
      >
        {place && mode === "compose" && (
          <>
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
          </>
        )}
        {place && mode === "image" && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <OgInput label="Dockerfile" value={dockerfile} onChange={(e) => setDockerfile(e.target.value)} />
              <OgInput label="Build context" value={context} onChange={(e) => setContext(e.target.value)} />
            </div>
            <OgCheckbox
              checked={locked}
              onChange={(e) => setLocked(e.target.checked)}
              label="Locked-down container: read-only files except the kept folder and a 16 MB /tmp, no Linux capabilities, 512 MB memory, 15 MB of logs. Takes effect on the next deploy."
            />
          </>
        )}
        {place && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <OgInput label="Test image" value={testImage} onChange={(e) => setTestImage(e.target.value)} placeholder="golang:1.24" />
            <OgInput label="Test command" value={testCommand} onChange={(e) => setTestCommand(e.target.value)} placeholder="go test ./..." />
          </div>
        )}
        <OgInput
          label="Branches people with Deploy access may ship (optional)"
          value={deployBranches}
          onChange={(e) => setDeployBranches(e.target.value)}
          placeholder={branch || "main"}
          hint={`Separate them with commas. Empty means only ${branch || "main"}; with a list, add ${branch || "main"} too if they may ship it. Manage access can ship any branch.`}
        />
        <OgInput
          label="Health check URL (optional)"
          value={healthUrl}
          onChange={(e) => setHealthUrl(e.target.value)}
          placeholder="https://app.example.com/healthz"
          hint="Checked every minute; you are notified after 3 failures in a row."
        />
      </MoreOptions>
    </FormPanel>
  );
}
