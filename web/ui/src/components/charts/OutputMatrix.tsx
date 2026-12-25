import { useEffect, useRef } from "react";
import gsap from "gsap";
import { cn } from "@/lib/utils";
import type { Deployment, Project } from "@/types";

export function OutputMatrix({
  projects,
  deployments,
}: {
  projects: Project[];
  deployments: Deployment[];
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const list = projects.slice(0, 6);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const mm = gsap.matchMedia();
    mm.add("(prefers-reduced-motion: no-preference)", () => {
      const cells = root.querySelectorAll(".vero-matrix-cell");
      if (!cells.length) return;
      gsap.fromTo(
        cells,
        { scale: 0.84, opacity: 0 },
        {
          scale: 1,
          opacity: 1,
          duration: 0.28,
          stagger: 0.015,
          ease: "back.out(1.7)",
          clearProps: "transform,opacity",
        }
      );
    });
    return () => mm.revert();
  }, [projects, deployments]);

  if (!list.length) {
    return <div className="py-6 text-center text-xs text-muted">No projects yet. Create one to populate the matrix.</div>;
  }

  const byProject = new Map<string, Deployment[]>();
  for (const d of deployments) {
    const arr = byProject.get(d.projectId) || [];
    arr.push(d);
    byProject.set(d.projectId, arr);
  }

  const slots = ["B-5", "B-4", "B-3", "B-2", "B-1", "Last"];

  return (
    <div ref={rootRef} className="flex flex-col gap-2">
      {list.map((p) => {
        const deps = (byProject.get(p.id) || []).slice(0, 6).reverse();
        const padded: Array<Deployment | null> = Array(Math.max(0, 6 - deps.length)).fill(null).concat(deps);
        return (
          <div key={p.id} className="grid grid-cols-[96px_1fr] items-center gap-3">
            <a href={`#/projects/${p.id}`} title={p.name} className="text-xs text-muted-fg hover:text-primary truncate">
              {p.name}
            </a>
            <div className="grid grid-cols-6 gap-2">
              {padded.map((d, idx) => {
                if (!d) {
                  return (
                    <span
                      key={idx}
                      title="No build"
                      className="vero-matrix-cell h-[22px] rounded-[var(--og-radius-sm)] border border-[var(--og-surface-inset-border)] bg-[var(--og-surface-inset-fill)] block opacity-55"
                    />
                  );
                }
                const cls =
                  d.status === "success"
                    ? "bg-[var(--og-color-success)]"
                    : d.status === "failed"
                    ? "bg-[var(--og-color-danger)]"
                    : d.status === "running" || d.status === "queued"
                    ? "bg-[var(--og-palette-6)] animate-vero-pulse"
                    : "bg-[var(--og-surface-inset-fill)]";
                const tip = `#${d.number || "?"} · ${d.status}${d.commit ? " · " + d.commit.slice(0, 7) : ""}`;
                return (
                  <a
                    key={d.id}
                    href={`#/deployments/${d.id}`}
                    title={tip}
                    aria-label={`${p.name} build ${tip}`}
                    className={cn(
                      "vero-matrix-cell h-[22px] rounded-[var(--og-radius-sm)] border border-transparent hover:border-[var(--og-color-focus-ring)] hover:scale-105 transition-transform grid place-items-center text-xs font-bold leading-none text-[var(--og-color-bg)]",
                      cls
                    )}
                  >
                    {d.status === "success" ? "✓" : d.status === "failed" ? "✕" : null}
                  </a>
                );
              })}
            </div>
          </div>
        );
      })}
      <div className="grid grid-cols-[96px_1fr] items-center gap-3 pt-1">
        <span />
        <div className="grid grid-cols-6 gap-2">
          {slots.map((s) => (
            <span key={s} className="text-center font-mono text-xs text-muted">
              {s}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
