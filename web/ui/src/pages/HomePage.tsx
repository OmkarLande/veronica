import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { OgBadge, OgButton, OgCodeBlock, OgDialog, OgSegmented, OgStatus, useOgTheme } from "@og-ui/react";
import {
  Activity,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Database,
  ExternalLink,
  GitBranch,
  HardDrive,
  Layers,
  Lock,
  Maximize2,
  Moon,
  Pause,
  Play,
  Server,
  Shield,
  ShieldCheck,
  Sun,
  Terminal,
  Users,
} from "lucide-react";
import { ArchitectureDiagram } from "@/components/ArchitectureDiagram";
import { prerendered } from "@/lib/prerender";
import { ReactorCore } from "@/components/charts/ReactorCore";
import { useStreamer } from "@/lib/streamer";
import { cn, storage } from "@/lib/utils";

interface TourScreen {
  id: string;
  label: string;
  eyebrow: string;
  title: string;
  summary: string;
  image: string;
  imageDark: string;
  alt: string;
  callouts: [string, string];
  outcomes: [string, string, string];
}

const HERO_SLIDE_MS = 4500;
const TOUR_SLIDE_MS = 5500;

const TOUR_SCREENS: TourScreen[] = [
  {
    id: "overview",
    label: "Mission Control",
    eyebrow: "FLEET TELEMETRY",
    title: "Live container health, velocity curves & topology in one glance",
    summary:
      "Track 10-day deployment velocity, 6-build heatmaps per service, connected host topology, and Arc Reactor fleet health without external Grafana stacks.",
    image: "/screenshots/overview.webp",
    imageDark: "/screenshots/overview-dark.webp",
    alt: "Veronica Mission Control dashboard showing deployment velocity, build matrix, Arc Reactor core, and fleet topology",
    callouts: ["10-day Velocity + Matrix", "Live Container Reactor"],
    outcomes: [
      "Per-server container health across local socket and SSH nodes",
      "Real-time build status heatmap across your active repositories",
      "One-click jump into projects, logs, containers, or command search (⌘K)",
    ],
  },
  {
    id: "pipelines",
    label: "CI/CD Pipelines",
    eyebrow: "DOCKER + JENKINS-STYLE",
    title: "Jenkins-style declarative Stage View powered by Docker containers",
    summary:
      "Commit a veronica.yml alongside your Dockerfile or Compose stack. Every push triggers isolated throwaway Lint, Test, Build, and Migrate containers before zero-downtime routing.",
    image: "/screenshots/pipelines.webp",
    imageDark: "/screenshots/pipelines-dark.webp",
    alt: "Veronica Project Detail view with Jenkins-style Stage View grid and connected containers",
    callouts: ["veronica.yml Stages", "Zero-Downtime Caddy Swap"],
    outcomes: [
      "Numbered builds (#N) with per-stage timing and streamed logs",
      "Automatic rollback to last healthy revision if a health probe fails",
      "HMAC-signed GitHub webhooks + parametrized manual & MCP deploys",
    ],
  },
  {
    id: "sql",
    label: "SQL Workbench",
    eyebrow: "THROWAWAY DB AGENT",
    title: "CodeMirror 6 schema explorer & query runner with zero host drivers",
    summary:
      "Browse Postgres and MySQL tables with primary-key badges, run parameterized queries inside sandboxed ephemeral containers, and stream gzipped backups to S3.",
    image: "/screenshots/sql-workbench.webp",
    imageDark: "/screenshots/sql-workbench-dark.webp",
    alt: "Veronica SQL Workbench showing schema explorer, CodeMirror SQL query, and result table",
    callouts: ["Read-Only by Default", "Credentials via stdin Only"],
    outcomes: [
      "Table & column autocomplete with multi-statement tabbed results",
      "Destructive query confirmation guard (DROP / TRUNCATE / DELETE)",
      "CSV / JSON export, cell inspector, and scheduled SigV4 S3 backups",
    ],
  },
  {
    id: "storage",
    label: "S3 Storage",
    eyebrow: "BUCKET BROWSER & SHARES",
    title: "Browse buckets, drag-and-drop folders & issue expiring share links",
    summary:
      "Manage AWS S3, Cloudflare R2, MinIO, or any S3-compatible store directly from your control panel with preview lightbox, folder history (Alt+←/→), and revocable download URLs.",
    image: "/screenshots/storage.webp",
    imageDark: "/screenshots/storage-dark.webp",
    alt: "Veronica S3 Storage browser with folders, drag-and-drop uploader, and object table",
    callouts: ["Multi-Account Switcher", "Revocable Share Links"],
    outcomes: [
      "Multi-part folder/file uploads with live category & size filtering",
      "Image/code/text viewer modal with Prev/Next stepping",
      "Browser-style Back/Forward folder stack with Alt+Arrow shortcuts",
    ],
  },
  {
    id: "servers",
    label: "Multi-Server Fleet",
    eyebrow: "SSH DOCKER ORCHESTRATION",
    title: "Manage local Docker and remote VPS nodes over pinned SSH",
    summary:
      "Generate Veronica's dedicated ed25519 keypair, verify remote SHA256 host-key fingerprints on connect, and orchestrate containers, Compose apps, and SQL agents over ControlMaster SSH.",
    image: "/screenshots/servers.webp",
    imageDark: "/screenshots/servers-dark.webp",
    alt: "Veronica Servers page showing local control host and remote SSH VPS node with pinned SHA256 fingerprint",
    callouts: ["ed25519 + Host Pinning", "ControlMaster Reuse"],
    outcomes: [
      "Explicit unreachable node status and one-click retry on transient network drops",
      "Unified project, service, and database chips mapped per server",
      "No proprietary daemon required on remote nodes — standard Docker + SSH only",
    ],
  },
];

const FEATURES = [
  {
    tint: 1 as const,
    icon: <GitBranch className="w-4 h-4 text-arc" aria-hidden="true" />,
    badges: ["Jenkins-style", "Docker-isolated"],
    title: "CI/CD & veronica.yml Pipelines",
    desc: "Similar to Docker & Jenkins pipelines — define declarative Checkout, Lint, Test, Build, Migrate, and Deploy stages in veronica.yml with numbered builds (#N), Stage View grids, HMAC webhooks, and crash-safe swaps.",
  },
  {
    tint: 3 as const,
    icon: <Database className="w-4 h-4 text-ok" aria-hidden="true" />,
    badges: ["Postgres & MySQL", "SigV4 Backups"],
    title: "One-Click Stacks & SQL Workbench",
    desc: "Provision Postgres, MySQL, Redis, MinIO, n8n, or Uptime Kuma in seconds and query schemas cleanly with CodeMirror 6 SQL + automated S3 backups.",
  },
  {
    tint: 6 as const,
    icon: <Server className="w-4 h-4 text-arc" aria-hidden="true" />,
    badges: ["SSH ControlMaster", "Vercel & Render"],
    title: "Multi-Server SSH, Cloud & S3 Storage",
    desc: "Manage remote SSH Docker hosts alongside Vercel projects, Render services, and S3 buckets with revocable share links and unified health filters.",
  },
  {
    tint: 5 as const,
    icon: <Cpu className="w-4 h-4 text-primary" aria-hidden="true" />,
    badges: ["OAuth 2.1", "30+ Tools"],
    title: "Native OAuth 2.1 MCP Server",
    desc: "Connect coding agents cleanly via /mcp using PKCE S256 to deploy builds, inspect container logs, run SQL queries, and manage S3 storage.",
  },
  {
    tint: 4 as const,
    icon: <Shield className="w-4 h-4 text-gold" aria-hidden="true" />,
    badges: ["AES-256-GCM", "Shift+S"],
    title: "Encrypted Secrets Vault & Streamer Mode",
    desc: "Isolated control-plane networking, PBKDF2-SHA256 sessions, strict CSP, and one-key Streamer Mode (Shift+S) to redact IPs and keys during demos.",
  },
  {
    tint: 2 as const,
    icon: <Users className="w-4 h-4 text-primary" aria-hidden="true" />,
    badges: ["MIT", "amd64 + arm64"],
    title: "Open Source, MIT Licensed",
    desc: "Free on GitHub under MIT. Multi-arch images on GHCR and Docker Hub, a one-command VPS installer, and a stdlib-only Go codebase that's easy to read and extend.",
  },
];

const PIPELINE_STAGES = [
  { name: "Checkout", runner: "git clone", time: "3s", status: "done" },
  { name: "Lint", runner: "on: veronica · node:22", time: "11s", status: "done" },
  { name: "Test", runner: "throwaway container", time: "24s", status: "done" },
  { name: "Build", runner: "docker build --pull", time: "38s", status: "done" },
  { name: "Migrate", runner: "on: app · new image", time: "6s", status: "done" },
  { name: "Deploy", runner: "Caddy TLS health swap", time: "4s", status: "live" },
];

const VERONICA_YML_SAMPLE = `# Declarative pipeline as code — Jenkins-style stages inside Docker containers
env:
  NODE_ENV: production
secrets:
  - NPM_TOKEN
dockerfile: Dockerfile
port: 3000

stages:
  - name: Lint
    image: node:22-alpine
    run: npm ci && npm run lint
    timeout: 5m
  - test                     # built-in throwaway test container
  - build                    # builds new image without touching live app
  - name: Migrate
    on: app                  # executes inside a one-off container of the new image
    run: npm run db:migrate
  - deploy                   # swaps Caddy route only after health check passes`;

const SECURITY_PILLARS = [
  {
    icon: <Lock className="w-4 h-4 text-arc" aria-hidden="true" />,
    title: "PBKDF2-SHA256 Auth",
    detail: "600k-iteration password hashing, signed HttpOnly SameSite cookies, CSRF header guard, and login lockout.",
  },
  {
    icon: <ShieldCheck className="w-4 h-4 text-ok" aria-hidden="true" />,
    title: "AES-256-GCM Vault",
    detail: "Git tokens, webhook secrets, cloud API keys, and S3 credentials encrypted at rest — never returned in plain text.",
  },
  {
    icon: <Layers className="w-4 h-4 text-primary" aria-hidden="true" />,
    title: "Control Plane Split",
    detail: "veronica_ctl isolates Caddy Admin & docker-socket-proxy from app containers; hooks domain exposes /hooks/* only.",
  },
  {
    icon: <HardDrive className="w-4 h-4 text-gold" aria-hidden="true" />,
    title: "Audit Trail + Strict CSP",
    detail: "Every deploy, SQL mutation, login, and MCP action is recorded with actor + IP under script-src 'self' CSP.",
  },
];

const QUICKSTART_TABS = [
  { value: "docker", label: "Docker (try locally)" },
  { value: "vps", label: "Fresh VPS (Caddy + TLS)" },
  { value: "source", label: "From Source" },
];

const QUICKSTART_SNIPPETS: Record<string, { title: string; language: string; code: string }> = {
  docker: {
    title: "Run Veronica locally with Docker (also on Docker Hub: creativeog/veronica)",
    language: "bash",
    code: `# 1. Choose an admin password and copy the hash it prints
docker run --rm -it ghcr.io/omkarlande/veronica hash-password

# 2. Start it (the data dir must be the same path on host and container)
docker run -d --name veronica -p 7070:7070 \\
  -v /opt/veronica/data:/opt/veronica/data \\
  -v /var/run/docker.sock:/var/run/docker.sock \\
  -e VERONICA_SECRET_KEY=$(openssl rand -hex 32) \\
  -e VERONICA_ADMIN_PASSWORD_HASH='<hash from step 1>' \\
  -e VERONICA_SECURE_COOKIE=false \\
  ghcr.io/omkarlande/veronica:latest

# 3. Open http://localhost:7070 and sign in as admin`,
  },
  vps: {
    title: "Automated VPS setup (Docker + Caddy auto-HTTPS)",
    language: "bash",
    code: `git clone https://github.com/OmkarLande/veronica.git /opt/veronica/src
cd /opt/veronica/src
sudo ./deploy/install.sh`,
  },
  source: {
    title: "Build & run with Go",
    language: "bash",
    code: `git clone https://github.com/OmkarLande/veronica.git
cd veronica
(cd web/ui && npm ci && npm run build)
export VERONICA_SECRET_KEY=$(go run ./cmd/veronica gen-key)
export VERONICA_ADMIN_PASSWORD_HASH=$(go run ./cmd/veronica hash-password)
export VERONICA_DATA="$PWD/data"
export VERONICA_SECURE_COOKIE=false
go run ./cmd/veronica serve`,
  },
};

export function HomePage({
  isAuthenticated = false,
  user,
  onSignIn,
  onOpenDashboard,
}: {
  isAuthenticated?: boolean;
  user?: string;
  onSignIn: () => void;
  onOpenDashboard?: () => void;
}) {
  const { mode, setMode } = useOgTheme();
  const st = useStreamer();
  const [qsTab, setQsTab] = useState("docker");

  // Hero slideshow state
  const [heroIdx, setHeroIdx] = useState(0);
  const [heroUserPaused, setHeroUserPaused] = useState(false);
  const [heroHover, setHeroHover] = useState(false);
  const [heroFocus, setHeroFocus] = useState(false);
  const [heroInView, setHeroInView] = useState(true);

  // Product Tour slideshow state
  const [tourIdx, setTourIdx] = useState(0);
  const [tourUserPaused, setTourUserPaused] = useState(false);
  const [tourHover, setTourHover] = useState(false);
  const [tourFocus, setTourFocus] = useState(false);
  const [tourInView, setTourInView] = useState(true);

  // Lightbox Zoom
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxIdx, setLightboxIdx] = useState(0);
  // Prerendered HTML was built light with motion on; match it on the first render so hydration succeeds.
  const [mounted, setMounted] = useState(!prerendered);
  const [reducedMotion, setReducedMotion] = useState(
    () => !prerendered && typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );

  const rootRef = useRef<HTMLElement | null>(null);
  const heroWrapRef = useRef<HTMLDivElement | null>(null);
  const heroFrameRef = useRef<HTMLDivElement | null>(null);
  const tourSectionRef = useRef<HTMLElement | null>(null);
  const tourFrameRef = useRef<HTMLDivElement | null>(null);
  const tabBtnRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const isDark =
    mounted &&
    (mode === "dark" ||
    (mode === "auto" && typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches));

  const toggleMode = () => {
    const next = isDark ? "light" : "dark";
    setMode(next);
    storage.set("veronica.mode", next);
  };

  useEffect(() => {
    setMounted(true);
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReducedMotion(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // Track visibility of Hero & Product Tour so timers pause cleanly when offscreen
  useEffect(() => {
    const observers: IntersectionObserver[] = [];
    if (heroWrapRef.current) {
      const io = new IntersectionObserver(([e]) => setHeroInView(e?.isIntersecting ?? true), { threshold: 0.15 });
      io.observe(heroWrapRef.current);
      observers.push(io);
    }
    if (tourSectionRef.current) {
      const io = new IntersectionObserver(([e]) => setTourInView(e?.isIntersecting ?? true), { threshold: 0.12 });
      io.observe(tourSectionRef.current);
      observers.push(io);
    }
    return () => observers.forEach((io) => io.disconnect());
  }, []);

  const heroEffectivelyPaused =
    heroUserPaused || heroHover || heroFocus || !heroInView || lightboxOpen || reducedMotion;
  const tourEffectivelyPaused =
    tourUserPaused || tourHover || tourFocus || !tourInView || lightboxOpen || reducedMotion;

  useEffect(() => {
    if (heroEffectivelyPaused) return;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      setHeroIdx((prev) => (prev + 1) % TOUR_SCREENS.length);
    }, HERO_SLIDE_MS);
    return () => window.clearInterval(id);
  }, [heroEffectivelyPaused]);

  useEffect(() => {
    if (tourEffectivelyPaused) return;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      setTourIdx((prev) => (prev + 1) % TOUR_SCREENS.length);
    }, TOUR_SLIDE_MS);
    return () => window.clearInterval(id);
  }, [tourEffectivelyPaused]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || prerendered) return; // prerendered content is already on screen: don't fade it out and back
    const mm = gsap.matchMedia();
    mm.add("(prefers-reduced-motion: no-preference)", () => {
      const items = root.querySelectorAll(".vero-home-reveal");
      if (!items.length) return;
      gsap.fromTo(
        items,
        { y: 14, opacity: 0 },
        {
          y: 0,
          opacity: 1,
          duration: 0.48,
          stagger: 0.055,
          ease: "power3.out",
          clearProps: "transform,opacity",
        }
      );
    });
    return () => mm.revert();
  }, []);

  // Gentle GPU crossfade when Hero screenshot switches
  useEffect(() => {
    const frame = heroFrameRef.current;
    if (!frame) return;
    const mm = gsap.matchMedia();
    mm.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.fromTo(
        frame,
        { opacity: 0.78, scale: 0.99 },
        { opacity: 1, scale: 1, duration: 0.36, ease: "power2.out", clearProps: "transform,opacity" }
      );
    });
    return () => mm.revert();
  }, [heroIdx]);

  // Gentle Datadog/OG UI frame settle when switching Product Tour screens
  useEffect(() => {
    const frame = tourFrameRef.current;
    if (!frame) return;
    const mm = gsap.matchMedia();
    mm.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.fromTo(
        frame,
        { opacity: 0.76, scale: 0.99 },
        {
          opacity: 1,
          scale: 1,
          duration: 0.36,
          ease: "power2.out",
          clearProps: "transform,opacity",
        }
      );
    });
    return () => mm.revert();
  }, [tourIdx]);

  const heroScreen = TOUR_SCREENS[heroIdx] || TOUR_SCREENS[0];
  const activeScreen = TOUR_SCREENS[tourIdx] || TOUR_SCREENS[0];
  const lightboxScreen = TOUR_SCREENS[lightboxIdx] || TOUR_SCREENS[0];
  const primaryCta = isAuthenticated ? onOpenDashboard || onSignIn : onSignIn;
  const snippet = QUICKSTART_SNIPPETS[qsTab] || QUICKSTART_SNIPPETS.docker;

  const openLightboxAt = (idx: number) => {
    setLightboxIdx(idx);
    setLightboxOpen(true);
  };

  const scrollToSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
  };

  const handleTourTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let next = idx;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      e.preventDefault();
      next = (idx + 1) % TOUR_SCREENS.length;
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      e.preventDefault();
      next = (idx - 1 + TOUR_SCREENS.length) % TOUR_SCREENS.length;
    } else if (e.key === "Home") {
      e.preventDefault();
      next = 0;
    } else if (e.key === "End") {
      e.preventDefault();
      next = TOUR_SCREENS.length - 1;
    } else {
      return;
    }
    setTourIdx(next);
    tabBtnRefs.current[next]?.focus();
  };

  return (
    <main ref={rootRef} className="min-h-screen max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 pt-4 sm:pt-6 pb-24 flex flex-col gap-16 lg:gap-24">
      {/* Top Navbar */}
      <header className="og-navbar og-navbar--sticky og-surface--overlay !rounded-[var(--og-radius-lg)] !px-4 sm:!px-6 !py-3 !gap-3 z-30">
        <a href="#/home" className="og-navbar__brand shrink-0">
          <img src="/logo.svg" alt="" className="w-7 h-7" />
          <span className="text-[12px] font-extrabold tracking-[0.2em]">VERONICA</span>
        </a>

        <nav aria-label="Landing sections" className="hidden lg:flex items-center gap-1 mx-auto">
          <a
            href="#home-tour"
            onClick={(e) => {
              e.preventDefault();
              scrollToSection("home-tour");
            }}
            className="og-navbar__link !text-xs"
          >
            Product Tour
          </a>
          <a
            href="#home-architecture"
            onClick={(e) => {
              e.preventDefault();
              scrollToSection("home-architecture");
            }}
            className="og-navbar__link !text-xs"
          >
            Architecture
          </a>
          <a
            href="#home-features"
            onClick={(e) => {
              e.preventDefault();
              scrollToSection("home-features");
            }}
            className="og-navbar__link !text-xs"
          >
            Features
          </a>
          <a
            href="#home-quickstart"
            onClick={(e) => {
              e.preventDefault();
              scrollToSection("home-quickstart");
            }}
            className="og-navbar__link !text-xs"
          >
            Quick Start
          </a>
          <a
            href="https://github.com/OmkarLande/veronica"
            target="_blank"
            rel="noopener noreferrer"
            className="og-navbar__link !text-xs inline-flex items-center gap-1"
          >
            GitHub <ExternalLink className="w-3 h-3 opacity-70" aria-hidden="true" />
          </a>
        </nav>

        <div className="og-navbar__actions shrink-0 ml-auto lg:ml-0">
          <OgButton
            variant="ghost"
            size="sm"
            icon
            onClick={toggleMode}
            title={isDark ? "Switch to light mode" : "Switch to dark mode"}
            aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
          >
            {isDark ? <Sun className="w-4 h-4" aria-hidden="true" /> : <Moon className="w-4 h-4" aria-hidden="true" />}
          </OgButton>
          <OgButton variant="primary" size="sm" shine onClick={primaryCta} className="vero-arrow-link">
            {isAuthenticated ? "Open Dashboard" : "Sign in"}
            {user && <span className="hidden sm:inline">({st.user(user)})</span>}
            <ArrowRight className="w-3.5 h-3.5 vero-arrow-head" aria-hidden="true" />
          </OgButton>
        </div>
      </header>

      {/* Hero Section (Datadog + Red Hat craft + Accessible Auto-Advancing Showcase) */}
      <section className="grid grid-cols-1 lg:grid-cols-[1fr_1.08fr] gap-8 items-center pt-4 sm:pt-8">
        <div className="vero-home-reveal flex flex-col gap-6">
          <div className="flex items-center gap-3 flex-wrap">
            <OgStatus variant="success" pulse pill>
              SELF-HOSTED PAAS
            </OgStatus>
            <OgBadge className="bg-transparent font-mono text-xs">
              SINGLE GO BINARY · MIT OPEN SOURCE
            </OgBadge>
          </div>

          <h1 className="m-0 font-[var(--og-font-display)] text-4xl sm:text-5xl font-bold tracking-tight leading-[1.06] text-foreground">
            Drop in. Suit up. <span className="text-primary">Ship.</span>
          </h1>

          <p className="m-0 text-base text-muted max-w-[54ch] leading-relaxed">
            One lightweight Go binary with an embedded OG UI control panel. Run Docker &amp; Jenkins-style{" "}
            <code className="font-mono text-xs px-1 rounded bg-[var(--og-surface-inset-fill)]">veronica.yml</code>{" "}
            pipelines, query Postgres &amp; MySQL with throwaway runners, manage S3 storage &amp; remote SSH VPS nodes, and expose 30+ MCP tools over OAuth 2.1.
          </p>

          <div className="flex items-center gap-4 flex-wrap pt-1">
            <OgButton variant="primary" size="lg" shine onClick={primaryCta} className="vero-arrow-link">
              {isAuthenticated ? "Open Mission Control" : "Sign in to Control Panel"}
              <ArrowRight className="w-4 h-4 vero-arrow-head" aria-hidden="true" />
            </OgButton>
            <OgButton
              size="lg"
              onClick={() => scrollToSection("home-quickstart")}
            >
              <Terminal className="w-4 h-4" aria-hidden="true" />
              Run with Docker
            </OgButton>
          </div>

          {/* Red Hat inspired crimson accent bar metric callout strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 pt-6 border-t border-[var(--og-color-divider)]">
            <div className="border-l-[3px] border-[var(--og-color-accent)] pl-4 flex flex-col gap-1">
              <div className="font-[var(--og-font-display)] text-xl font-bold text-foreground tabular-nums">
                &lt; 20 MB
              </div>
              <div className="text-xs text-muted leading-relaxed">Single Go stdlib binary. Zero JVM or daemon bloat.</div>
            </div>
            <div className="border-l-[3px] border-[var(--og-color-accent)] pl-4 flex flex-col gap-1">
              <div className="font-[var(--og-font-display)] text-xl font-bold text-foreground">
                Jenkins-style
              </div>
              <div className="text-xs text-muted leading-relaxed">Docker-isolated <code className="font-mono">veronica.yml</code> build stages.</div>
            </div>
            <div className="border-l-[3px] border-[var(--og-color-accent)] pl-4 flex flex-col gap-1">
              <div className="font-[var(--og-font-display)] text-xl font-bold text-foreground tabular-nums">
                30+ Tools
              </div>
              <div className="text-xs text-muted leading-relaxed">Native OAuth 2.1 <code className="font-mono">/mcp</code> agent gateway.</div>
            </div>
          </div>
        </div>

        {/* Hero Visual Frame with clean Auto-Slide Telemetry Control Bar underneath */}
        <div
          ref={heroWrapRef}
          className="vero-home-reveal space-y-4"
          onMouseEnter={() => setHeroHover(true)}
          onMouseLeave={() => setHeroHover(false)}
          onFocusCapture={() => setHeroFocus(true)}
          onBlurCapture={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setHeroFocus(false);
          }}
        >
          <div ref={heroFrameRef}>
            <button
              type="button"
              onClick={() => openLightboxAt(heroIdx)}
              className="og-frame og-frame--browser grid-cols-1 w-full text-left cursor-pointer group transition-transform hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-[var(--og-color-focus-ring)]"
              aria-label={`Inspect full-size ${heroScreen.label} screenshot`}
            >
              <div className="w-full aspect-[1440/860] overflow-hidden bg-[var(--og-color-bg)]">
                <img
                  {...{ fetchpriority: "high" }} // spread: React 18 needs the lowercase name, its types reject it
                  src={isDark ? heroScreen.imageDark : heroScreen.image}
                  alt={heroScreen.alt}
                  className="w-full h-full object-cover object-top"
                />
              </div>
              <figcaption className="flex items-center justify-between gap-3">
                <span className="font-mono text-xs truncate">
                  {`0${heroIdx + 1} / 0${TOUR_SCREENS.length}`} · Veronica // {heroScreen.label}
                </span>
                <span className="inline-flex items-center gap-2 text-xs font-medium text-foreground shrink-0">
                  <Maximize2 className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                  Zoom preview
                </span>
              </figcaption>
            </button>
          </div>

          {/* Unobstructed Hero Telemetry + Accessible Auto-Advance Bar */}
          <div className="og-surface !rounded-[var(--og-radius-lg)] px-4 py-3 flex items-center justify-between gap-4 flex-wrap">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-12 h-12 shrink-0 flex items-center justify-center overflow-hidden">
                <div className="scale-[0.23] origin-center">
                  <ReactorCore running={4} total={4} dockerOk={true} />
                </div>
              </div>
              <div className="min-w-0 flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-ok shrink-0" aria-hidden="true" />
                  <span className="font-mono text-xs uppercase tracking-wider text-muted">ARC FLEET CORE</span>
                </div>
                <div className="text-[13px] font-bold text-foreground leading-tight whitespace-nowrap">
                  100% Healthy Swap
                </div>
                <div className="text-xs text-muted truncate">
                  Caddy TLS + rollback safety
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 ml-auto" role="group" aria-label="Hero slide controls">
              <div className="flex items-center">
                {TOUR_SCREENS.map((s, idx) => {
                  const active = idx === heroIdx;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setHeroIdx(idx)}
                      aria-label={`Show ${s.label} hero slide`}
                      aria-current={active ? "true" : undefined}
                      className="group h-[24px] min-w-[24px] inline-flex items-center justify-center cursor-pointer"
                    >
                      <span
                        className={cn(
                          "h-2 rounded-full overflow-hidden relative transition-all",
                          active
                            ? "w-8 bg-[var(--og-color-divider)]"
                            : "w-2 bg-[var(--og-color-divider)] group-hover:bg-[var(--og-color-text-muted)]"
                        )}
                      >
                      {active && (
                        <span
                          key={`hero-prog-${heroIdx}`}
                          style={{ "--slide-dur": `${HERO_SLIDE_MS}ms` } as React.CSSProperties}
                          className={cn(
                            "absolute inset-0 bg-[var(--og-color-accent)] rounded-full vero-slide-progress",
                            heroEffectivelyPaused && "is-paused"
                          )}
                        />
                      )}
                      </span>
                    </button>
                  );
                })}
              </div>

              <OgButton
                variant="ghost"
                size="sm"
                icon
                onClick={() => setHeroIdx((i) => (i - 1 + TOUR_SCREENS.length) % TOUR_SCREENS.length)}
                aria-label="Previous hero slide"
              >
                <ChevronLeft className="w-4 h-4" aria-hidden="true" />
              </OgButton>
              <OgButton
                variant="ghost"
                size="sm"
                icon
                onClick={() => setHeroUserPaused((p) => !p)}
                aria-label={heroUserPaused ? "Resume hero slideshow" : "Pause hero slideshow"}
                aria-pressed={heroUserPaused}
                title={heroUserPaused ? "Resume auto-play" : "Pause auto-play"}
              >
                {heroUserPaused ? <Play className="w-3.5 h-3.5" aria-hidden="true" /> : <Pause className="w-3.5 h-3.5" aria-hidden="true" />}
              </OgButton>
              <OgButton
                variant="ghost"
                size="sm"
                icon
                onClick={() => setHeroIdx((i) => (i + 1) % TOUR_SCREENS.length)}
                aria-label="Next hero slide"
              >
                <ChevronRight className="w-4 h-4" aria-hidden="true" />
              </OgButton>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive Product Tour (DigitalOcean + Datadog + Red Hat pattern) */}
      <section
        id="home-tour"
        ref={tourSectionRef}
        className="vero-home-reveal scroll-mt-24 space-y-6"
        onMouseEnter={() => setTourHover(true)}
        onMouseLeave={() => setTourHover(false)}
        onFocusCapture={() => setTourFocus(true)}
        onBlurCapture={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setTourFocus(false);
        }}
      >
        <div className="flex items-end justify-between gap-4 flex-wrap">
          <div className="flex flex-col gap-1">
            <div className="font-mono text-xs uppercase tracking-[0.14em] text-muted">
              INTERACTIVE PRODUCT TOUR
            </div>
            <h2 className="m-0 font-[var(--og-font-display)] text-2xl sm:text-3xl font-bold tracking-tight">
              Every infrastructure workflow, ready out of the box
            </h2>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <OgBadge className="bg-transparent font-mono text-xs">
              5 CORE SURFACES · SANITIZED SCREENS
            </OgBadge>
            <OgButton
              size="sm"
              onClick={() => setTourUserPaused((p) => !p)}
              aria-pressed={tourUserPaused}
              aria-label={tourUserPaused ? "Resume product tour auto-advance" : "Pause product tour auto-advance"}
            >
              {tourUserPaused ? <Play className="w-3.5 h-3.5" aria-hidden="true" /> : <Pause className="w-3.5 h-3.5" aria-hidden="true" />}
              <span>{tourUserPaused ? "Auto-play paused" : "Auto-advancing"}</span>
            </OgButton>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
          {/* Left vertical layer tabs */}
          <div
            role="tablist"
            aria-label="Veronica product screens"
            aria-orientation="vertical"
            className="lg:col-span-4 space-y-3"
          >
            {TOUR_SCREENS.map((s, idx) => {
              const selected = idx === tourIdx;
              return (
                <button
                  key={s.id}
                  ref={(el) => {
                    tabBtnRefs.current[idx] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`tour-tab-${s.id}`}
                  aria-selected={selected}
                  aria-controls={`tour-panel-${s.id}`}
                  tabIndex={selected ? 0 : -1}
                  onKeyDown={(e) => handleTourTabKeyDown(e, idx)}
                  onClick={() => setTourIdx(idx)}
                  className={cn(
                    "flex flex-col gap-1 w-full text-left og-surface !rounded-[var(--og-radius-lg)] px-4 py-4 transition-all cursor-pointer border relative overflow-hidden",
                    selected
                      ? "!border-[var(--og-color-accent)] !bg-[color-mix(in_oklab,var(--og-color-accent)_8%,var(--og-surface-raised-fill))] shadow-sm"
                      : "hover:!border-[var(--og-color-focus-ring)] opacity-85 hover:opacity-100"
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs uppercase tracking-[0.12em] text-foreground/75">
                      {s.eyebrow}
                    </span>
                    <OgBadge variant={selected ? 6 : undefined}>{`0${idx + 1}`}</OgBadge>
                  </div>
                  <div className="font-[var(--og-font-display)] text-[15px] font-bold text-foreground">
                    {s.label}
                  </div>
                  {selected && (
                    <>
                      <p className="m-0 text-xs text-muted leading-relaxed pb-1">
                        {s.summary}
                      </p>
                      <span
                        key={`tour-prog-${tourIdx}`}
                        aria-hidden="true"
                        style={{ "--slide-dur": `${TOUR_SLIDE_MS}ms` } as React.CSSProperties}
                        className={cn(
                          "absolute bottom-0 left-0 right-0 h-[2.5px] bg-[var(--og-color-accent)] vero-slide-progress",
                          tourEffectivelyPaused && "is-paused"
                        )}
                      />
                    </>
                  )}
                </button>
              );
            })}
          </div>

          {/* Right screenshot frame + clean caption strip + outcome bullets */}
          <div
            role="tabpanel"
            id={`tour-panel-${activeScreen.id}`}
            aria-labelledby={`tour-tab-${activeScreen.id}`}
            className="lg:col-span-8 space-y-4"
          >
            <div ref={tourFrameRef}>
              <figure className="og-frame og-frame--browser grid-cols-1 shadow-lg">
                <div className="w-full aspect-[1440/860] overflow-hidden bg-[var(--og-color-bg)]">
                  <img
                    src={isDark ? activeScreen.imageDark : activeScreen.image}
                    alt={activeScreen.alt}
                    loading="lazy"
                    className="w-full h-full object-cover object-top"
                  />
                </div>
                <figcaption className="flex items-center justify-between gap-3 flex-wrap !px-4 !py-3">
                  <div className="min-w-0 flex-1 space-y-2">
                    <strong className="text-foreground text-xs block">{activeScreen.title}</strong>
                    <div className="flex items-center gap-2 flex-wrap">
                      {activeScreen.callouts.map((pill) => (
                        <OgBadge key={pill} className="font-mono text-xs">
                          {pill}
                        </OgBadge>
                      ))}
                    </div>
                  </div>
                  <OgButton
                    size="sm"
                    onClick={() => openLightboxAt(tourIdx)}
                    aria-label={`Expand ${activeScreen.label} screenshot`}
                    className="shrink-0"
                  >
                    <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Expand
                  </OgButton>
                </figcaption>
              </figure>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {activeScreen.outcomes.map((item) => (
                <div
                  key={item}
                  className="og-surface og-surface--inset !rounded-[var(--og-radius-md)] p-4 flex items-start gap-3 text-xs leading-relaxed text-muted-fg"
                >
                  <span className="h-[1lh] flex items-center shrink-0"><Check className="w-4 h-4 text-ok" aria-hidden="true" /></span>
                  <span className="leading-relaxed">{item}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Interactive Animated Architecture Diagram */}
      <ArchitectureDiagram />

      {/* Features Bento + Docker / Jenkins Pipeline Spotlight */}
      <section id="home-features" className="scroll-mt-24 space-y-8">
        <div className="vero-home-reveal flex items-end justify-between gap-3 flex-wrap">
          <div className="flex flex-col gap-1">
            <div className="font-mono text-xs uppercase tracking-[0.14em] text-muted">
              CAPABILITIES &amp; PIPELINES
            </div>
            <h2 className="m-0 font-[var(--og-font-display)] text-2xl sm:text-3xl font-bold tracking-tight">
              Everything your VPS needs in one pane
            </h2>
          </div>
          <OgBadge className="bg-transparent">Built on OG UI · 7 Themes</OgBadge>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {FEATURES.map((f) => (
            <article
              key={f.title}
              className={`vero-home-reveal og-card og-card--tint-${f.tint} og-spotlight flex flex-col gap-4`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="og-surface og-surface--inset !rounded-[var(--og-radius-sm)] w-8 h-8 inline-flex items-center justify-center shrink-0">
                    {f.icon}
                  </span>
                  <h3 className="m-0 text-sm font-bold text-foreground">{f.title}</h3>
                </div>
              </div>
              <p className="m-0 text-xs text-muted leading-relaxed flex-1">{f.desc}</p>
              <div className="flex flex-wrap gap-2 pt-1">
                {f.badges.map((b) => (
                  <OgBadge key={b} className="font-mono text-xs">
                    {b}
                  </OgBadge>
                ))}
              </div>
            </article>
          ))}
        </div>

        {/* Pipeline-as-Code Spotlight: Jenkins-style stages on Docker */}
        <div className="vero-home-reveal og-card !p-6 lg:!p-8 grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-center">
          <div className="lg:col-span-5 flex flex-col gap-4">
            <div className="flex items-center gap-2 flex-wrap">
              <OgBadge variant={6}>veronica.yml</OgBadge>
              <OgBadge>Similar to Docker + Jenkins Pipelines</OgBadge>
            </div>
            <h3 className="m-0 font-[var(--og-font-display)] text-xl sm:text-2xl font-bold text-foreground">
              Jenkins-style stage pipelines without running Jenkins
            </h3>
            <p className="m-0 text-xs sm:text-sm text-muted leading-relaxed">
              Every build gets numbered stages, masked secrets (<code className="font-mono">****</code>), and full per-stage logs. Custom steps spin up throwaway Docker containers so failed builds never touch your live app.
            </p>

            {/* Compact visual stage progression */}
            <div className="space-y-2">
              {PIPELINE_STAGES.map((stItem, i) => (
                <div
                  key={stItem.name}
                  className="og-surface og-surface--inset !rounded-[var(--og-radius-md)] px-3 py-2 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono text-xs text-muted w-4">{i + 1}.</span>
                    <span className="w-2 h-2 rounded-full bg-ok shrink-0" aria-hidden="true" />
                    <strong className="text-foreground">{stItem.name}</strong>
                    <code className="font-mono text-xs text-muted truncate">{stItem.runner}</code>
                  </div>
                  <OgBadge variant={stItem.status === "live" ? "success" : undefined} className="font-mono text-xs shrink-0">
                    {stItem.time}
                  </OgBadge>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-7 min-w-0">
            <OgCodeBlock
              title="veronica.yml · pipeline as code"
              language="yaml"
              copyable
              code={VERONICA_YML_SAMPLE}
            />
          </div>
        </div>
      </section>

      {/* Enterprise Security & Trust Strip (Red Hat Style) */}
      <section className="vero-home-reveal flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <div className="font-mono text-xs uppercase tracking-[0.14em] text-muted">
            SECURITY POSTURE
          </div>
          <h2 className="m-0 font-[var(--og-font-display)] text-2xl sm:text-3xl font-bold tracking-tight">
            Hardened by default, transparent by design
          </h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6">
          {SECURITY_PILLARS.map((pillar) => (
            <div key={pillar.title} className="og-card flex flex-col gap-3">
              <div className="flex items-center gap-2">
                <span className="og-surface og-surface--inset !rounded-[var(--og-radius-sm)] w-8 h-8 inline-flex items-center justify-center shrink-0">
                  {pillar.icon}
                </span>
                <strong className="text-sm text-foreground">{pillar.title}</strong>
              </div>
              <p className="m-0 text-xs text-muted leading-relaxed">{pillar.detail}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Quick Start */}
      <section id="home-quickstart" className="vero-home-reveal scroll-mt-24 space-y-6">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex flex-col gap-1">
            <div className="font-mono text-xs uppercase tracking-[0.14em] text-muted">QUICK START</div>
            <h2 className="m-0 font-[var(--og-font-display)] text-2xl font-bold">
              Launch in under a minute
            </h2>
          </div>
          <OgSegmented
            label="Quick start method"
            value={qsTab}
            onValueChange={setQsTab}
            options={QUICKSTART_TABS}
          />
        </div>

        <OgCodeBlock
          title={snippet.title}
          language={snippet.language}
          terminal
          copyable
          code={snippet.code}
        />
      </section>

      {/* Footer */}
      <footer className="vero-home-reveal og-surface flex items-center justify-between gap-4 flex-wrap px-6 sm:px-6 py-6 text-xs text-muted">
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-x-3 gap-y-1 flex-wrap">
            <img src="/logo.svg" alt="" className="w-5 h-5" />
            <span className="font-bold tracking-[0.14em] text-foreground">VERONICA</span>
            <span>Self-hosted Docker &amp; Cloud PaaS · MIT licensed</span>
          </div>
          <span>
            Built by{" "}
            <a className="hover:text-foreground underline underline-offset-2" href="https://about.ogom.in/" target="_blank" rel="noopener noreferrer author">
              Omkar Lande
            </a>{" "}
            · Powered by{" "}
            <a className="hover:text-foreground underline underline-offset-2" href="https://veronica.ogom.in/" target="_blank" rel="noopener noreferrer">
              Veronica
            </a>{" "}
            · Designed by{" "}
            <a className="hover:text-foreground underline underline-offset-2" href="https://ui.ogom.in/" target="_blank" rel="noopener noreferrer">
              OG UI
            </a>
          </span>
        </div>
        <div className="flex items-center gap-4 flex-wrap">
          <button
            type="button"
            onClick={() => scrollToSection("home-tour")}
            className="hover:text-foreground cursor-pointer inline-flex items-center gap-1 min-h-6 pointer-coarse:min-h-11"
          >
            <Activity className="w-3.5 h-3.5" aria-hidden="true" />
            Tour
          </button>
          <button
            type="button"
            onClick={() => scrollToSection("home-architecture")}
            className="hover:text-foreground cursor-pointer inline-flex items-center gap-1 min-h-6 pointer-coarse:min-h-11"
          >
            <Layers className="w-3.5 h-3.5" aria-hidden="true" />
            Architecture
          </button>
          <a
            href="https://github.com/OmkarLande/veronica"
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-foreground inline-flex items-center gap-1 min-h-6 pointer-coarse:min-h-11"
          >
            GitHub <ExternalLink className="w-3 h-3" aria-hidden="true" />
          </a>
          <a
            href="https://hub.docker.com/r/creativeog/veronica"
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-foreground inline-flex items-center gap-1 min-h-6 pointer-coarse:min-h-11"
          >
            Docker Hub <ExternalLink className="w-3 h-3" aria-hidden="true" />
          </a>
          <OgButton variant="primary" size="sm" onClick={primaryCta}>
            {isAuthenticated ? "Open Dashboard" : "Sign in"}
          </OgButton>
        </div>
      </footer>

      {/* Screenshot Lightbox Dialog */}
      {lightboxOpen && (
        <OgDialog
          open
          onOpenChange={setLightboxOpen}
          className="og-dialog--wide"
          title={lightboxScreen.label}
          description={lightboxScreen.title}
        >
          <div className="space-y-4">
            <div className="og-frame og-frame--browser">
              <div className="w-full aspect-[1440/860] overflow-hidden bg-[var(--og-color-bg)]">
                <img
                  src={isDark ? lightboxScreen.imageDark : lightboxScreen.image}
                  alt={lightboxScreen.alt}
                  className="w-full h-full object-contain"
                />
              </div>
            </div>
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2">
                <OgButton
                  size="sm"
                  onClick={() => setLightboxIdx((i) => (i - 1 + TOUR_SCREENS.length) % TOUR_SCREENS.length)}
                >
                  <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                  Prev screen
                </OgButton>
                <OgButton
                  size="sm"
                  onClick={() => setLightboxIdx((i) => (i + 1) % TOUR_SCREENS.length)}
                >
                  Next screen
                  <ChevronRight className="w-4 h-4" aria-hidden="true" />
                </OgButton>
                <span className="font-mono text-xs text-muted">
                  {lightboxIdx + 1} / {TOUR_SCREENS.length}
                </span>
              </div>
              <OgButton variant="primary" size="sm" onClick={() => { setLightboxOpen(false); primaryCta(); }}>
                {isAuthenticated ? "Open Dashboard" : "Sign in to Try Live"}
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </OgButton>
            </div>
          </div>
        </OgDialog>
      )}
    </main>
  );
}
