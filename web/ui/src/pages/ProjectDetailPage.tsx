import { useCallback, useEffect, useRef, useState } from "react";
import { OgAlert, OgBadge, OgButton, OgCard, OgEmptyState, OgInput, OgMenuItem, OgMenuSeparator, OgSelect, OgTable } from "@og-ui/react";
import {
  Box,
  Database,
  ExternalLink,
  GitBranch,
  Globe,
  RefreshCw,
  RotateCcw,
  Server,
  Settings,
  SlidersHorizontal,
  Trash2,
  Webhook,
  Zap,
} from "lucide-react";
import { ContainerRowActions } from "@/components/ContainerRowActions";
import { DatabaseChip, ServerChip, StatusDot } from "@/components/EntityChips";
import { EnvVarsSection } from "@/components/EnvVarsSection";
import { LoadError } from "@/components/LoadError";
import { MoreMenu } from "@/components/MoreMenu";
import { ProjectAccessCard } from "@/components/ProjectAccessCard";
import { ProjectNotifySection } from "@/components/ProjectNotifySection";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { ListSkeleton } from "@/components/ListSkeleton";
import { PageSkeleton } from "@/components/PageSkeleton";
import { SafeDialog } from "@/components/SafeDialog";
import { StageMatrix } from "@/components/StageView";
import { BrandIcon } from "@/components/TechIcon";
import { can, isAdmin } from "@/lib/access";
import { api, loadTopology, serverNameOf } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { matchContainer, normServer, projectContainers, projectDatabases } from "@/lib/graph";
import { useStreamer } from "@/lib/streamer";
import { cn, dialogFocus, errorText } from "@/lib/utils";
import type { Container, Deployment, HealthCheck, Project, ProjectDetailResp, TopologyGraph } from "@/types";

export function ProjectDetailPage({
  id,
  refreshKey,
  onEditProject,
  onBuildProject,
  onBuildOptions,
  onOpenWebhook,
  onShowLogs,
  onConnectDbContainer,
  onToast,
}: {
  id: string;
  refreshKey: number;
  onEditProject: (p: Project) => void;
  onBuildProject: (p: Project) => void | Promise<void>;
  onBuildOptions: (p: Project) => void;
  onOpenWebhook: (projectId: string) => void;
  onShowLogs: (title: string, text: string) => void;
  onConnectDbContainer: (target: { container: string; serverId: string; kind: "postgres" | "mysql" }) => void;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const st = useStreamer();
  const confirmDialog = useConfirm();
  const [detail, setDetail] = useState<ProjectDetailResp | null>(null);
  const [graph, setGraph] = useState<TopologyGraph>({ servers: [], projects: [], services: [], databases: [] });
  const [containers, setContainers] = useState<Container[] | null>(null);
  const [ctrErr, setCtrErr] = useState("");
  const [health, setHealth] = useState<HealthCheck[]>([]);
  const [rollbackVal, setRollbackVal] = useState("");
  const [domEdit, setDomEdit] = useState<{ svc: string; value: string; err?: string } | null>(null);
  const [busy, setBusy] = useState<"" | "build" | "rollback" | "domain">("");
  const [err, setErr] = useState("");
  const [retry, setRetry] = useState(0);
  const stageLogCtrl = useRef<AbortController | null>(null);
  useEffect(() => () => stageLogCtrl.current?.abort(), [id]);

  const load = useCallback(async (signal?: AbortSignal) => {
    const [d, t, h] = await Promise.all([
      api<ProjectDetailResp>("GET", `/api/projects/${id}`, undefined, signal),
      loadTopology(),
      api<HealthCheck[]>("GET", "/api/health", undefined, signal).catch(() => [] as HealthCheck[]),
    ]);
    if (signal?.aborted) return;
    setHealth(h.filter((c) => c.key.startsWith(`project:${id}:`)));
    setDetail(d);
    setGraph(t.graph);

    const p = d.project;
    // A refresh keeps the version someone already picked
    if (p.mode === "compose" && d.commits.length > 1) setRollbackVal((v) => v || d.commits[1].commit);
    else if (p.mode !== "compose" && d.images.length) setRollbackVal((v) => (d.images.includes(v) ? v : p.currentImage || d.images[0]));

    if (!isAdmin()) return; // the rest is about the server
    const sid = normServer(p.serverId);
    const ctrCtrl = new AbortController();
    let timedOut = false;
    const onParentAbort = () => ctrCtrl.abort();
    if (signal) {
      if (signal.aborted) return;
      signal.addEventListener("abort", onParentAbort, { once: true });
    }
    const timer = window.setTimeout(() => {
      timedOut = true;
      ctrCtrl.abort();
    }, 12000);
    api<Container[]>("GET", `/api/containers?server=${encodeURIComponent(sid)}`, undefined, ctrCtrl.signal)
      .then((cs) => {
        if (signal?.aborted) return;
        setContainers(cs || []);
        setCtrErr("");
      })
      .catch((ex) => {
        if (!signal?.aborted) {
          setCtrErr(
            timedOut
              ? `Timed out fetching containers from ${serverNameOf(p.serverId, t.graph.servers)}`
              : errorText(ex)
          );
        }
      })
      .finally(() => {
        window.clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onParentAbort);
      });
  }, [id]);

  useEffect(() => {
    setDetail(null);
    setContainers(null);
    setErr("");
    setDomEdit(null);
    setRollbackVal("");
  }, [id]);

  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal).then(
      () => {
        if (!ctrl.signal.aborted) setErr("");
      },
      (ex) => {
        if (!ctrl.signal.aborted) setErr(errorText(ex));
      }
    );
    return () => ctrl.abort();
  }, [load, refreshKey, retry]);

  useEffect(() => {
    if (!detail) return;
    if (!detail.deployments.some((d) => d.status === "running" || d.status === "queued")) return;
    const ctrl = new AbortController();
    const t = window.setTimeout(() => load(ctrl.signal).catch(() => {}), 4000);
    return () => {
      ctrl.abort();
      clearTimeout(t);
    };
  }, [detail, load]);

  const loadError = err && (
    <LoadError
      title={detail ? "Could not refresh, showing the last known state" : "Could not load this project"}
      error={err}
      onRetry={() => setRetry((n) => n + 1)}
    />
  );
  if (!detail) return loadError || <PageSkeleton cards={3} />;

  const { project: p, deployments, images, commits } = detail;
  const compose = p.mode === "compose";
  const admin = isAdmin();
  const mayDeploy = can("project.deploy", p.id);
  const mayEdit = can("project.edit", p.id);
  const sid = normServer(p.serverId);
  const matched = containers ? projectContainers(p, containers) : [];
  const linkedDbs = projectDatabases(p, graph.databases, matched);

  const handleDelete = async () => {
    const { confirmed } = await confirmDialog({
      title: `Delete project · ${p.name}`,
      description:
        "This removes the project and stops its container." + (p.dataPath ? " Its data volume stays on the server." : ""),
      confirmText: p.name,
      confirmLabel: "Delete project",
      variant: "danger",
    });
    if (!confirmed) return;
    try {
      await api("DELETE", `/api/projects/${p.id}`);
      onToast("Project deleted");
      location.hash = "#/projects";
    } catch (ex) {
      onToast(errorText(ex), true);
    }
  };

  const handleRollback = async () => {
    if (!rollbackVal) return;
    const target = compose ? rollbackVal.slice(0, 7) : rollbackVal;
    const { confirmed } = await confirmDialog({
      title: "Roll back project?",
      description: (
        <>
          Roll back <strong className="text-foreground">{p.name}</strong> to{" "}
          <code className="font-mono text-foreground">{target}</code>?
        </>
      ),
      confirmLabel: "Roll back",
      variant: "warning",
    });
    if (!confirmed) return;
    setBusy("rollback");
    try {
      const d = await api<Deployment>(
        "POST",
        `/api/projects/${p.id}/rollback`,
        compose ? { commit: rollbackVal } : { image: rollbackVal }
      );
      location.hash = `#/deployments/${d.id}`;
    } catch (ex) {
      onToast(errorText(ex), true);
    } finally {
      setBusy("");
    }
  };

  const build = async () => {
    setBusy("build");
    await onBuildProject(p);
    setBusy("");
  };

  const saveDomain = async (svc: string, value: string) => {
    const clean = value.trim();
    setBusy("domain");
    try {
      await api("PUT", `/api/projects/${p.id}/domains`, { domains: { [svc]: clean } });
      onToast(clean ? `Saved ${clean}` : "Domain cleared");
      setDomEdit(null);
      setRetry((n) => n + 1);
    } catch (ex) {
      setDomEdit({ svc, value, err: errorText(ex) });
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {loadError}

      <PageHeader
        title={p.name}
        micro={compose ? "COMPOSE" : "IMAGE"}
        breadcrumbs={[
          { label: "Projects", href: "#/projects" },
          { label: p.name },
        ]}
        sub={
          <>
            <ServerChip serverId={p.serverId} servers={graph.servers} />
            {p.domain && (
              <a
                href={`https://${p.domain}`}
                target="_blank"
                rel="noopener"
                className="og-chip og-chip--accent"
              >
                <span className="og-chip__icon" aria-hidden="true"><Globe className="w-3 h-3" /></span>
                <span className="inline-flex items-center gap-1">
                  {st.domain(p.domain)}
                  <ExternalLink className="w-3 h-3" />
                </span>
              </a>
            )}
            {p.repoUrl && (
              <a
                href={p.repoUrl}
                target="_blank"
                rel="noopener"
                className="og-chip font-mono"
              >
                <span className="og-chip__icon" aria-hidden="true"><BrandIcon name="github" className="w-3 h-3" /></span>
                {st.repo(p.repoUrl)}
              </a>
            )}
          </>
        }
        actions={
          <>
            {mayDeploy && <OgButton variant="primary" shine loading={busy === "build"} onClick={build}>
              <Zap className="w-3.5 h-3.5" aria-hidden="true" />
              Build
            </OgButton>}
            {mayEdit && <OgButton onClick={() => onEditProject(p)}>
              <Settings className="w-3.5 h-3.5" aria-hidden="true" />
              Settings
            </OgButton>}
            {(mayDeploy || mayEdit || admin) && (
              <MoreMenu label={`More actions for ${p.name}`}>
                {mayDeploy && <OgMenuItem onClick={() => onBuildOptions(p)}>
                  <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
                  Build a branch or commit…
                </OgMenuItem>}
                {mayEdit && <OgMenuItem onClick={() => onOpenWebhook(p.id)}>
                  <Webhook className="w-4 h-4" aria-hidden="true" />
                  Push webhook…
                </OgMenuItem>}
                {admin && <>
                  <OgMenuSeparator />
                  <OgMenuItem danger onClick={handleDelete}>
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                    Delete project…
                  </OgMenuItem>
                </>}
              </MoreMenu>
            )}
          </>
        }
      />

      <div className={cn("grid grid-cols-1 gap-4", mayDeploy ? "md:grid-cols-3" : "md:grid-cols-2")}>
        {compose ? (
          <OgCard>
            <div className="og-card__head-row">
              <h3 className="og-card__title flex items-center gap-2">
                <Server className="w-4 h-4 text-arc" aria-hidden="true" />
                {admin ? `On ${serverNameOf(p.serverId, graph.servers)}` : "Live on the server"}
              </h3>
            </div>
            <dl className="grid grid-cols-[120px_1fr] gap-y-2 gap-x-3 text-[13px] m-0">
              <dt className="text-muted">Directory</dt>
              <dd className="m-0 font-mono text-xs break-all">{st.path(p.remoteDir)}</dd>
              <dt className="text-muted">Compose file</dt>
              <dd className="m-0 font-mono text-xs break-all">{p.composeFile || "docker-compose.yml"}</dd>
              <dt className="text-muted">Services</dt>
              <dd className="m-0 font-mono text-xs">{p.services || "all"}</dd>
              <dt className="text-muted">Last commit</dt>
              <dd className="m-0 font-mono text-xs">{commits.length ? commits[0].commit.slice(0, 7) : "—"}</dd>
            </dl>
          </OgCard>
        ) : (
          <OgCard>
            <div className="og-card__head-row">
              <h3 className="og-card__title flex items-center gap-2">
                <Box className="w-4 h-4 text-arc" aria-hidden="true" />
                Live container
              </h3>
            </div>
            <dl className="grid grid-cols-[110px_1fr] gap-y-2 gap-x-3 text-[13px] m-0">
              <dt className="text-muted">Container</dt>
              <dd className="m-0 font-mono text-xs break-all">{p.current || "—"}</dd>
              <dt className="text-muted">Image</dt>
              <dd className="m-0 font-mono text-xs break-all">{p.currentImage || "—"}</dd>
              <dt className="text-muted">Port</dt>
              <dd className="m-0">{p.port || "—"}</dd>
              {p.dataPath && (
                <>
                  <dt className="text-muted">Kept folder</dt>
                  <dd className="m-0 font-mono text-xs break-all">{p.dataPath}</dd>
                </>
              )}
            </dl>
          </OgCard>
        )}

        <OgCard>
          <div className="og-card__head-row">
            <h3 className="og-card__title flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-gold" aria-hidden="true" />
              Pipeline
            </h3>
          </div>
          <dl className="grid grid-cols-[100px_1fr] gap-y-2 gap-x-3 text-[13px] m-0">
            <dt className="text-muted">Branch</dt>
            <dd className="m-0 font-mono text-xs">{p.branch}</dd>
            <dt className="text-muted">Tests</dt>
            <dd className="m-0 font-mono text-xs break-all">
              {p.testCommand ? `${p.testImage} → ${p.testCommand}` : "skipped"}
            </dd>
            <dt className="text-muted">Auto-deploy</dt>
            <dd className="m-0">{p.autoDeploy ? <OgBadge variant="success">on push</OgBadge> : <OgBadge>manual only</OgBadge>}</dd>
            <dt className="text-muted">Health</dt>
            <dd className="m-0 flex flex-wrap gap-2">
              {health.length === 0 ? (
                <span className="text-xs text-muted">{p.healthUrl ? "waiting for first check" : "no URL set"}</span>
              ) : (
                health.map((c) => (
                  <OgBadge key={c.key} variant={c.status === "ok" ? "success" : c.status === "down" ? "danger" : undefined} title={c.detail}>
                    {c.kind === "url" ? "URL" : "container"} · {c.status}
                  </OgBadge>
                ))
              )}
            </dd>
            <dt className="text-muted">Env vars</dt>
            <dd className="m-0 text-xs">{p.envKeys?.length || "none"}</dd>
          </dl>
        </OgCard>

        {mayDeploy && <OgCard>
          <div className="og-card__head-row">
            <h3 className="og-card__title flex items-center gap-2">
              <RotateCcw className="w-4 h-4 text-primary" aria-hidden="true" />
              Rollback
            </h3>
          </div>
          <p className="text-xs text-muted">
            {compose ? "Reset checkout to an earlier deployed commit and rebuild." : "Redeploy a previous build without rebuilding."}
          </p>
          {compose ? (
            commits.length > 1 ? (
              <div className="space-y-3">
                <OgSelect aria-label="Rollback commit" value={rollbackVal} onChange={(e) => setRollbackVal(e.target.value)}>
                  {commits.slice(1).map((c) => (
                    <option key={c.commit} value={c.commit}>
                      {c.commit.slice(0, 7)} · {c.message}
                    </option>
                  ))}
                </OgSelect>
                <OgButton size="sm" loading={busy === "rollback"} onClick={handleRollback}>Roll back</OgButton>
              </div>
            ) : (
              <p className="text-xs text-muted m-0">Deploy at least one more revision to enable rollback.</p>
            )
          ) : images.length ? (
            <div className="space-y-3">
              <OgSelect aria-label="Rollback image" value={rollbackVal} onChange={(e) => setRollbackVal(e.target.value)}>
                {images.map((img) => (
                  <option key={img} value={img}>{img}</option>
                ))}
              </OgSelect>
              <OgButton size="sm" loading={busy === "rollback"} onClick={handleRollback}>Roll back</OgButton>
            </div>
          ) : (
            <p className="text-xs text-muted m-0">No previous images yet.</p>
          )}
        </OgCard>}
      </div>

      {can("project.env", p.id) && <EnvVarsSection
        projectId={p.id}
        keys={p.envKeys || []}
        onChanged={() => setRetry((n) => n + 1)}
        onToast={onToast}
      />}

      {mayEdit && <ProjectNotifySection project={p} onSaved={() => setRetry((n) => n + 1)} onToast={onToast} />}

      {can("team.manage") && <ProjectAccessCard projectId={p.id} onToast={onToast} />}

      {admin && <section className="flex flex-col gap-3">
      <SectionTitle icon={<Box className="w-3.5 h-3.5 text-arc" />}>
        Containers on {serverNameOf(p.serverId, graph.servers)}
      </SectionTitle>
      {ctrErr ? (
        <OgAlert variant="warning" title={`Could not reach ${serverNameOf(p.serverId, graph.servers)}`}>
          <span className="flex items-center justify-between gap-3 flex-wrap">
            <span className="min-w-0 break-words">{ctrErr}</span>
            <OgButton size="sm" onClick={() => setRetry((n) => n + 1)}>
              <RefreshCw className="w-3 h-3" aria-hidden="true" />
              Retry
            </OgButton>
          </span>
        </OgAlert>
      ) : containers === null ? (
        <ListSkeleton rows={3} />
      ) : matched.length === 0 ? (
        <OgEmptyState
          compact
          title="No containers matched"
          description="No running or stopped containers matched for this project."
          actions={<a href={`#/containers/${sid}`} className="og-button og-button--sm">Browse all containers →</a>}
        />
      ) : (
        <OgTable className="vero-table-stack">
          <thead>
            <tr>
              <th>Container</th>
              <th>Service</th>
              <th>Domain</th>
              <th>Image</th>
              <th>State</th>
              <th className="og-table__num">CPU</th>
              <th className="og-table__num">Memory</th>
              <th><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {matched.map(({ container: c, link }) => {
              const full = matchContainer(c, sid, graph);
              const svcDom = link.composeService ? p.domains?.[link.composeService] : undefined;
              return (
                <tr key={c.id}>
                  <td className="align-middle">
                    <strong>{c.name || c.id?.slice(0, 12) || "unnamed"}</strong>
                    <div className="text-xs text-muted">{c.status}</div>
                  </td>
                  <td data-label="Service" className="align-middle">
                    <div className="flex items-center gap-2 flex-wrap">
                      {link.composeService ? <OgBadge variant={6}>{link.composeService}</OgBadge> : <span className="text-muted">—</span>}
                      {full.databases.map((d) => <DatabaseChip key={d.id} db={d} />)}
                    </div>
                  </td>
                  <td data-label="Domain" className="align-middle">
                    {svcDom ? (
                      <a
                        className="text-arc text-xs inline-flex items-center gap-1 hover:underline"
                        href={`https://${svcDom}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {st.domain(svcDom)}
                        <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      </a>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                  <td data-label="Image" className="font-mono text-xs align-middle">{c.image}</td>
                  <td data-label="State" className="align-middle"><StatusDot state={c.state} /></td>
                  <td data-label="CPU" className="og-table__num font-mono text-xs whitespace-nowrap align-middle">{c.cpu || "—"}</td>
                  <td data-label="Memory" className="og-table__num font-mono text-xs whitespace-nowrap align-middle">{c.mem || "—"}</td>
                  <td className="align-middle">
                    <ContainerRowActions
                      name={c.name || c.id}
                      serverId={sid}
                      running={c.state === "running"}
                      onConnectDb={
                        full.databases.length === 0 && full.dbCandidate
                          ? () => onConnectDbContainer({ container: c.name, serverId: sid, kind: full.dbCandidate! })
                          : undefined
                      }
                      onShowLogs={onShowLogs}
                      onChanged={() => setRetry((n) => n + 1)}
                      onToast={onToast}
                    >
                      {link.composeService && (
                        <OgMenuItem onClick={() => setDomEdit({ svc: link.composeService!, value: svcDom || "" })}>
                          <Globe className="w-4 h-4" aria-hidden="true" />
                          {svcDom ? "Edit domain…" : "Add domain…"}
                        </OgMenuItem>
                      )}
                    </ContainerRowActions>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </OgTable>
      )}
      </section>}

      {linkedDbs.length > 0 && (
        <section className="flex flex-col gap-3">
          <SectionTitle icon={<Database className="w-3.5 h-3.5 text-ok" />}>Databases</SectionTitle>
          <div className="flex flex-wrap gap-2">
            {linkedDbs.map((d) => <DatabaseChip key={d.id} db={d} />)}
          </div>
        </section>
      )}

      <section className="flex flex-col gap-3">
        <SectionTitle icon={<Zap className="w-3.5 h-3.5 text-primary" />}>Builds</SectionTitle>
        <StageMatrix
          deployments={deployments}
          onSelectStage={(depId, idx) => {
            stageLogCtrl.current?.abort();
            const ctrl = new AbortController();
            stageLogCtrl.current = ctrl;
            api<{ stage: { name: string; status: string; error?: string }; text: string }>(
              "GET",
              `/api/deployments/${depId}/log?stage=${idx}`,
              undefined,
              ctrl.signal
            )
              .then((r) => {
                if (!ctrl.signal.aborted) {
                  onShowLogs(`${r.stage.name} · ${r.stage.status}${r.stage.error ? " · " + r.stage.error : ""}`, r.text || "(no output)");
                }
              })
              .catch((ex) => {
                if (!ctrl.signal.aborted) onToast(ex instanceof Error ? ex.message : String(ex), true);
              });
          }}
        />
        <p className="text-xs text-muted">
          Stages come from <span className="font-mono">veronica.yml</span> in the repo when present. Click any cell to inspect that stage's log.
        </p>
      </section>

      <SafeDialog
        busy={busy === "domain"}
        open={!!domEdit}
        onOpenChange={(open) => !open && setDomEdit(null)}
        title={`Domain for ${domEdit?.svc ?? ""}`}
        footer={
          <>
            <OgButton data-og-close disabled={busy === "domain"}>Cancel</OgButton>
            <OgButton type="submit" form="svc-domain" variant="primary" loading={busy === "domain"}>Save domain</OgButton>
          </>
        }
      >
        <form
          id="svc-domain"
          onSubmit={(e) => {
            e.preventDefault();
            if (domEdit) saveDomain(domEdit.svc, domEdit.value);
          }}
        >
          <OgInput
            ref={dialogFocus}
            label="Domain"
            hint="Leave empty to remove the domain."
            placeholder="api.example.com"
            autoCapitalize="none"
            spellCheck={false}
            value={domEdit?.value ?? ""}
            error={domEdit?.err}
            onChange={(e) => domEdit && setDomEdit({ svc: domEdit.svc, value: e.target.value })}
          />
        </form>
      </SafeDialog>
    </div>
  );
}
