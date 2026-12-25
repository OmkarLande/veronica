import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { OgAlert, OgBadge, OgButton, OgCard } from "@og-ui/react";
import { ServerChip, StatusDot } from "@/components/EntityChips";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { PipelineBar } from "@/components/StageView";
import { can, isAdmin } from "@/lib/access";
import { api } from "@/lib/api";
import { useStreamer } from "@/lib/streamer";
import { ago, cn, duration, errorText, shortHash } from "@/lib/utils";
import type { Deployment, Project, ServerItem, Stage } from "@/types";

const stageLog = ({ stage, text }: { stage: Stage; text: string }) =>
  `▶ ${stage.name} · ${stage.status}${stage.error ? " · " + stage.error : ""}\n${text || "(no output)"}`;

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
  const [retry, setRetry] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const st = useStreamer();

  const offsetRef = useRef(0);
  const logBoxRef = useRef<HTMLPreElement | null>(null);
  const activeStageRef = useRef(-1);
  activeStageRef.current = activeStage;
  const idRef = useRef(id);
  idRef.current = id;

  useEffect(() => {
    offsetRef.current = 0;
    setLogText("");
    setDone(false);
    setActiveStage(-1);
    setDep(null);
    setErr("");
    setCancelling(false);

    const ctrl = new AbortController();
    Promise.all([
      api<Project[]>("GET", "/api/projects", undefined, ctrl.signal).catch(() => []),
      isAdmin() ? api<{ servers: ServerItem[] }>("GET", "/api/servers", undefined, ctrl.signal)
        .then((r) => r.servers)
        .catch(() => []) : [],
    ]).then(([ps, srvs]) => {
      if (ctrl.signal.aborted) return;
      setProjects(ps);
      setServers(srvs);
    });

    let timer: number | undefined;
    let loaded = false;
    const tick = async () => {
      const from = offsetRef.current;
      try {
        const r = await api<{ deployment: Deployment; chunk: string; offset: number; done: boolean }>(
          "GET",
          `/api/deployments/${id}/log?offset=${from}`,
          undefined,
          ctrl.signal
        );
        if (ctrl.signal.aborted) return;
        loaded = true;
        setErr("");
        setDep(r.deployment);
        setDone(r.done);
        // The whole log was reloaded meanwhile, so this part is already in it
        const stale = offsetRef.current !== from;
        if (!stale) offsetRef.current = r.offset;

        if (activeStageRef.current === -1 && r.chunk && !stale) {
          const box = logBoxRef.current;
          const atBottom = !box || box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
          setLogText((prev) => prev + r.chunk);
          if (atBottom) {
            requestAnimationFrame(() => {
              if (logBoxRef.current) logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
            });
          }
        } else if (activeStageRef.current >= 0) {
          const stage = activeStageRef.current;
          const sr = await api<{ stage: Stage; text: string }>(
            "GET",
            `/api/deployments/${id}/log?stage=${stage}`,
            undefined,
            ctrl.signal
          );
          if (!ctrl.signal.aborted && activeStageRef.current === stage) {
            setLogText(stageLog(sr));
          }
        }

        if (!r.done) {
          timer = window.setTimeout(tick, 1500);
        }
      } catch (ex) {
        if (ctrl.signal.aborted) return;
        setErr(errorText(ex));
        // A dropped request should not end a live log, so keep trying once the page has shown something
        if (loaded) timer = window.setTimeout(tick, 5000);
      }
    };

    tick();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [id, retry]);

  const selectStage = async (idx: number) => {
    setActiveStage(idx);
    activeStageRef.current = idx;
    try {
      if (idx === -1) {
        const r = await api<{ chunk: string; offset: number }>("GET", `/api/deployments/${id}/log?offset=0`);
        if (activeStageRef.current !== idx || idRef.current !== id) return;
        offsetRef.current = r.offset;
        setLogText(r.chunk || "");
      } else {
        const sr = await api<{ stage: Stage; text: string }>("GET", `/api/deployments/${id}/log?stage=${idx}`);
        if (activeStageRef.current !== idx || idRef.current !== id) return;
        setLogText(stageLog(sr));
      }
    } catch (ex) {
      onToast(errorText(ex), true);
    }
  };

  const cancelBuild = async () => {
    setCancelling(true);
    try {
      await api("POST", `/api/deployments/${id}/cancel`);
      onToast("Cancelling…");
    } catch (ex) {
      setCancelling(false);
      onToast(errorText(ex), true);
    }
  };

  const copyLogs = async () => {
    try {
      await navigator.clipboard.writeText(logText);
      onToast("Logs copied");
    } catch {
      onToast("Could not copy. Your browser blocked access to the clipboard.", true);
    }
  };

  if (!dep) {
    if (!err) return <PageSkeleton cards={2} />;
    return (
      <OgAlert variant="danger" role="alert" title="Could not load this deployment">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="min-w-0 break-words">{err}</span>
          <OgButton size="sm" onClick={() => setRetry((n) => n + 1)}>Retry</OgButton>
        </div>
      </OgAlert>
    );
  }

  const projectName = projects.find((p) => p.id === dep.projectId)?.name || "project";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={
          <span>
            {projectName} <span className="font-mono">#{dep.number || "?"}</span>
          </span>
        }
        micro="PIPELINE RUN"
        breadcrumbs={[
          { label: "Projects", href: "#/projects" },
          { label: projectName, href: `#/projects/${dep.projectId}` },
          { label: <span className="font-mono">#{dep.number || "?"}</span> },
        ]}
        sub={
          <>
            <ServerChip serverId={dep.serverId} servers={servers} />
            <OgBadge>{dep.mode || "image"}</OgBadge>
            <OgBadge>{dep.pipeline || (done ? "default" : "…")} pipeline</OgBadge>
            <span>
              {dep.trigger}
              {dep.by ? ` by ${st.user(dep.by)}` : ""} · started {ago(dep.createdAt)}
            </span>
          </>
        }
        actions={
          <>
            {!done && can("project.deploy", dep.projectId) && (
              <OgButton variant="danger" loading={cancelling} onClick={cancelBuild}>
                Cancel build
              </OgButton>
            )}
            <OgButton onClick={copyLogs} disabled={!logText}>
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              Copy logs
            </OgButton>
          </>
        }
      />

      {err && (
        <OgAlert variant="warning" role="status" title="Lost the connection, trying again">
          {err}
        </OgAlert>
      )}

      <OgCard>
        <dl className="grid grid-cols-1 sm:grid-cols-[130px_minmax(0,1fr)] gap-y-2 gap-x-3 text-sm m-0 break-words">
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
              <dd className="m-0 font-mono text-xs break-all">{st.repo(dep.image)}</dd>
            </>
          )}
          <dt className="text-muted">Duration</dt>
          <dd className="m-0 font-mono text-xs">{duration(dep) || "…"}</dd>
        </dl>
      </OgCard>

      <PipelineBar deployment={dep} activeStage={activeStage} onSelect={selectStage} />

      <pre
        ref={logBoxRef}
        tabIndex={0}
        aria-label="Build log"
        className="og-code-block og-code-block--terminal m-0 rounded-2xl p-4 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap break-words max-h-[70vh] overflow-y-auto"
      >
        {(logText || (done ? "(no output)" : "(waiting for output…)")).split("\n").map((line, i) => (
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
