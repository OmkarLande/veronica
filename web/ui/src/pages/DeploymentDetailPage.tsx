import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { OgAlert } from "@og-ui/react";
import { ServerChip, StatusDot } from "@/components/EntityChips";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { PipelineBar } from "@/components/StageView";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { api } from "@/lib/api";
import { useStreamer } from "@/lib/streamer";
import { ago, cn, duration, shortHash } from "@/lib/utils";
import type { Deployment, Project, ServerItem, Stage } from "@/types";

export function DeploymentDetailPage({
  id,
  onToast,
}: {
  id: string;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const [dep, setDep] = useState<Deployment | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [servers, setServers] = useState<ServerItem[]>([]);
  const [activeStage, setActiveStage] = useState(-1);
  const [logText, setLogText] = useState("");
  const [done, setDone] = useState(false);
  const [err, setErr] = useState("");
  const st = useStreamer();

  const offsetRef = useRef(0);
  const logBoxRef = useRef<HTMLPreElement | null>(null);
  const activeStageRef = useRef(-1);
  activeStageRef.current = activeStage;

  useEffect(() => {
    offsetRef.current = 0;
    setLogText("");
    setDone(false);
    setActiveStage(-1);
    setDep(null);
    setErr("");

    const ctrl = new AbortController();
    Promise.all([
      api<Project[]>("GET", "/api/projects", undefined, ctrl.signal).catch(() => []),
      api<{ servers: ServerItem[] }>("GET", "/api/servers", undefined, ctrl.signal)
        .then((r) => r.servers)
        .catch(() => []),
    ]).then(([ps, srvs]) => {
      if (ctrl.signal.aborted) return;
      setProjects(ps);
      setServers(srvs);
    });

    let timer: number | undefined;
    const tick = async () => {
      try {
        const r = await api<{ deployment: Deployment; chunk: string; offset: number; done: boolean }>(
          "GET",
          `/api/deployments/${id}/log?offset=${offsetRef.current}`,
          undefined,
          ctrl.signal
        );
        if (ctrl.signal.aborted) return;
        setDep(r.deployment);
        setDone(r.done);
        offsetRef.current = r.offset;

        if (activeStageRef.current === -1 && r.chunk) {
          const box = logBoxRef.current;
          const atBottom = !box || box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
          setLogText((prev) => prev + r.chunk);
          if (atBottom) {
            requestAnimationFrame(() => {
              if (logBoxRef.current) logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
            });
          }
        } else if (activeStageRef.current >= 0) {
          const sr = await api<{ stage: Stage; text: string }>(
            "GET",
            `/api/deployments/${id}/log?stage=${activeStageRef.current}`,
            undefined,
            ctrl.signal
          );
          if (!ctrl.signal.aborted) {
            setLogText(
              `▶ ${sr.stage.name} · ${sr.stage.status}${sr.stage.error ? " · " + sr.stage.error : ""}\n${sr.text || "(no output)"}`
            );
          }
        }

        if (!r.done) {
          timer = window.setTimeout(tick, 1500);
        }
      } catch (ex) {
        if (!ctrl.signal.aborted) setErr(ex instanceof Error ? ex.message : String(ex));
      }
    };

    tick();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [id]);

  const selectStage = async (idx: number) => {
    setActiveStage(idx);
    if (idx === -1) {
      offsetRef.current = 0;
      setLogText("");
      const r = await api<{ chunk: string; offset: number }>("GET", `/api/deployments/${id}/log?offset=0`);
      offsetRef.current = r.offset;
      setLogText(r.chunk || "");
    } else {
      const sr = await api<{ stage: Stage; text: string }>("GET", `/api/deployments/${id}/log?stage=${idx}`);
      setLogText(
        `▶ ${sr.stage.name} · ${sr.stage.status}${sr.stage.error ? " · " + sr.stage.error : ""}\n${sr.text || "(no output)"}`
      );
    }
  };

  if (err) return <OgAlert variant="danger" title="Deployment unavailable">{err}</OgAlert>;
  if (!dep) return <PageSkeleton cards={2} />;

  const projectName = projects.find((p) => p.id === dep.projectId)?.name || "project";

  return (
    <div>
      <PageHeader
        title={
          <span>
            {projectName} <span className="font-mono">#{dep.number || "?"}</span>
          </span>
        }
        micro="PIPELINE RUN"
        breadcrumbs={
          <>
            <span className="og-breadcrumb__item">
              <a href="#/projects" className="og-breadcrumb__link">Projects</a>
            </span>
            <span className="og-breadcrumb__sep" aria-hidden="true">/</span>
            <span className="og-breadcrumb__item">
              <a href={`#/projects/${dep.projectId}`} className="og-breadcrumb__link">{projectName}</a>
            </span>
            <span className="og-breadcrumb__sep" aria-hidden="true">/</span>
            <span className="og-breadcrumb__item">
              <span className="og-breadcrumb__link font-mono" aria-current="page">#{dep.number || "?"}</span>
            </span>
          </>
        }
        sub={
          <>
            <ServerChip serverId={dep.serverId} servers={servers} />
            <Badge>{dep.mode || "image"}</Badge>
            <Badge>{dep.pipeline || (done ? "default" : "…")} pipeline</Badge>
            <span>
              {dep.trigger}
              {dep.by ? ` by ${st.user(dep.by)}` : ""} · started {ago(dep.createdAt)}
            </span>
          </>
        }
        actions={
          <>
            {!done && (
              <Button
                variant="danger"
                onClick={async () => {
                  await api("POST", `/api/deployments/${dep.id}/cancel`);
                  onToast("Cancelling…");
                }}
              >
                Cancel
              </Button>
            )}
            <Button
              onClick={async () => {
                await navigator.clipboard.writeText(logText);
                onToast("Logs copied");
              }}
            >
              <Copy className="w-3.5 h-3.5" />
              Copy logs
            </Button>
          </>
        }
      />

      <Card>
        <dl className="grid grid-cols-[130px_1fr] gap-y-2 gap-x-3 text-[13px] m-0">
          <dt className="text-muted">Status</dt>
          <dd className="m-0 flex items-center gap-2 flex-wrap">
            <StatusDot state={dep.status} pulse />
            {dep.error && <span className="text-xs text-bad">{dep.error}</span>}
          </dd>
          <dt className="text-muted">Branch · commit</dt>
          <dd className="m-0">
            <span className="font-mono text-xs">
              {dep.branch || "—"}
              {dep.ref ? ` @ ${dep.ref}` : ""} · {shortHash(dep.commit)}
            </span>{" "}
            {dep.message}
          </dd>
          {dep.envKeys && dep.envKeys.length > 0 && (
            <>
              <dt className="text-muted">Parameters</dt>
              <dd className="m-0 font-mono text-xs">env: {dep.envKeys.join(", ")}</dd>
            </>
          )}
          {dep.image && (
            <>
              <dt className="text-muted">Image</dt>
              <dd className="m-0 font-mono text-xs">{st.repo(dep.image)}</dd>
            </>
          )}
          <dt className="text-muted">Duration</dt>
          <dd className="m-0 font-mono text-xs">{duration(dep) || "…"}</dd>
        </dl>
      </Card>

      <PipelineBar deployment={dep} activeStage={activeStage} onSelect={selectStage} />

      <pre
        ref={logBoxRef}
        className="og-code-block og-code-block--terminal m-0 rounded-2xl p-4 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap break-words max-h-[70vh] overflow-y-auto"
      >
        {(logText || "(waiting for output…)").split("\n").map((line, i) => (
          <div
            key={i}
            className={cn(
              line.startsWith("▶") && "text-arc font-semibold",
              line.startsWith("✖") && "text-bad font-semibold",
              line.startsWith("✔") && "text-ok font-semibold"
            )}
          >
            {line || " "}
          </div>
        ))}
      </pre>
    </div>
  );
}
