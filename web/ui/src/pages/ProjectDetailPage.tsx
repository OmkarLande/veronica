import { useCallback, useEffect, useState } from "react";
import { OgAlert, OgEmptyState } from "@og-ui/react";
import {
  Box,
  Database,
  ExternalLink,
  GitBranch,
  Globe,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Server,
  Settings,
  Square,
  Terminal,
  Trash2,
  Webhook,
  Zap,
} from "lucide-react";
import { DatabaseChip, ServerChip, StatusDot } from "@/components/EntityChips";
import { EnvVarsSection } from "@/components/EnvVarsSection";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { StageMatrix } from "@/components/StageView";
import { BrandIcon } from "@/components/TechIcon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, loadTopology, serverNameOf } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { matchContainer, normServer, projectContainers, projectDatabases } from "@/lib/graph";
import { useStreamer } from "@/lib/streamer";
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
  onBuildProject: (p: Project) => void;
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
  const [domEdit, setDomEdit] = useState<{ svc: string; value: string } | null>(null);
  const [err, setErr] = useState("");

  const load = useCallback(async (signal?: AbortSignal) => {
    const [d, t, h] = await Promise.all([
      api<ProjectDetailResp>("GET", `/api/projects/${id}`, undefined, signal),
      loadTopology(signal),
      api<HealthCheck[]>("GET", "/api/health", undefined, signal).catch(() => [] as HealthCheck[]),
    ]);
    if (signal?.aborted) return;
    setHealth(h.filter((c) => c.key.startsWith(`project:${id}:`)));
    setDetail(d);
    setGraph(t.graph);

    const p = d.project;
    if (p.mode === "compose" && d.commits.length > 1) setRollbackVal(d.commits[1].commit);
    else if (p.mode !== "compose" && d.images.length) setRollbackVal(p.currentImage || d.images[0]);

    const sid = normServer(p.serverId);
    setCtrErr("");
    setContainers(null);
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
        if (!signal?.aborted) setContainers(cs || []);
      })
      .catch((ex) => {
        if (!signal?.aborted) {
          setCtrErr(
            timedOut
              ? `Timed out fetching containers from ${serverNameOf(p.serverId, t.graph.servers)}`
              : ex instanceof Error
              ? ex.message
              : String(ex)
          );
        }
      })
      .finally(() => {
        window.clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onParentAbort);
      });
  }, [id]);

  useEffect(() => {
    const ctrl = new AbortController();
    setErr("");
    load(ctrl.signal).catch((ex) => {
      if (!ctrl.signal.aborted) setErr(ex instanceof Error ? ex.message : String(ex));
    });
    return () => ctrl.abort();
  }, [load, refreshKey]);

  useEffect(() => {
    if (!detail) return;
    if (!detail.deployments.some((d) => d.status === "running" || d.status === "queued")) return;
    const t = window.setTimeout(() => load().catch(() => {}), 4000);
    return () => clearTimeout(t);
  }, [detail, load]);

  if (err) {
    return (
      <OgAlert variant="danger" role="alert" title="Could not load project">
        {err}
      </OgAlert>
    );
  }
  if (!detail) return <PageSkeleton cards={3} />;

  const { project: p, deployments, images, commits } = detail;
  const compose = p.mode === "compose";
  const sid = normServer(p.serverId);
  const matched = containers ? projectContainers(p, containers) : [];
  const linkedDbs = projectDatabases(p, graph.databases, matched);

  const handleDelete = async () => {
    const { confirmed } = await confirmDialog({
      title: `Delete project · ${p.name}`,
      description: "This removes the project and stops its container.",
      confirmText: p.name,
      confirmLabel: "Delete project",
      variant: "danger",
    });
    if (!confirmed) return;
    await api("DELETE", `/api/projects/${p.id}`);
    onToast("Project deleted");
    location.hash = "#/projects";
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
      variant: "gold",
    });
    if (!confirmed) return;
    const d = await api<Deployment>(
      "POST",
      `/api/projects/${p.id}/rollback`,
      compose ? { commit: rollbackVal } : { image: rollbackVal }
    );
    location.hash = `#/deployments/${d.id}`;
  };

  const ctrAction = async (name: string, op: "start" | "stop" | "restart") => {
    try {
      await api("POST", `/api/containers/${encodeURIComponent(name)}/${op}?server=${encodeURIComponent(sid)}`);
      onToast(`${name}: ${op} complete`);
      load().catch(() => {});
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    }
  };

  const openCtrLogs = async (name: string) => {
    try {
      const r = await api<{ logs: string }>("GET", `/api/containers/${encodeURIComponent(name)}/logs?server=${encodeURIComponent(sid)}`);
      onShowLogs(`Logs · ${name}`, r.logs);
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    }
  };

  const saveDomain = async (svc: string, value: string) => {
    const next = { ...(p.domains || {}) };
    const clean = value.trim();
    if (clean) next[svc] = clean;
    else delete next[svc];
    try {
      await api("PUT", `/api/projects/${p.id}/domains`, next);
      onToast(clean ? `Saved ${clean}` : "Domain cleared");
      setDomEdit(null);
      load().catch(() => {});
    } catch (ex) {
      onToast(ex instanceof Error ? ex.message : String(ex), true);
    }
  };

  return (
    <div>
      <PageHeader
        title={p.name}
        micro={compose ? "COMPOSE" : "IMAGE"}
        breadcrumbs={
          <>
            <span className="og-breadcrumb__item">
              <a href="#/projects" className="og-breadcrumb__link">Projects</a>
            </span>
            <span className="og-breadcrumb__sep" aria-hidden="true">/</span>
            <span className="og-breadcrumb__item">
              <span className="og-breadcrumb__link" aria-current="page">{p.name}</span>
            </span>
          </>
        }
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
            <Button variant="primary" shine onClick={() => onBuildProject(p)}>
              <Zap className="w-3.5 h-3.5" />
              Build
            </Button>
            <Button onClick={() => onBuildOptions(p)} title="Build a specific branch or commit">
              Options
            </Button>
            <Button variant="gold" onClick={() => onOpenWebhook(p.id)}>
              <Webhook className="w-3.5 h-3.5" />
              Webhook
            </Button>
            <Button onClick={() => onEditProject(p)}>
              <Settings className="w-3.5 h-3.5" />
              Settings
            </Button>
            <Button variant="danger" onClick={handleDelete}>
              <Trash2 className="w-3.5 h-3.5" />
              Delete
            </Button>
          </>
        }
      />

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {compose ? (
          <Card>
            <CardHeader>
              <CardTitle><Server className="w-4 h-4 text-arc" />On {serverNameOf(p.serverId, graph.servers)}</CardTitle>
            </CardHeader>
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
          </Card>
        ) : (
          <Card>
            <CardHeader>
              <CardTitle><Box className="w-4 h-4 text-arc" />Live Runtime</CardTitle>
            </CardHeader>
            <dl className="grid grid-cols-[110px_1fr] gap-y-2 gap-x-3 text-[13px] m-0">
              <dt className="text-muted">Container</dt>
              <dd className="m-0 font-mono text-xs break-all">{p.current || "—"}</dd>
              <dt className="text-muted">Image</dt>
              <dd className="m-0 font-mono text-xs break-all">{p.currentImage || "—"}</dd>
              <dt className="text-muted">Port</dt>
              <dd className="m-0">{p.port || "—"}</dd>
            </dl>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle><GitBranch className="w-4 h-4 text-gold" />Pipeline Config</CardTitle>
          </CardHeader>
          <dl className="grid grid-cols-[100px_1fr] gap-y-2 gap-x-3 text-[13px] m-0">
            <dt className="text-muted">Branch</dt>
            <dd className="m-0 font-mono text-xs">{p.branch}</dd>
            <dt className="text-muted">Tests</dt>
            <dd className="m-0 font-mono text-xs break-all">
              {p.testCommand ? `${p.testImage} → ${p.testCommand}` : "skipped"}
            </dd>
            <dt className="text-muted">Auto-deploy</dt>
            <dd className="m-0">{p.autoDeploy ? <Badge variant="ok">on push</Badge> : <Badge>manual only</Badge>}</dd>
            <dt className="text-muted">Health</dt>
            <dd className="m-0 flex flex-wrap gap-1.5">
              {health.length === 0 ? (
                <span className="text-xs text-muted">{p.healthUrl ? "waiting for first check" : "no URL set"}</span>
              ) : (
                health.map((c) => (
                  <Badge key={c.key} variant={c.status === "ok" ? "ok" : c.status === "down" ? "bad" : "default"} title={c.detail}>
                    {c.kind === "url" ? "URL" : "container"} · {c.status}
                  </Badge>
                ))
              )}
            </dd>
            <dt className="text-muted">Env vars</dt>
            <dd className="m-0 text-xs">{p.envKeys?.length || "none"}</dd>
          </dl>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle><RotateCcw className="w-4 h-4 text-primary" />Rollback</CardTitle>
          </CardHeader>
          <p className="text-xs text-muted mb-3">
            {compose ? "Reset checkout to an earlier deployed commit and rebuild." : "Redeploy a previous build without rebuilding."}
          </p>
          {compose ? (
            commits.length > 1 ? (
              <div className="space-y-3">
                <Select value={rollbackVal} onChange={(e) => setRollbackVal(e.target.value)}>
                  {commits.slice(1).map((c) => (
                    <option key={c.commit} value={c.commit}>
                      {c.commit.slice(0, 7)} · {c.message}
                    </option>
                  ))}
                </Select>
                <Button size="sm" onClick={handleRollback}>Roll back</Button>
              </div>
            ) : (
              <p className="text-xs text-muted m-0">Deploy at least one more revision to enable rollback.</p>
            )
          ) : images.length ? (
            <div className="space-y-3">
              <Select value={rollbackVal} onChange={(e) => setRollbackVal(e.target.value)}>
                {images.map((img) => (
                  <option key={img} value={img}>{img}</option>
                ))}
              </Select>
              <Button size="sm" onClick={handleRollback}>Roll back</Button>
            </div>
          ) : (
            <p className="text-xs text-muted m-0">No previous images yet.</p>
          )}
        </Card>
      </div>

      <EnvVarsSection
        projectId={p.id}
        keys={p.envKeys || []}
        onChanged={() => load().catch(() => {})}
        onToast={onToast}
      />

      <SectionTitle icon={<Box className="w-3.5 h-3.5 text-arc" />}>
        Connected Containers on {serverNameOf(p.serverId, graph.servers)}
      </SectionTitle>
      {ctrErr ? (
        <OgAlert variant="warning" title={`Could not reach ${serverNameOf(p.serverId, graph.servers)}`}>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span>{ctrErr}</span>
            <Button size="xs" onClick={() => load().catch(() => {})}>
              <RefreshCw className="w-3 h-3" />
              Retry
            </Button>
          </div>
        </OgAlert>
      ) : containers === null ? (
        <PageSkeleton cards={1} />
      ) : matched.length === 0 ? (
        <OgEmptyState
          compact
          title="No containers matched"
          description="No running or stopped containers matched for this project."
          actions={<a href={`#/containers/${sid}`} className="og-button og-button--sm">Browse all containers →</a>}
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Container</TableHead>
              <TableHead>Service</TableHead>
              <TableHead>Domain</TableHead>
              <TableHead>Image</TableHead>
              <TableHead>State</TableHead>
              <TableHead className="og-table__num">CPU</TableHead>
              <TableHead className="og-table__num">Memory</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {matched.map(({ container: c, link }) => {
              const full = matchContainer(c, sid, graph);
              const svcDom = link.composeService ? p.domains?.[link.composeService] : undefined;
              return (
                <TableRow key={c.id}>
                  <TableCell>
                    <strong>{c.name || c.id?.slice(0, 12) || "unnamed"}</strong>
                    <div className="text-xs text-muted">{c.status}</div>
                  </TableCell>
                  <TableCell>
                    {link.composeService ? <Badge variant="arc">{link.composeService}</Badge> : <span className="text-muted">—</span>}
                  </TableCell>
                  <TableCell>
                    {!link.composeService ? (
                      <span className="text-muted">—</span>
                    ) : domEdit?.svc === link.composeService ? (
                      <form
                        className="flex items-center gap-1.5"
                        onSubmit={(e) => {
                          e.preventDefault();
                          saveDomain(domEdit.svc, domEdit.value);
                        }}
                      >
                        <Input
                          autoFocus
                          className="!h-8 w-44 text-xs"
                          placeholder="api.example.com"
                          value={domEdit.value}
                          onChange={(e) => setDomEdit({ svc: domEdit.svc, value: e.target.value })}
                          onKeyDown={(e) => e.key === "Escape" && setDomEdit(null)}
                        />
                        <Button size="sm" type="submit">Save</Button>
                        <Button size="sm" type="button" onClick={() => setDomEdit(null)}>Cancel</Button>
                      </form>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        {svcDom ? (
                          <a
                            className="text-arc text-xs inline-flex items-center gap-1 hover:underline"
                            href={`https://${svcDom}`}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {st.domain(svcDom)}
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : null}
                        <Button
                          size="sm"
                          title={svcDom ? "Edit domain" : "Add domain"}
                          onClick={() => setDomEdit({ svc: link.composeService!, value: svcDom || "" })}
                        >
                          {svcDom ? <Pencil className="w-3 h-3" /> : "+ Domain"}
                        </Button>
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{c.image}</TableCell>
                  <TableCell><StatusDot state={c.state} /></TableCell>
                  <TableCell className="og-table__num font-mono text-xs whitespace-nowrap">{c.cpu || "—"}</TableCell>
                  <TableCell className="og-table__num font-mono text-xs whitespace-nowrap">{c.mem || "—"}</TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-1.5 flex-wrap">
                      {full.databases.map((d) => <DatabaseChip key={d.id} db={d} />)}
                      {full.databases.length === 0 && full.dbCandidate && (
                        <Button
                          size="sm"
                          variant="gold"
                          onClick={() => onConnectDbContainer({ container: c.name, serverId: sid, kind: full.dbCandidate! })}
                        >
                          + Connect DB
                        </Button>
                      )}
                      <Button size="sm" onClick={() => openCtrLogs(c.name)}>
                        <Terminal className="w-3 h-3" />
                        Logs
                      </Button>
                      {c.state === "running" ? (
                        <>
                          <Button size="sm" onClick={() => ctrAction(c.name, "restart")} title="Restart">
                            <RotateCcw className="w-3 h-3" />
                          </Button>
                          <Button size="sm" variant="danger" onClick={() => ctrAction(c.name, "stop")} title="Stop">
                            <Square className="w-3 h-3" />
                          </Button>
                        </>
                      ) : (
                        <Button size="sm" onClick={() => ctrAction(c.name, "start")} title="Start">
                          <Play className="w-3 h-3" />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}

      {linkedDbs.length > 0 && (
        <>
          <SectionTitle icon={<Database className="w-3.5 h-3.5 text-ok" />}>Connected Databases</SectionTitle>
          <div className="flex flex-wrap gap-2">
            {linkedDbs.map((d) => <DatabaseChip key={d.id} db={d} />)}
          </div>
        </>
      )}

      <SectionTitle icon={<Zap className="w-3.5 h-3.5 text-primary" />}>Stage View</SectionTitle>
      <StageMatrix
        deployments={deployments}
        onSelectStage={(depId, idx) => {
          api<{ stage: { name: string; status: string; error?: string }; text: string }>(
            "GET",
            `/api/deployments/${depId}/log?stage=${idx}`
          )
            .then((r) =>
              onShowLogs(`${r.stage.name} · ${r.stage.status}${r.stage.error ? " · " + r.stage.error : ""}`, r.text || "(no output)")
            )
            .catch((ex) => onToast(ex instanceof Error ? ex.message : String(ex), true));
        }}
      />
      <p className="text-xs text-muted mt-2">
        Stages come from <span className="font-mono">veronica.yml</span> in the repo when present. Click any cell to inspect that stage's log.
      </p>
    </div>
  );
}
