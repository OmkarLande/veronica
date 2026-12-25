import { useEffect, useMemo, useRef, useState } from "react";
import { OgBadge } from "@og-ui/react";
import { Cpu, Database, GitBranch, Globe, HardDrive, Lock, Server, Shield } from "lucide-react";
import { cn } from "@/lib/utils";

export type ArchNodeId = "caddy" | "socket" | "pipeline" | "ssh" | "data" | "mcp";

interface ArchLayer {
  id: ArchNodeId;
  title: string;
  tag: string;
  network: string;
  desc: string;
  wire: string;
  accent: string;
  icon: React.ReactNode;
  /** Center position of HTML tile in 640x440 viewBox */
  nx: number;
  ny: number;
  /** Curved cubic/quadratic path from hub port to node port in 640x440 viewBox */
  d: string;
  hubPort: [number, number];
  nodePort: [number, number];
  phaseOffset: number;
}

const ARCH_LAYERS: ArchLayer[] = [
  {
    id: "caddy",
    title: "Caddy Auto-TLS",
    tag: ":80/:443 · Admin API",
    network: "veronica + veronica_ctl",
    desc: "Provision Let's Encrypt HTTPS certificates and zero-downtime blue/green route swaps through Caddy's internal admin API.",
    wire: "172.30.250.2:2019 → Caddy Admin API · zero-downtime upstream swap & auto-HTTPS",
    accent: "#38bdf8",
    icon: <Globe className="w-4 h-4 text-[#38bdf8]" aria-hidden="true" />,
    nx: 116,
    ny: 76,
    hubPort: [252, 180],
    nodePort: [168, 104],
    d: "M 252 180 Q 214 146 168 104",
    phaseOffset: 0.0,
  },
  {
    id: "socket",
    title: "docker-socket-proxy",
    tag: "veronica_ctl · isolated",
    network: "veronica_ctl only",
    desc: "App containers never share veronica_ctl. Filtered DOCKER_HOST blocks exec, swarm, secrets, and host plugin escalation.",
    wire: "veronica_ctl → docker-socket-proxy → /var/run/docker.sock (ro, exec/swarm blocked)",
    accent: "#f43f5e",
    icon: <Shield className="w-4 h-4 text-[#f43f5e]" aria-hidden="true" />,
    nx: 524,
    ny: 76,
    hubPort: [388, 180],
    nodePort: [472, 104],
    d: "M 388 180 Q 426 146 472 104",
    phaseOffset: 0.17,
  },
  {
    id: "pipeline",
    title: "veronica.yml CI/CD",
    tag: "Jenkins-style · Docker",
    network: "throwaway runners",
    desc: "Declarative stages run in ephemeral Docker containers (Lint, Test, Migrate) before health-checked container promotion.",
    wire: "GitHub HMAC /hooks/* → throwaway Docker test stage → health-checked container swap",
    accent: "#f2b134",
    icon: <GitBranch className="w-4 h-4 text-[#f2b134]" aria-hidden="true" />,
    nx: 102,
    ny: 220,
    hubPort: [236, 220],
    nodePort: [189, 220],
    d: "M 236 220 L 189 220",
    phaseOffset: 0.34,
  },
  {
    id: "mcp",
    title: "OAuth 2.1 /mcp",
    tag: "Claude · Codex · Gemini",
    network: "PKCE S256 · Scopes",
    desc: "Streamable JSON-RPC MCP server on the hooks domain with scoped read-only vs read+write grants and full audit logging.",
    wire: "PKCE S256 OAuth → /mcp (30+ tools) · every action audited by person and client",
    accent: "#a78bfa",
    icon: <Cpu className="w-4 h-4 text-[#a78bfa]" aria-hidden="true" />,
    nx: 538,
    ny: 220,
    hubPort: [404, 220],
    nodePort: [451, 220],
    d: "M 404 220 L 451 220",
    phaseOffset: 0.51,
  },
  {
    id: "ssh",
    title: "SSH Remote Fleet",
    tag: "ed25519 · Host Pinned",
    network: "ControlMaster SSH",
    desc: "Orchestrate remote VPS nodes cleanly using Veronica's pinned ed25519 key with host-key fingerprint verification.",
    wire: "ed25519 + SHA256 pinned host key → ControlMaster SSH → remote Docker & Compose",
    accent: "#34d399",
    icon: <Server className="w-4 h-4 text-[#34d399]" aria-hidden="true" />,
    nx: 116,
    ny: 364,
    hubPort: [252, 260],
    nodePort: [168, 336],
    d: "M 252 260 Q 214 294 168 336",
    phaseOffset: 0.68,
  },
  {
    id: "data",
    title: "SQL Agent & S3 Vault",
    tag: "Stdin creds · SigV4",
    network: "No DB drivers in binary",
    desc: "Run CodeMirror SQL queries inside locked-down throwaway Postgres/MySQL runners and stream gzipped backups via S3 SigV4.",
    wire: "AES-256-GCM vault → stdin-only dbagent container + gzipped SigV4 S3 backup stream",
    accent: "#22d3ee",
    icon: <Database className="w-4 h-4 text-[#22d3ee]" aria-hidden="true" />,
    nx: 524,
    ny: 364,
    hubPort: [388, 260],
    nodePort: [472, 336],
    d: "M 388 260 Q 426 294 472 336",
    phaseOffset: 0.85,
  },
];

export function ArchitectureDiagram() {
  const [lockedId, setLockedId] = useState<ArchNodeId | null>(null);
  const [hoverId, setHoverId] = useState<ArchNodeId | null>(null);
  const [hitMap, setHitMap] = useState<Record<string, boolean>>({});
  const [coreRipple, setCoreRipple] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const coreTimerRef = useRef<number | null>(null);
  const hitTimersRef = useRef<Record<string, number>>({});
  const pathRefs = useRef<Record<string, SVGPathElement | null>>({});
  const glowRefs = useRef<Record<string, SVGPathElement | null>>({});
  const litRefs = useRef<Record<string, SVGPathElement | null>>({});
  const cometRefs = useRef<Record<string, SVGPathElement | null>>({});
  const gradRefs = useRef<Record<string, SVGLinearGradientElement | null>>({});
  const sparkRefs = useRef<Record<string, SVGCircleElement | null>>({});
  const sparkHaloRefs = useRef<Record<string, SVGCircleElement | null>>({});

  const activeId = hoverId || lockedId;
  const activeLayer = useMemo(
    () => ARCH_LAYERS.find((l) => l.id === (activeId || "socket")) || ARCH_LAYERS[1],
    [activeId]
  );

  // Trigger brief ripple/hit state cleanly when a comet pulse reaches a node
  const triggerHit = (id: ArchNodeId) => {
    setHitMap((prev) => ({ ...prev, [id]: true }));
    if (hitTimersRef.current[id]) window.clearTimeout(hitTimersRef.current[id]);
    hitTimersRef.current[id] = window.setTimeout(() => {
      setHitMap((prev) => ({ ...prev, [id]: false }));
    }, 520);

    setCoreRipple(true);
    if (coreTimerRef.current) window.clearTimeout(coreTimerRef.current);
    coreTimerRef.current = window.setTimeout(() => setCoreRipple(false), 1050);
  };

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (mq.matches) return;

    let inView = true;
    const io = new IntersectionObserver(
      (entries) => {
        inView = entries[0]?.isIntersecting ?? true;
      },
      { threshold: 0.05 }
    );
    io.observe(stage);

    const lengths: Record<string, number> = {};
    const lastCycleFired: Record<string, number> = {};
    for (const layer of ARCH_LAYERS) {
      const p = pathRefs.current[layer.id];
      if (p) lengths[layer.id] = Math.max(1, p.getTotalLength());
      lastCycleFired[layer.id] = -1;
    }

    const cycleMs = 3200;
    let raf = 0;

    const tick = (now: number) => {
      raf = window.requestAnimationFrame(tick);
      if (!inView || document.hidden) return;

      for (const layer of ARCH_LAYERS) {
        const path = pathRefs.current[layer.id];
        const glow = glowRefs.current[layer.id];
        const lit = litRefs.current[layer.id];
        const comet = cometRefs.current[layer.id];
        const grad = gradRefs.current[layer.id];
        const spark = sparkRefs.current[layer.id];
        const halo = sparkHaloRefs.current[layer.id];
        const len = lengths[layer.id];
        if (!path || !glow || !lit || !comet || !grad || !spark || !halo || !len) continue;

        const shifted = now + layer.phaseOffset * cycleMs;
        const cycleIdx = Math.floor(shifted / cycleMs);
        const rawT = (shifted % cycleMs) / cycleMs; // 0..1

        // Active travel during 0..0.72; gentle fade-out tail during 0.72..1.0
        if (rawT <= 0.72) {
          const p = rawT / 0.72; // 0..1 along path
          const head = p * len;
          const segLen = Math.max(22, len * 0.42);
          const tail = Math.max(0, head - segLen);
          const visible = head - tail;

          const dashArr = `${visible.toFixed(1)} ${(len + segLen).toFixed(1)}`;
          const dashOff = `${(-tail).toFixed(1)}`;
          const fadeIn = Math.min(1, p * 4);

          glow.setAttribute("stroke-dasharray", dashArr);
          glow.setAttribute("stroke-dashoffset", dashOff);
          glow.style.opacity = String(0.36 * fadeIn);

          comet.setAttribute("stroke-dasharray", dashArr);
          comet.setAttribute("stroke-dashoffset", dashOff);
          comet.style.opacity = String(0.95 * fadeIn);

          lit.setAttribute("stroke-dasharray", `${head.toFixed(1)} ${len.toFixed(1)}`);
          lit.setAttribute("stroke-dashoffset", "0");
          lit.style.opacity = String(0.32 * fadeIn);

          const pTail = path.getPointAtLength(tail);
          const pHead = path.getPointAtLength(head);
          grad.setAttribute("x1", pTail.x.toFixed(1));
          grad.setAttribute("y1", pTail.y.toFixed(1));
          grad.setAttribute("x2", pHead.x.toFixed(1));
          grad.setAttribute("y2", pHead.y.toFixed(1));

          spark.setAttribute("cx", pHead.x.toFixed(1));
          spark.setAttribute("cy", pHead.y.toFixed(1));
          spark.style.opacity = String(0.95 * fadeIn);
          halo.setAttribute("cx", pHead.x.toFixed(1));
          halo.setAttribute("cy", pHead.y.toFixed(1));
          halo.style.opacity = String(0.28 * fadeIn);

          if (p >= 0.92 && lastCycleFired[layer.id] !== cycleIdx) {
            lastCycleFired[layer.id] = cycleIdx;
            triggerHit(layer.id);
          }
        } else {
          const restP = (rawT - 0.72) / 0.28;
          const fadeOut = Math.max(0, 1 - restP);
          glow.style.opacity = String(0.22 * fadeOut);
          comet.style.opacity = String(0.38 * fadeOut);
          lit.style.opacity = String(0.32 * fadeOut);
          spark.style.opacity = String(0.6 * fadeOut);
          halo.style.opacity = String(0.2 * fadeOut);
        }
      }
    };

    raf = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(raf);
      io.disconnect();
      if (coreTimerRef.current) window.clearTimeout(coreTimerRef.current);
      for (const timer of Object.values(hitTimersRef.current)) {
        window.clearTimeout(timer);
      }
    };
  }, []);

  const toggleLock = (id: ArchNodeId) => {
    setLockedId((prev) => (prev === id ? null : id));
  };

  return (
    <section id="home-architecture" className="vero-home-reveal scroll-mt-24 flex flex-col gap-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
        {/* Left column: Narrative + Interactive layer selector */}
        <div className="lg:col-span-5 flex flex-col gap-6">
          <div className="flex flex-col gap-3">
            <div className="font-mono text-xs uppercase tracking-[0.14em] text-muted">
              ARCHITECTURE &amp; ISOLATION
            </div>
            <h2 className="m-0 font-[var(--og-font-display)] text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
              Zero-trust control plane. Built to isolate.
            </h2>
            <p className="m-0 text-sm text-muted leading-relaxed">
              Your apps run on the <code className="font-mono text-xs px-1 rounded bg-[var(--og-surface-inset-fill)]">veronica</code>{" "}
              mesh behind Caddy auto-TLS, while admin orchestration stays isolated inside{" "}
              <code className="font-mono text-xs px-1 rounded bg-[var(--og-surface-inset-fill)]">veronica_ctl</code>. Hover or click any node to inspect its isolation boundary.
            </p>
          </div>

          <div className="flex flex-col gap-3" role="group" aria-label="Architecture layers">
            {ARCH_LAYERS.map((layer) => {
              const selected = activeId === layer.id;
              return (
                <button
                  key={layer.id}
                  type="button"
                  onMouseEnter={() => setHoverId(layer.id)}
                  onMouseLeave={() => setHoverId(null)}
                  onClick={() => toggleLock(layer.id)}
                  aria-pressed={lockedId === layer.id}
                  className={cn(
                    "w-full text-left og-surface !rounded-[var(--og-radius-md)] px-4 py-3 transition-all cursor-pointer flex items-start gap-3 border",
                    selected
                      ? "!border-[var(--og-color-accent)] !bg-[color-mix(in_oklab,var(--og-color-accent)_8%,var(--og-surface-raised-fill))] shadow-sm"
                      : "hover:!border-[var(--og-color-focus-ring)]"
                  )}
                >
                  <span className="og-surface og-surface--inset !rounded-[var(--og-radius-sm)] w-8 h-8 inline-flex items-center justify-center shrink-0">
                    {layer.icon}
                  </span>
                  <span className="min-w-0 flex-1 flex flex-col gap-1">
                    <span className="flex items-center justify-between gap-2 flex-wrap">
                      <strong className="text-[13.5px] font-bold text-foreground">{layer.title}</strong>
                      <code className="font-mono text-xs text-muted">{layer.tag}</code>
                    </span>
                    <span className="block text-xs text-muted leading-snug">{layer.desc}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right column: Animated hub-and-spoke dark-ground stage */}
        <div className="lg:col-span-7">
          <div
            ref={stageRef}
            className={cn("@container vero-dg p-4 sm:p-6 flex flex-col gap-3", activeId && "is-focus")}
          >
            {/* Header bar inside telemetry frame */}
            <div className="relative z-10 flex items-center justify-between gap-2 flex-wrap px-2">
              <div className="flex items-center gap-2 text-xs font-mono text-[#c6dcf4]">
                <Lock className="w-3.5 h-3.5 text-[#38bdf8]" aria-hidden="true" />
                <span>ISOLATED TOPOLOGY GRAPH</span>
              </div>
              <div className="flex items-center gap-2">
                <OgBadge className="!bg-[#0f223d] !text-[#7dd3fc] !border-[#38bdf8]/35 font-mono text-xs">
                  {activeLayer.network}
                </OgBadge>
                {lockedId && (
                  <button
                    type="button"
                    onClick={() => setLockedId(null)}
                    className="text-xs font-mono text-[#93acc9] hover:text-white px-2 py-1 rounded-full border border-white/15 cursor-pointer"
                  >
                    Reset lock
                  </button>
                )}
              </div>
            </div>

            {/* Desktop / Tablet interactive SVG + HTML overlay canvas */}
            <div className="relative hidden @min-[630px]:block w-full aspect-[640/440]">
              <svg
                viewBox="0 0 640 440"
                className="vero-dg-svg"
                aria-hidden="true"
              >
                <defs>
                  <radialGradient id="veroDgHalo" cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.22" />
                    <stop offset="65%" stopColor="#e11d38" stopOpacity="0.06" />
                    <stop offset="100%" stopColor="#07111f" stopOpacity="0" />
                  </radialGradient>
                  {ARCH_LAYERS.map((layer) => (
                    <linearGradient
                      key={`grad-${layer.id}`}
                      ref={(el) => {
                        gradRefs.current[layer.id] = el;
                      }}
                      id={`vero-grad-${layer.id}`}
                      gradientUnits="userSpaceOnUse"
                      x1={layer.hubPort[0]}
                      y1={layer.hubPort[1]}
                      x2={layer.nodePort[0]}
                      y2={layer.nodePort[1]}
                    >
                      <stop offset="0%" stopColor={layer.accent} stopOpacity="0" />
                      <stop offset="55%" stopColor={layer.accent} stopOpacity="0.65" />
                      <stop offset="100%" stopColor="#f0f9ff" stopOpacity="1" />
                    </linearGradient>
                  ))}
                </defs>

                {/* Concentric orbital radar rings + halo */}
                <g opacity="0.9">
                  <circle cx="320" cy="220" r="146" fill="url(#veroDgHalo)" />
                  <circle cx="320" cy="220" r="88" fill="none" stroke="#93c5fd" strokeOpacity="0.28" strokeDasharray="3 5" />
                  <circle cx="320" cy="220" r="142" fill="none" stroke="#93c5fd" strokeOpacity="0.18" />
                  <circle cx="320" cy="220" r="198" fill="none" stroke="#93c5fd" strokeOpacity="0.11" />
                  <circle cx="320" cy="220" r="256" fill="none" stroke="#93c5fd" strokeOpacity="0.05" />
                </g>

                {/* Edges + multi-layer comet pulses + terminal ports */}
                {ARCH_LAYERS.map((layer) => {
                  const focused = activeId === layer.id;
                  return (
                    <g
                      key={layer.id}
                      className={cn("vero-dg-edge-group", focused && "is-focused")}
                    >
                      <path
                        ref={(el) => {
                          pathRefs.current[layer.id] = el;
                        }}
                        d={layer.d}
                        className="vero-dg-edge-base"
                      />
                      <path
                        ref={(el) => {
                          litRefs.current[layer.id] = el;
                        }}
                        d={layer.d}
                        stroke={layer.accent}
                        className="vero-dg-edge-lit"
                        style={{ opacity: 0 }}
                      />
                      <path
                        ref={(el) => {
                          glowRefs.current[layer.id] = el;
                        }}
                        d={layer.d}
                        stroke={`url(#vero-grad-${layer.id})`}
                        className="vero-dg-edge-glow"
                        style={{ opacity: 0 }}
                      />
                      <path
                        ref={(el) => {
                          cometRefs.current[layer.id] = el;
                        }}
                        d={layer.d}
                        stroke={`url(#vero-grad-${layer.id})`}
                        className="vero-dg-edge-comet"
                        style={{ opacity: 0 }}
                      />
                      <circle
                        ref={(el) => {
                          sparkHaloRefs.current[layer.id] = el;
                        }}
                        cx={layer.hubPort[0]}
                        cy={layer.hubPort[1]}
                        r="5.5"
                        fill={layer.accent}
                        style={{ opacity: 0 }}
                      />
                      <circle
                        ref={(el) => {
                          sparkRefs.current[layer.id] = el;
                        }}
                        cx={layer.hubPort[0]}
                        cy={layer.hubPort[1]}
                        r="2.2"
                        fill="#f0f9ff"
                        style={{ opacity: 0 }}
                      />
                      <circle
                        cx={layer.hubPort[0]}
                        cy={layer.hubPort[1]}
                        r="2.5"
                        className={cn("vero-dg-port", focused && "is-focused")}
                      />
                      <circle
                        cx={layer.nodePort[0]}
                        cy={layer.nodePort[1]}
                        r="2.5"
                        className={cn("vero-dg-port", focused && "is-focused")}
                      />
                    </g>
                  );
                })}
              </svg>

              {/* HTML floating glass nodes aligned to SVG endpoints */}
              <div className="vero-dg-nodes">
                {/* Center hub */}
                <button
                  type="button"
                  onClick={() => setLockedId(null)}
                  style={{ left: "50%", top: "50%" }}
                  className={cn(
                    "flex flex-col gap-1 vero-dg-node vero-dg-core is-core px-4 py-3 text-center w-[200px]",
                    coreRipple && "is-ripple"
                  )}
                  aria-label="Veronica Core binary hub — reset focus"
                >
                  <div className="flex items-center justify-center gap-2">
                    <img src="/logo.svg" alt="" className="w-7 h-7" />
                    <span className="font-[var(--og-font-display)] text-xs font-extrabold tracking-[0.16em] text-white">
                      VERONICA
                    </span>
                  </div>
                  <div className="font-mono text-xs text-[#7dd3fc] whitespace-nowrap">
                    Go Binary · AES-256-GCM
                  </div>
                </button>

                {/* 6 perimeter nodes */}
                {ARCH_LAYERS.map((layer) => {
                  const isFocused = activeId === layer.id;
                  const isHit = !!hitMap[layer.id];
                  return (
                    <button
                      key={layer.id}
                      type="button"
                      onMouseEnter={() => setHoverId(layer.id)}
                      onMouseLeave={() => setHoverId(null)}
                      onClick={() => toggleLock(layer.id)}
                      aria-pressed={lockedId === layer.id}
                      style={{
                        left: `${(layer.nx / 640) * 100}%`,
                        top: `${(layer.ny / 440) * 100}%`,
                      }}
                      className={cn(
                        "flex flex-col gap-1 vero-dg-node px-3 py-2 text-left w-[200px]",
                        isFocused && "is-active",
                        isHit && "is-hit"
                      )}
                    >
                      <div className="flex items-center gap-2">
                        <span className="w-5 h-5 rounded-md bg-white/10 inline-flex items-center justify-center shrink-0">
                          {layer.icon}
                        </span>
                        <span className="text-xs font-bold text-white whitespace-nowrap">{layer.title}</span>
                      </div>
                      <div className="font-mono text-xs text-[#93acc9] whitespace-nowrap">
                        {layer.tag}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Compact layout for when the boxes above would overlap */}
            <div className="@min-[630px]:hidden relative z-10 flex flex-col gap-3 py-2">
              <div className="vero-dg-core vero-dg-node !relative !transform-none !left-0 !top-0 p-3 flex items-center gap-3 w-full">
                <img src="/logo.svg" alt="" className="w-8 h-8 shrink-0" />
                <div className="min-w-0">
                  <div className="font-[var(--og-font-display)] text-xs font-extrabold tracking-[0.16em] text-white">
                    VERONICA CORE
                  </div>
                  <div className="font-mono text-xs text-[#7dd3fc]">
                    Single Go Binary · AES-256-GCM Vault
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {ARCH_LAYERS.map((layer) => (
                  <button
                    key={layer.id}
                    type="button"
                    onClick={() => toggleLock(layer.id)}
                    aria-pressed={lockedId === layer.id}
                    className={cn(
                      "flex flex-col gap-1 vero-dg-node !relative !transform-none !left-0 !top-0 p-3 text-left w-full",
                      activeId === layer.id && "is-active"
                    )}
                  >
                    <div className="flex items-center gap-2">
                      {layer.icon}
                      <span className="text-xs font-bold text-white break-words min-w-0">{layer.title}</span>
                    </div>
                    <div className="font-mono text-xs text-[#93acc9] break-words">{layer.tag}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Live boundary telemetry readout bar */}
            <div className="relative z-10 rounded-xl bg-[#0d1b30]/90 border border-white/10 px-4 py-3 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: activeLayer.accent }}
                  aria-hidden="true"
                />
                <code className="font-mono text-xs text-[#dbeafe] break-words min-w-0">
                  {activeLayer.wire}
                </code>
              </div>
              <span className="inline-flex items-center gap-1 font-mono text-xs text-[#93acc9] shrink-0">
                <HardDrive className="w-3 h-3 text-[#38bdf8]" aria-hidden="true" />
                Click layer to pin
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
