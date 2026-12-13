import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import type { Deployment } from "@/types";

interface DayBucket {
  key: string;
  label: string;
  total: number;
  ok: number;
  fail: number;
}

function splinePath(pts: Array<{ x: number; y: number }>): string {
  if (!pts.length) return "";
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i === 0 ? i : i - 1];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2 < pts.length ? i + 2 : i + 1];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

export function BuildFlowChart({ deployments }: { deployments: Deployment[] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const areaRef = useRef<SVGPathElement | null>(null);
  const totalRef = useRef<SVGPathElement | null>(null);
  const okRef = useRef<SVGPathElement | null>(null);

  const days: DayBucket[] = [];
  const now = new Date();
  const map = new Map<string, DayBucket>();
  for (let i = 9; i >= 0; i--) {
    const dt = new Date(now);
    dt.setDate(now.getDate() - i);
    const key = dt.toISOString().slice(0, 10);
    const label = dt.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    const entry = { key, label, total: 0, ok: 0, fail: 0 };
    days.push(entry);
    map.set(key, entry);
  }
  for (const d of deployments) {
    if (!d.createdAt || d.createdAt.startsWith("0001")) continue;
    const key = new Date(d.createdAt).toISOString().slice(0, 10);
    const b = map.get(key);
    if (b) {
      b.total += 1;
      if (d.status === "success") b.ok += 1;
      else if (d.status === "failed") b.fail += 1;
    }
  }

  const w = 520;
  const h = 185;
  const padL = 32;
  const padR = 14;
  const padT = 16;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxVal = Math.max(4, ...days.map((d) => d.total));
  const stepX = plotW / (days.length - 1);
  const yFor = (val: number) => padT + plotH - (val / maxVal) * plotH;

  const totalPts = days.map((d, i) => ({ x: padL + i * stepX, y: yFor(d.total) }));
  const okPts = days.map((d, i) => ({ x: padL + i * stepX, y: yFor(d.ok) }));
  const totalPath = splinePath(totalPts);
  const okPath = splinePath(okPts);
  const baseLineY = padT + plotH;
  const areaPath = `${okPath} L ${okPts[okPts.length - 1].x.toFixed(1)} ${baseLineY.toFixed(1)} L ${okPts[0].x.toFixed(1)} ${baseLineY.toFixed(1)} Z`;

  const yTicks = [0, Math.ceil(maxVal / 2), maxVal];
  const hovered = hoverIdx !== null ? days[hoverIdx] : null;

  useEffect(() => {
    const mm = gsap.matchMedia();
    mm.add("(prefers-reduced-motion: no-preference)", () => {
      for (const path of [totalRef.current, okRef.current]) {
        if (!path) continue;
        const len = path.getTotalLength();
        gsap.fromTo(
          path,
          { strokeDasharray: len, strokeDashoffset: len },
          { strokeDashoffset: 0, duration: 0.75, ease: "power2.out", clearProps: "strokeDasharray,strokeDashoffset" }
        );
      }
      if (areaRef.current) {
        gsap.fromTo(areaRef.current, { opacity: 0 }, { opacity: 1, duration: 0.65, delay: 0.12, ease: "power2.out" });
      }
    });
    return () => mm.revert();
  }, [deployments]);

  return (
    <div className="relative w-full">
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto block overflow-visible" role="img" aria-label="10-day deployment velocity">
        <defs>
          <linearGradient id="veroFlowArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--og-color-accent)" stopOpacity="0.35" />
            <stop offset="100%" stopColor="var(--og-color-accent)" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {yTicks.map((v) => {
          const y = yFor(v);
          return (
            <g key={v}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="var(--og-color-divider)" strokeWidth={1} strokeDasharray="3 4" />
              <text x={padL - 8} y={y + 3} textAnchor="end" fill="var(--og-color-text-muted)" className="font-mono text-[10px]">
                {v}
              </text>
            </g>
          );
        })}
        {[0, 3, 6, 9].map((idx) => (
          <text
            key={idx}
            x={padL + idx * stepX}
            y={h - 5}
            textAnchor="middle"
            fill="var(--og-color-text-muted)"
            className="font-mono text-[10px]"
          >
            {days[idx].label}
          </text>
        ))}
        <path ref={areaRef} d={areaPath} fill="url(#veroFlowArea)" />
        <path ref={totalRef} d={totalPath} fill="none" stroke="var(--og-palette-6)" strokeWidth={2} strokeOpacity={0.9} />
        <path ref={okRef} d={okPath} fill="none" stroke="var(--og-color-accent)" strokeWidth={2.5} />

        {days.map((d, i) => {
          const x = padL + i * stepX;
          const active = hoverIdx === i;
          return (
            <g
              key={d.key}
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
              className="cursor-crosshair"
            >
              {active && (
                <>
                  <line x1={x} y1={padT} x2={x} y2={baseLineY} stroke="var(--og-color-divider)" strokeWidth={1.5} strokeDasharray="3 3" />
                  <circle cx={x} cy={totalPts[i].y} r={3.5} fill="var(--og-color-bg)" stroke="var(--og-palette-6)" strokeWidth={2} />
                  <circle cx={x} cy={okPts[i].y} r={4} fill="var(--og-color-accent)" stroke="var(--og-color-accent-contrast)" strokeWidth={1.5} />
                </>
              )}
              <rect x={x - stepX / 2} y={padT} width={stepX} height={plotH} fill="transparent" />
            </g>
          );
        })}
      </svg>

      {hovered && (
        <div className="og-surface og-surface--overlay absolute top-1 right-2 !rounded-[var(--og-radius-md)] px-3 py-2 text-[11.5px] pointer-events-none min-w-[140px]">
          <div className="font-bold mb-1 text-foreground">{hovered.label}</div>
          <div className="flex items-center gap-1.5 tabular-nums text-foreground">
            <span className="w-2 h-2 rounded-xs bg-primary inline-block" />
            <span>
              {hovered.ok} ok{hovered.fail > 0 ? ` · ${hovered.fail} failed` : ""}
            </span>
          </div>
          <div className="flex items-center gap-1.5 tabular-nums text-muted">
            <span className="w-2 h-2 rounded-xs bg-arc inline-block" />
            <span>{hovered.total} total builds</span>
          </div>
        </div>
      )}
    </div>
  );
}
