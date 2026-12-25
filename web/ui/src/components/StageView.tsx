import { OgBadge, OgEmptyState, OgTable } from "@og-ui/react";
import { StatusDot } from "@/components/EntityChips";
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
    <OgTable>
      <thead>
        <tr>
          <th className="min-w-[220px]">Build</th>
          <th>Trigger</th>
          {cols.map((c) => (
            <th key={c} className="text-center min-w-[92px]">
              {c}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {deployments.map((d) => {
          const byName = new Map<string, [Stage, number]>();
          (d.stages || []).forEach((st, i) => byName.set(st.name, [st, i]));
          return (
            <tr key={d.id}>
              <td className="min-w-[220px] align-middle">
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <a href={`#/deployments/${d.id}`} className="font-mono font-bold text-arc hover:underline">
                      #{d.number || "?"}
                    </a>
                    <StatusDot state={d.status} pulse />
                  </div>
                  <div className="font-mono text-xs text-muted">
                    {d.branch || ""}
                    {d.commit ? ` · ${shortHash(d.commit)}` : ""}
                  </div>
                  {d.message && <div className="text-xs text-muted truncate max-w-[260px]">{d.message}</div>}
                </div>
              </td>
              <td className="text-xs whitespace-nowrap align-middle">
                <div className="flex flex-col items-start gap-1">
                  <OgBadge>{d.trigger}</OgBadge>
                  {d.by && <div className="text-muted">{d.by}</div>}
                  <div className="text-muted">{ago(d.createdAt)}</div>
                </div>
              </td>
              {cols.map((c) => {
                const hit = byName.get(c);
                if (!hit) return <td key={c} className="border-l border-border bg-transparent align-middle" />;
                const [st, idx] = hit;
                return (
                  <td key={c} className={cn("border-l border-border align-middle !p-0", stageCellCls[st.status] || "bg-muted/10 text-muted")}>
                    <button
                      type="button"
                      onClick={() => onSelectStage(d.id, idx)}
                      title={st.error || st.status}
                      aria-label={`Build ${d.number || "?"}, ${st.name}: ${st.status}. Show log`}
                      className="w-full min-h-14 px-2 py-2 text-center text-inherit cursor-pointer hover:outline-2 focus-visible:outline-2 outline-arc -outline-offset-2"
                    >
                      <span className="block text-[13px]" aria-hidden="true">{stageIcon[st.status] || ""}</span>
                      <span className="font-mono text-xs">{stageDuration(st) || st.status}</span>
                    </button>
                  </td>
                );
              })}
            </tr>
          );
        })}
      </tbody>
    </OgTable>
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
    <div className="flex items-stretch gap-2 flex-wrap">
      {stages.map((st, i) => (
        <div key={`${st.name}-${i}`} className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onSelect(i)}
            title={st.error || st.status}
            aria-pressed={activeStage === i}
            className={cn(
              "og-surface flex flex-col gap-1 min-w-[96px] px-3 py-2 rounded-[10px] border border-border text-foreground text-left cursor-pointer transition-colors",
              pStageCls[st.status],
              activeStage === i && "outline-2 outline-arc outline-offset-1"
            )}
          >
            <span className="font-semibold text-[13px] whitespace-nowrap">
              {stageIcon[st.status] || ""} {st.name}
            </span>
            <span className="font-mono text-xs text-muted">{stageDuration(st) || st.status}</span>
          </button>
          {i < stages.length - 1 && <span className="text-muted text-sm" aria-hidden="true">→</span>}
        </div>
      ))}
      <button
        type="button"
        onClick={() => onSelect(-1)}
        aria-pressed={activeStage === -1}
        className={cn(
          "og-surface ml-auto flex flex-col justify-center min-w-[110px] px-4 py-2 rounded-[10px] border border-border text-foreground text-left cursor-pointer font-semibold text-[13px] transition-colors",
          activeStage === -1 && "outline-2 outline-arc outline-offset-1"
        )}
      >
        Full console
      </button>
    </div>
  );
}
