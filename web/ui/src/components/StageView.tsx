import { OgEmptyState } from "@og-ui/react";
import { StatusDot } from "@/components/EntityChips";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ago, cn, shortHash, stageDuration } from "@/lib/utils";
import type { Deployment, Stage } from "@/types";

const stageIcon: Record<string, string> = {
  success: "✔",
  failed: "✖",
  running: "◉",
  pending: "·",
  skipped: "–",
  restored: "↺",
};

const stageCellCls: Record<string, string> = {
  success: "bg-ok/15 text-ok",
  failed: "bg-bad/15 text-bad",
  running: "bg-arc/15 text-arc animate-vero-pulse",
  restored: "bg-gold/15 text-gold",
  skipped: "bg-muted/10 text-muted",
  pending: "bg-muted/10 text-muted",
};

export function StageMatrix({
  deployments,
  onSelectStage,
}: {
  deployments: Deployment[];
  onSelectStage: (deploymentId: string, stageIndex: number) => void;
}) {
  if (!deployments.length) {
    return (
      <OgEmptyState
        compact
        title="No builds yet"
        description="Hit Build to run the pipeline."
      />
    );
  }

  const cols: string[] = [];
  for (const d of deployments) {
    for (const st of d.stages || []) {
      if (!cols.includes(st.name)) cols.push(st.name);
    }
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="min-w-[220px]">Build</TableHead>
          <TableHead>Trigger</TableHead>
          {cols.map((c) => (
            <TableHead key={c} className="text-center min-w-[92px]">
              {c}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {deployments.map((d) => {
          const byName = new Map<string, [Stage, number]>();
          (d.stages || []).forEach((st, i) => byName.set(st.name, [st, i]));
          return (
            <TableRow key={d.id}>
              <TableCell className="min-w-[220px]">
                <div className="flex items-center gap-2">
                  <a href={`#/deployments/${d.id}`} className="font-mono font-bold text-arc hover:underline">
                    #{d.number || "?"}
                  </a>
                  <StatusDot state={d.status} pulse />
                </div>
                <div className="font-mono text-[11.5px] text-muted mt-0.5">
                  {d.branch || ""}
                  {d.commit ? ` · ${shortHash(d.commit)}` : ""}
                </div>
                {d.message && <div className="text-xs text-muted truncate max-w-[260px]">{d.message}</div>}
              </TableCell>
              <TableCell className="text-xs whitespace-nowrap">
                <Badge>{d.trigger}</Badge>
                {d.by && <div className="text-muted mt-1">{d.by}</div>}
                <div className="text-muted">{ago(d.createdAt)}</div>
              </TableCell>
              {cols.map((c) => {
                const hit = byName.get(c);
                if (!hit) return <TableCell key={c} className="border-l border-border bg-transparent" />;
                const [st, idx] = hit;
                return (
                  <TableCell
                    key={c}
                    onClick={() => onSelectStage(d.id, idx)}
                    title={st.error || st.status}
                    className={cn(
                      "border-l border-border text-center cursor-pointer px-2 py-2 hover:outline-2 hover:outline-arc hover:-outline-offset-2",
                      stageCellCls[st.status] || "bg-muted/10 text-muted"
                    )}
                  >
                    <span className="block text-[13px]">{stageIcon[st.status] || ""}</span>
                    <span className="font-mono text-[11px] opacity-85">{stageDuration(st)}</span>
                  </TableCell>
                );
              })}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

const pStageCls: Record<string, string> = {
  success: "border-ok/40 bg-ok/12",
  failed: "border-bad/45 bg-bad/12",
  running: "border-arc/60 bg-arc/15 animate-vero-pulse",
  restored: "border-gold/45 bg-gold/12",
  skipped: "opacity-55",
  pending: "opacity-55",
};

export function PipelineBar({
  deployment,
  activeStage,
  onSelect,
}: {
  deployment: Deployment;
  activeStage: number;
  onSelect: (idx: number) => void;
}) {
  const stages = deployment.stages || [];
  return (
    <div className="flex items-stretch gap-1.5 flex-wrap my-3.5">
      {stages.map((st, i) => (
        <div key={`${st.name}-${i}`} className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onSelect(i)}
            title={st.error || ""}
            className={cn(
              "og-surface flex flex-col gap-0.5 min-w-[96px] px-3 py-2 rounded-[10px] border border-border text-foreground text-left cursor-pointer transition-colors",
              pStageCls[st.status],
              activeStage === i && "outline-2 outline-arc outline-offset-1"
            )}
          >
            <span className="font-semibold text-[13px] whitespace-nowrap">
              {stageIcon[st.status] || ""} {st.name}
            </span>
            <span className="font-mono text-[11px] text-muted">{stageDuration(st) || st.status}</span>
          </button>
          {i < stages.length - 1 && <span className="text-muted text-sm">→</span>}
        </div>
      ))}
      <button
        type="button"
        onClick={() => onSelect(-1)}
        className={cn(
          "og-surface ml-auto flex flex-col justify-center min-w-[110px] px-3.5 py-2 rounded-[10px] border border-border text-foreground text-left cursor-pointer font-semibold text-[13px] transition-colors",
          activeStage === -1 && "outline-2 outline-arc outline-offset-1"
        )}
      >
        Full console
      </button>
    </div>
  );
}
