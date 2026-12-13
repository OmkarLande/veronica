import { OgChip } from "@og-ui/react";
import { Server } from "lucide-react";
import { DatabaseChip, ProjectChip, ServiceChip } from "@/components/EntityChips";
import { Badge } from "@/components/ui/badge";
import { normServer } from "@/lib/graph";
import { useStreamer } from "@/lib/streamer";
import { cn } from "@/lib/utils";
import type { Container, TopologyGraph } from "@/types";

export function FleetTopology({
  graph,
  serverContainers,
}: {
  graph: TopologyGraph;
  serverContainers: Map<string, Container[] | null>;
}) {
  const st = useStreamer();

  if (!graph.servers.length) {
    return <div className="py-6 text-center text-xs text-muted">No servers registered.</div>;
  }

  return (
    <div className="flex flex-col gap-2.5">
      {graph.servers.map((sv) => {
        const sid = normServer(sv.id);
        const sProjects = graph.projects.filter((p) => normServer(p.serverId) === sid);
        const sServices = graph.services.filter((s) => normServer(s.serverId) === sid);
        const sDbs = graph.databases.filter((d) => normServer(d.serverId) === sid);
        const ctrs = serverContainers.get(sid);
        const running = Array.isArray(ctrs) ? ctrs.filter((c) => c.state === "running").length : null;
        const total = Array.isArray(ctrs) ? ctrs.length : null;
        const unreachable = ctrs === null;
        const hasAny = sProjects.length + sServices.length + sDbs.length > 0;

        return (
          <div key={sv.id} className="og-surface og-surface--inset !rounded-[var(--og-radius-md)] p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <a href={`#/containers/${sid}`} className="inline-flex items-center gap-2 text-[13px] font-semibold text-foreground hover:text-arc">
                <span
                  className={cn(
                    "w-2 h-2 rounded-full",
                    unreachable
                      ? "bg-[var(--og-color-danger)]"
                      : total === null
                      ? "bg-muted"
                      : running! > 0
                      ? "bg-[var(--og-color-success)]"
                      : "bg-[var(--og-color-warning)]"
                  )}
                />
                <Server className="w-3.5 h-3.5 text-muted" />
                <span>{sv.local ? "local" : sv.name}</span>
                {sv.local ? (
                  <Badge variant="arc" className="text-[10px]">control</Badge>
                ) : (
                  <span className="font-mono text-[11px] font-normal text-muted">{st.host(sv.host)}</span>
                )}
              </a>
              <OgChip
                href={`#/containers/${sid}`}
                variant={unreachable ? "danger" : total !== null ? "success" : undefined}
                dot={unreachable || total !== null}
                className="font-mono"
              >
                {unreachable ? "unreachable" : total !== null ? `${running}/${total} up` : "containers →"}
              </OgChip>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {hasAny ? (
                <>
                  {sProjects.map((p) => <ProjectChip key={p.id} project={p} />)}
                  {sServices.map((s) => <ServiceChip key={s.id} service={s} />)}
                  {sDbs.map((d) => <DatabaseChip key={d.id} db={d} />)}
                </>
              ) : (
                <span className="text-xs text-muted">No attached projects, services or databases</span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
