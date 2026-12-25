import { useEffect, useId, useRef } from "react";
import { animate, cancelAll } from "@/lib/motion";

export function ReactorCore({
  running,
  total,
  dockerOk,
}: {
  running: number;
  total: number;
  dockerOk: boolean;
}) {
  const uid = useId().replace(/:/g, "");
  const pct = total > 0 ? Math.round((running / total) * 100) : 0;

  const outerRingRef = useRef<SVGGElement | null>(null);
  const coilsRef = useRef<SVGGElement | null>(null);
  const bloomRef = useRef<SVGCircleElement | null>(null);
  const progressArcRef = useRef<SVGCircleElement | null>(null);
  const spinsRef = useRef<Animation[]>([]);

  const ringRadius = 74;
  const circumference = 2 * Math.PI * ringRadius;
  const strokeMain = dockerOk ? "#6fe7ff" : "#fb7185";
  const strokeMid = dockerOk ? "#38bdf8" : "#e11d48";
  const coilAngles = [0, 36, 72, 108, 144, 180, 216, 252, 288, 324];

  useEffect(() => {
    const spin = (el: Element | null, turn: string, duration: number) =>
      animate(el, { transform: ["rotate(0deg)", `rotate(${turn})`] }, { duration, iterations: Infinity, easing: "linear" });
    spinsRef.current = [...spin(outerRingRef.current, "360deg", 28000), ...spin(coilsRef.current, "-360deg", 22000)];
    const running = [
      ...spinsRef.current,
      ...animate(
        bloomRef.current,
        { transform: ["scale(1)", "scale(1.06)"], opacity: [0.52, 0.78] },
        { duration: 2200, iterations: Infinity, direction: "alternate", easing: "ease-in-out" }
      ),
    ];
    return () => cancelAll(running);
  }, []);

  useEffect(() => {
    const arc = progressArcRef.current;
    if (!arc) return;
    const from = parseFloat(getComputedStyle(arc).strokeDashoffset);
    const to = circumference * (1 - pct / 100);
    arc.style.strokeDashoffset = String(to);
    const running = animate(arc, { strokeDashoffset: [from, to] }, { duration: 850 });
    return () => cancelAll(running);
  }, [pct, circumference]);

  const setSpeed = (rate: number) => spinsRef.current.forEach((a) => a.updatePlaybackRate(rate));

  return (
    <svg
      viewBox="0 0 220 220"
      onMouseEnter={() => setSpeed(2.4)}
      onMouseLeave={() => setSpeed(1)}
      className="w-[200px] h-[200px] mx-auto transition-transform duration-300 hover:scale-[1.025] motion-reduce:transform-none cursor-pointer select-none drop-shadow-[0_0_26px_color-mix(in_oklab,var(--og-palette-6)_28%,transparent)]"
      role="img"
      aria-label={`Fleet health ${pct}%`}
    >
      <defs>
        <radialGradient id={`${uid}-housing`} cx="38%" cy="32%" r="72%">
          <stop offset="0%" stopColor="#172c50" />
          <stop offset="56%" stopColor="#091326" />
          <stop offset="100%" stopColor="#030816" />
        </radialGradient>
        <linearGradient id={`${uid}-bezel`} x1="20" y1="18" x2="200" y2="202" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={dockerOk ? "#f43f5e" : "#fb7185"} />
          <stop offset="50%" stopColor="#c8102e" />
          <stop offset="100%" stopColor="#881337" />
        </linearGradient>
        <radialGradient id={`${uid}-bloom`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.88" />
          <stop offset="30%" stopColor={strokeMain} stopOpacity="0.6" />
          <stop offset="68%" stopColor={strokeMid} stopOpacity="0.22" />
          <stop offset="100%" stopColor="#030816" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${uid}-coil`} x1="104" y1="28" x2="116" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fde68a" />
          <stop offset="50%" stopColor="#f2b134" />
          <stop offset="100%" stopColor="#d97706" />
        </linearGradient>
        <linearGradient id={`${uid}-glass`} x1="36" y1="18" x2="176" y2="148" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.24" />
          <stop offset="45%" stopColor="#bae6fd" stopOpacity="0.06" />
          <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Outer armored optical casing matching Veronica Arc emblem */}
      <circle cx="110" cy="110" r="102" fill={`url(#${uid}-housing)`} stroke={`url(#${uid}-bezel)`} strokeWidth="7.5" />
      <circle cx="110" cy="110" r="97.5" fill="none" stroke="#e0f2fe" strokeOpacity="0.34" strokeWidth="1.2" />

      {/* Ambient cyan plasma chamber bloom */}
      <circle ref={bloomRef} className="origin-[110px_110px]" cx="110" cy="110" r="80" fill={`url(#${uid}-bloom)`} opacity="0.52" />

      {/* Rotating segmented orbital telemetry ring */}
      <g ref={outerRingRef} className="origin-[110px_110px]">
        <circle
          cx="110"
          cy="110"
          r="88"
          fill="none"
          stroke={dockerOk ? "#f43f5e" : "#fca5a5"}
          strokeWidth="2.5"
          strokeDasharray="22 10 46 10"
          strokeOpacity="0.82"
        />
      </g>

      {/* Live fleet capacity progress ring */}
      <circle cx="110" cy="110" r={ringRadius} fill="none" stroke={strokeMid} strokeWidth="8" strokeOpacity="0.22" />
      <circle
        ref={progressArcRef}
        cx="110"
        cy="110"
        r={ringRadius}
        fill="none"
        stroke={strokeMain}
        strokeWidth="3.5"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference}
        transform="rotate(-90 110 110)"
      />

      {/* Counter-rotating 10 metallic turbine coils */}
      <g ref={coilsRef} className="origin-[110px_110px]" stroke={`url(#${uid}-coil)`} strokeWidth="6.5" strokeLinecap="round">
        {coilAngles.map((deg) => (
          <line key={deg} x1="110" y1="29" x2="110" y2="48" transform={`rotate(${deg} 110 110)`} />
        ))}
      </g>

      {/* Inner containment chamber + inverted double-walled prism */}
      <circle cx="110" cy="110" r="52" fill="#061124" fillOpacity="0.92" stroke={strokeMain} strokeWidth="2.2" strokeOpacity="0.85" />
      <polygon
        points="71,84 149,84 110,152"
        fill="#0c2647"
        fillOpacity="0.76"
        stroke="#e0f2fe"
        strokeWidth="3.2"
        strokeLinejoin="round"
      />
      <polygon
        points="80,89 140,89 110,141"
        fill="none"
        stroke={strokeMain}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />

      {/* Incandescent core telemetry badge */}
      <circle cx="110" cy="107" r="22" fill="#041022" stroke={strokeMain} strokeWidth="2" />
      <text
        x="110"
        y="112"
        textAnchor="middle"
        fill="#f1f7ff"
        style={{ fontFamily: "var(--og-font-display)" }}
        className="text-[13px] font-bold tabular-nums"
      >
        {pct}%
      </text>

      {/* Optical liquid-glass top specular dome */}
      <path d="M 32 82 A 84 84 0 0 1 178 52 A 92 56 0 0 0 32 82 Z" fill={`url(#${uid}-glass)`} />
    </svg>
  );
}
