import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { OgButton, OgCard, OgEmptyState, OgKbd, OgSkeleton, OgSurface, useOgToast } from "@og-ui/react";
import { CommandPalette } from "@/components/CommandPalette";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { PasswordCheck } from "@/components/PasswordCheck";
import { Topbar, type NavKey } from "@/components/Topbar";
import { isAdmin, setAccess } from "@/lib/access";
import { api, clearTopology, latestGate, loadTopology, setUnauthorizedHandler } from "@/lib/api";
import { lazyModal, lazyNamed } from "@/lib/lazy";
import { isEditableTarget } from "@/lib/shortcuts";
import { useRouteMotion } from "@/lib/motion";
import { useStreamer } from "@/lib/streamer";
import { prerendered, prerenderSettled, showPrerenderWhileChecking } from "@/lib/prerender";
import { storage } from "@/lib/utils";
import type { DBConn, Deployment, MeInfo, Project, Template, TopologyGraph } from "@/types";

const AddServerModal = lazyModal(() => import("@/components/modals/AddServerModal"), "AddServerModal");
const BuildModal = lazyModal(() => import("@/components/modals/BuildModal"), "BuildModal");
const ConnectDbContainerModal = lazyModal(() => import("@/components/modals/ConnectDbContainerModal"), "ConnectDbContainerModal");
const DatabaseFormModal = lazyModal(() => import("@/components/modals/DatabaseFormModal"), "DatabaseFormModal");
const InstallServiceModal = lazyModal(() => import("@/components/modals/InstallServiceModal"), "InstallServiceModal");
const LogsModal = lazyModal(() => import("@/components/modals/LogsModal"), "LogsModal");
const ProjectFormModal = lazyModal(() => import("@/components/modals/ProjectFormModal"), "ProjectFormModal");
const ShortcutsModal = lazyModal(() => import("@/components/modals/ShortcutsModal"), "ShortcutsModal");
const WebhookModal = lazyModal(() => import("@/components/modals/WebhookModal"), "WebhookModal");
const AuditPage = lazyNamed(() => import("@/pages/AuditPage"), "AuditPage");
const ContainersPage = lazyNamed(() => import("@/pages/ContainersPage"), "ContainersPage");
const DatabaseDetailPage = lazyNamed(() => import("@/pages/DatabaseDetailPage"), "DatabaseDetailPage");
const DatabasesPage = lazyNamed(() => import("@/pages/DatabasesPage"), "DatabasesPage");
const DeploymentDetailPage = lazyNamed(() => import("@/pages/DeploymentDetailPage"), "DeploymentDetailPage");
const OverviewPage = lazyNamed(() => import("@/pages/OverviewPage"), "OverviewPage");
const ProjectDetailPage = lazyNamed(() => import("@/pages/ProjectDetailPage"), "ProjectDetailPage");
const ProjectsPage = lazyNamed(() => import("@/pages/ProjectsPage"), "ProjectsPage");
const RenderPage = lazyNamed(() => import("@/pages/RenderPage"), "RenderPage");
const RenderServicePage = lazyNamed(() => import("@/pages/RenderServicePage"), "RenderServicePage");
const StoragePage = lazyNamed(() => import("@/pages/StoragePage"), "StoragePage");
const ServersPage = lazyNamed(() => import("@/pages/ServersPage"), "ServersPage");
const SettingsPage = lazyNamed(() => import("@/pages/SettingsPage"), "SettingsPage");
const ServicesPage = lazyNamed(() => import("@/pages/ServicesPage"), "ServicesPage");
const TeamPage = lazyNamed(() => import("@/pages/TeamPage"), "TeamPage");
const TwoFactorSetup = lazyNamed(() => import("@/components/TwoFactorSetup"), "TwoFactorSetup");
const VercelPage = lazyNamed(() => import("@/pages/VercelPage"), "VercelPage");
const VercelProjectPage = lazyNamed(() => import("@/pages/VercelProjectPage"), "VercelProjectPage");

const HomePage = lazyNamed(() => import("@/pages/HomePage"), "HomePage");
const JoinPage = lazyNamed(() => import("@/pages/JoinPage"), "JoinPage");
const LoginPage = lazyNamed(() => import("@/pages/LoginPage"), "LoginPage");

const PAGES: Record<string, { preload: () => Promise<boolean> }> = {
  home: HomePage,
  join: JoinPage,
  login: LoginPage,
  overview: OverviewPage,
  projects: ProjectsPage,
  project: ProjectDetailPage,
  deployment: DeploymentDetailPage,
  services: ServicesPage,
  databases: DatabasesPage,
  database: DatabaseDetailPage,
  vercel: VercelPage,
  "vercel-project": VercelProjectPage,
  render: RenderPage,
  "render-service": RenderServicePage,
  storage: StoragePage,
  containers: ContainersPage,
  servers: ServersPage,
  audit: AuditPage,
  settings: SettingsPage,
  team: TeamPage,
};
const MODALS = [AddServerModal, BuildModal, ConnectDbContainerModal, DatabaseFormModal, InstallServiceModal, LogsModal, ProjectFormModal, ShortcutsModal, WebhookModal];

const LANDING_TITLE = typeof document === "undefined" ? "" : document.title;
const EMPTY_GRAPH: TopologyGraph = { servers: [], projects: [], services: [], databases: [] };

function parseRoute(hash: string): { nav: NavKey; page: string; param?: string } {
  const [path, qs = ""] = (hash.replace(/^#/, "") || "/").split("?");
  if (path === "/storage") return { nav: "storage", page: "storage", param: new URLSearchParams(qs).get("p") ?? "" };
  if (path === "/home") return { nav: "home", page: "home" };
  if (path === "/login") return { nav: "overview", page: "login" };
  if (path === "/") return { nav: "overview", page: "overview" };
  if (path === "/projects") return { nav: "projects", page: "projects" };
  let m = path.match(/^\/projects\/([\w]+)$/);
  if (m) return { nav: "projects", page: "project", param: m[1] };
  m = path.match(/^\/deployments\/([\w]+)$/);
  if (m) return { nav: "projects", page: "deployment", param: m[1] };
  if (path === "/services") return { nav: "services", page: "services" };
  if (path === "/databases") return { nav: "databases", page: "databases" };
  m = path.match(/^\/databases\/([\w]+)$/);
  if (m) return { nav: "databases", page: "database", param: m[1] };
  if (path === "/vercel") return { nav: "vercel", page: "vercel" };
  m = path.match(/^\/vercel\/([\w-]+)$/);
  if (m) return { nav: "vercel", page: "vercel-project", param: m[1] };
  if (path === "/render") return { nav: "render", page: "render" };
  m = path.match(/^\/render\/([\w-]+)$/);
  if (m) return { nav: "render", page: "render-service", param: m[1] };
  if (path === "/containers") return { nav: "containers", page: "containers" };
  m = path.match(/^\/containers\/([\w-]+)$/);
  if (m) return { nav: "containers", page: "containers", param: m[1] };
  if (path === "/servers") return { nav: "servers", page: "servers" };
  if (path === "/audit") return { nav: "audit", page: "audit" };
  if (path === "/settings") return { nav: "settings", page: "settings" };
  if (path === "/settings/team") return { nav: "settings", page: "team" };
  m = path.match(/^\/join\/(\w+)$/);
  if (m) return { nav: "home", page: "join", param: m[1] };
  return { nav: "overview", page: "overview" };
}

// Members get a "no access" page for anything else.
const MEMBER_PAGES = ["home", "login", "join", "overview", "projects", "project", "deployment", "databases", "database", "settings"];

// Also read by web/static/boot.js, which drops the prerendered landing page for signed-in visitors.
const wasSignedIn = () => storage.get("veronica.signedIn", false);

/** Fetches the code for the first screen while the sign-in check runs. */
export function preloadFirstPage(): Promise<boolean> {
  if (prerendered) return HomePage.preload();
  const { page } = parseRoute(location.hash);
  return PAGES[wasSignedIn() || page === "join" ? page : "login"].preload();
}

const splash = (
  <div className="min-h-screen grid place-items-center p-6">
    <OgCard className="w-full max-w-[360px] text-center" aria-busy="true">
      <div className="flex flex-col items-center gap-3">
        <img src="/logo.svg" alt="" className="w-12 h-12 mx-auto" />
        <div className="text-xs font-mono uppercase tracking-[0.18em] text-muted">Initializing Veronica</div>
        <OgSkeleton shape="text" className="w-40 mx-auto" />
      </div>
    </OgCard>
  </div>
);

export function App() {
  const [me, setMe] = useState<MeInfo | null>(null);
  setAccess(me);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [hash, setHash] = useState(() => location.hash || "#/");
  const [refreshKey, setRefreshKey] = useState(0);
  const ogToast = useOgToast();
  const streamer = useStreamer();

  const [graph, setGraph] = useState<TopologyGraph>(EMPTY_GRAPH);
  const graphGate = useRef(latestGate());
  const [cmdOpen, setCmdOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [chord, setChord] = useState<"G" | "C" | null>(null);
  const chordTimerRef = useRef<number | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  useRouteMotion(mainRef, `${me ? "in" : "out"}:${hash}`);

  const [projModal, setProjModal] = useState<{ open: boolean; project: Project | null }>({ open: false, project: null });
  const [buildProj, setBuildProj] = useState<Project | null>(null);
  const [webhookModal, setWebhookModal] = useState<{ open: boolean; data: { url: string; secret: string; contentType: string } | null }>({ open: false, data: null });
  const [installTpl, setInstallTpl] = useState<Template | null>(null);
  const [dbModal, setDbModal] = useState<{ open: boolean; db: DBConn | null }>({ open: false, db: null });
  const [connectDbTarget, setConnectDbTarget] = useState<{ container: string; serverId: string; kind: "postgres" | "mysql" } | null>(null);
  const [addServerOpen, setAddServerOpen] = useState(false);
  const [logsModal, setLogsModal] = useState<{ open: boolean; title: string; text: string }>({ open: false, title: "", text: "" });

  const toast = useCallback(
    (msg: string, bad = false) => {
      ogToast(msg, { variant: bad ? "danger" : "success", duration: bad ? 7000 : 3500 });
    },
    [ogToast]
  );

  const toggleStreamer = useCallback(() => {
    const next = !streamer.enabled;
    streamer.setEnabled(next);
    ogToast(next ? "Streamer mode enabled" : "Streamer mode disabled", {
      variant: next ? "warning" : "accent",
      description: next ? "IPs, domains, hosts, buckets and secrets are masked." : "Live infrastructure details restored.",
      duration: 2800,
    });
  }, [streamer, ogToast]);

  /** Call before syncGraph, so both share the new request. */
  const bumpRefresh = useCallback(() => {
    clearTopology();
    setRefreshKey((k) => k + 1);
  }, []);

  const clearSession = useCallback(() => {
    graphGate.current.cancel();
    clearTopology();
    setAccess(null);
    setMe(null);
    setGraph(EMPTY_GRAPH);
  }, []);

  const syncGraph = useCallback(() => {
    const isCurrent = graphGate.current.next();
    loadTopology()
      .then((t) => {
        if (!isCurrent()) return;
        // Keep the last known list when only that one failed
        setGraph((last) => {
          const failed = Object.keys(t.errors) as (keyof TopologyGraph)[];
          return { ...t.graph, ...Object.fromEntries(failed.map((part) => [part, last[part]])) };
        });
      })
      .catch(() => {});
  }, []);

  const refreshMe = useCallback(() => {
    api<MeInfo>("GET", "/api/me").then(setMe, () => {}); // a 401 already signs out
  }, []);

  const boot = useCallback(async () => {
    setCheckingAuth(true);
    try {
      // Signed in last time: ask for the account at once. An expired session is just a 401.
      const signedIn = wasSignedIn() || (await api<{ signedIn: boolean }>("GET", "/api/session")).signedIn;
      const m = signedIn ? await api<MeInfo>("GET", "/api/me") : null;
      if (!m) {
        clearSession();
      } else {
        setMe(m);
        setAccess(m); // syncGraph asks before the next render
        if (m.mustSetUp2fa) {
          graphGate.current.cancel();
          clearTopology();
          setGraph(EMPTY_GRAPH);
        } else {
          syncGraph();
        }
      }
    } catch {
      clearSession();
    } finally {
      prerenderSettled();
      setCheckingAuth(false);
    }
  }, [clearSession, syncGraph]);

  useEffect(() => {
    setUnauthorizedHandler(clearSession);
    boot();
  }, [boot, clearSession]);

  useEffect(() => {
    const onHash = () => setHash(location.hash || "#/");
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // Link hovered or focused: fetch its page before the click. Forms follow once the first screen has settled.
  const signedIn = !!me;
  useEffect(() => {
    if (!signedIn) return;
    const onIntent = (e: Event) => {
      const href = e.target instanceof Element && e.target.closest('a[href^="#/"]')?.getAttribute("href");
      if (href) void PAGES[parseRoute(href).page].preload();
    };
    const timer = window.setTimeout(() => MODALS.forEach((m) => void m.preload()), 2000);
    document.addEventListener("pointerover", onIntent);
    document.addEventListener("focusin", onIntent);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", onIntent);
      document.removeEventListener("focusin", onIntent);
    };
  }, [signedIn]);

  // Forms open with the servers known so far; fresh ones fill in when they arrive.
  const openNewProject = useCallback(() => {
    syncGraph();
    setProjModal({ open: true, project: null });
  }, [syncGraph]);

  const openEditProject = useCallback((project: Project) => {
    syncGraph();
    setProjModal({ open: true, project });
  }, [syncGraph]);

  const openNewDb = useCallback(() => {
    syncGraph();
    setDbModal({ open: true, db: null });
  }, [syncGraph]);

  const openEditDb = useCallback((db: DBConn) => {
    syncGraph();
    setDbModal({ open: true, db });
  }, [syncGraph]);

  const openWebhook = useCallback(async (projectId: string) => {
    setWebhookModal({ open: true, data: null });
    try {
      const w = await api<{ url: string; secret: string; contentType: string }>("GET", `/api/projects/${projectId}/webhook`);
      setWebhookModal({ open: true, data: w });
    } catch (ex) {
      setWebhookModal({ open: false, data: null });
      toast(ex instanceof Error ? ex.message : String(ex), true);
    }
  }, [toast]);

  // Build = deploy with the project's saved settings and env; Options opens the branch/commit dialog.
  const buildNow = useCallback(async (p: Project) => {
    try {
      const d = await api<Deployment>("POST", `/api/projects/${p.id}/deploy`, {});
      location.hash = `#/deployments/${d.id}`;
    } catch (ex) {
      toast(ex instanceof Error ? ex.message : String(ex), true);
    }
  }, [toast]);

  const anyModalOpen =
    cmdOpen ||
    shortcutsOpen ||
    projModal.open ||
    !!buildProj ||
    webhookModal.open ||
    !!installTpl ||
    dbModal.open ||
    !!connectDbTarget ||
    addServerOpen ||
    logsModal.open;

  const current = parseRoute(hash);

  // A page change moves keyboard and screen-reader focus to the new page. Sub-folders in Storage stay on the same page.
  const path = hash.split("?")[0];
  const prevPath = useRef(path);
  useEffect(() => {
    if (prevPath.current === path) return;
    prevPath.current = path;
    mainRef.current?.focus({ preventScroll: true });
  }, [path]);

  useEffect(() => {
    const clearChord = () => {
      setChord(null);
      if (chordTimerRef.current) {
        clearTimeout(chordTimerRef.current);
        chordTimerRef.current = null;
      }
    };

    const startChord = (kind: "G" | "C") => {
      clearChord();
      setChord(kind);
      chordTimerRef.current = window.setTimeout(clearChord, 1200);
    };

    const onKey = (e: KeyboardEvent) => {
      if (!me) return;

      // Ctrl+K / Cmd+K works even inside inputs
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        clearChord();
        syncGraph();
        setCmdOpen((v) => !v);
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;

      if (e.key === "Escape") {
        clearChord();
        return;
      }

      // Skip page-level shortcuts when a modal/dialog is open
      if (anyModalOpen) return;

      const k = e.key.toLowerCase();

      if (chord === "G") {
        e.preventDefault();
        clearChord();
        const goMap: Record<string, string> = {
          h: "#/home",
          o: "#/",
          p: "#/projects",
          v: "#/services",
          d: "#/databases",
          e: "#/vercel",
          r: "#/render",
          c: "#/containers",
          s: "#/servers",
          t: "#/storage",
          a: "#/audit",
          ",": "#/settings",
        };
        if (goMap[k] && (isAdmin() || "hopd,".includes(k))) location.hash = goMap[k];
        return;
      }

      if (chord === "C") {
        e.preventDefault();
        clearChord();
        if (!isAdmin()) return;
        if (k === "p") openNewProject();
        else if (k === "d") openNewDb();
        else if (k === "s") setAddServerOpen(true);
        return;
      }

      if (e.key === "/" ) {
        e.preventDefault();
        syncGraph();
        setCmdOpen(true);
        return;
      }

      if (e.key === "S" && e.shiftKey) {
        e.preventDefault();
        clearChord();
        toggleStreamer();
        return;
      }

      if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }

      if (k === "g") {
        e.preventDefault();
        startChord("G");
        return;
      }

      if (k === "c" && isAdmin()) {
        e.preventDefault();
        startChord("C");
        return;
      }

      if (k === "f") {
        const searchEl = document.querySelector<HTMLInputElement>('[data-page-search="true"]');
        if (searchEl) {
          e.preventDefault();
          searchEl.focus();
          searchEl.select();
        }
        return;
      }

      if (k === "r") {
        e.preventDefault();
        bumpRefresh();
        toast("Refreshed");
        return;
      }

      if (k === "n" && isAdmin()) {
        e.preventDefault();
        if (current.nav === "databases") openNewDb();
        else if (current.nav === "servers") setAddServerOpen(true);
        else if (current.nav === "storage") window.dispatchEvent(new Event("veronica:new"));
        else if (current.nav === "services") {
          const searchEl = document.querySelector<HTMLInputElement>('[data-page-search="true"]');
          searchEl?.focus();
        } else {
          openNewProject();
        }
      }
    };

    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (chordTimerRef.current) clearTimeout(chordTimerRef.current);
    };
  }, [me, anyModalOpen, chord, current.nav, syncGraph, bumpRefresh, openNewProject, openNewDb, toast, toggleStreamer]);

  // Dashboard pages set their own title in PageHeader.
  const publicPage = !me || current.page === "home";
  useEffect(() => {
    if (current.page === "join") return; // sets its own
    if (publicPage) document.title = current.page === "home" || current.page === "overview" ? LANDING_TITLE : "Sign in · Veronica";
    else if (me?.mustSetUp2fa) document.title = "Two-factor login · Veronica";
    else if (!MEMBER_PAGES.includes(current.page) && !isAdmin()) document.title = "No access · Veronica";
  }, [publicPage, current.page, me]);

  const logout = async () => {
    graphGate.current.cancel();
    await api("POST", "/api/logout").catch(() => {});
    clearSession();
  };

  useEffect(() => {
    if (!checkingAuth) storage.set("veronica.signedIn", !!me);
  }, [me, checkingAuth]);

  if (checkingAuth && current.page !== "join" && !showPrerenderWhileChecking()) {
    return splash;
  }

  if (current.page === "join" && current.param) {
    return (
      <Suspense fallback={splash}>
        <JoinPage
          token={current.param}
          onDone={(signedIn) => {
            location.hash = signedIn ? "#/" : "#/login";
            if (!signedIn) clearSession();
            void boot();
          }}
        />
      </Suspense>
    );
  }

  if (!me) {
    const showPublicHome = current.page === "overview" || current.page === "home";
    if (showPublicHome) {
      const home = (
        <HomePage
          onSignIn={() => {
            location.hash = "#/login";
          }}
        />
      );
      // The prerendered HTML hydrates in one go; behind a Suspense boundary it would wait for idle time.
      return prerendered && HomePage.isLoaded() ? home : <Suspense fallback={splash}>{home}</Suspense>;
    }
    return (
      <Suspense fallback={splash}>
        <LoginPage
          onBackHome={() => {
            location.hash = "#/home";
          }}
          onSuccess={() => {
            if (location.hash === "#/login") location.hash = "#/";
            void boot();
          }}
        />
      </Suspense>
    );
  }

  if (me.mustSetUp2fa) {
    return (
      <Suspense fallback={null}>
        <main className="min-h-screen grid place-items-center px-4 py-8">
          <OgCard className="w-full max-w-[440px]">
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2">
                <h1 className="text-lg font-bold m-0">Set up two-factor login</h1>
                <OgButton variant="ghost" size="sm" onClick={logout}>Log out</OgButton>
              </div>
              <p className="text-sm text-muted m-0">
                {me.role === "owner" ? "You control every server connected here" : "Admins can reach every server"}, so a password alone isn't enough. This takes a minute.
              </p>
              <TwoFactorSetup onDone={() => void boot()} />
            </div>
          </OgCard>
          <PasswordCheck />
        </main>
      </Suspense>
    );
  }

  if (current.page === "home") {
    return (
      <Suspense fallback={splash}>
        <HomePage
          isAuthenticated
          user={me.user}
          onSignIn={() => {
            location.hash = "#/";
          }}
          onOpenDashboard={() => {
            location.hash = "#/";
          }}
        />
      </Suspense>
    );
  }

  return (
    <div className="min-h-screen max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 pt-4 pb-8 flex flex-col gap-6">
      <a
        href="#main"
        onClick={(e) => {
          e.preventDefault(); // the hash is the router
          mainRef.current?.focus();
        }}
        className="og-button og-button--primary sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:px-4 focus:py-2"
      >
        Skip to content
      </a>
      <Topbar
        activeNav={current.nav}
        user={me.user}
        onNewProject={openNewProject}
        onOpenCmd={() => {
          syncGraph();
          setCmdOpen(true);
        }}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onLogout={logout}
        onToggleStreamer={toggleStreamer}
      />

      <main ref={mainRef} tabIndex={-1} className="w-full min-w-0 outline-none">
        <ErrorBoundary resetKey={`${current.page}:${current.param ?? ""}`}>
        <Suspense fallback={<OgSkeleton shape="text" className="w-40" />}>
        {!MEMBER_PAGES.includes(current.page) && !isAdmin() ? (
          <OgEmptyState title="No access" description="Only admins can open this page." actions={<a href="#/" className="og-button">Go to Overview</a>} />
        ) : (<>
        {current.page === "overview" && (
          <OverviewPage me={me} refreshKey={refreshKey} onNewProject={openNewProject} />
        )}
        {current.page === "projects" && (
          <ProjectsPage
            refreshKey={refreshKey}
            onNewProject={openNewProject}
            onBuildProject={buildNow}
            onBuildOptions={(p) => setBuildProj(p)}
          />
        )}
        {current.page === "project" && current.param && (
          <ProjectDetailPage
            id={current.param}
            refreshKey={refreshKey}
            onEditProject={openEditProject}
            onBuildProject={buildNow}
            onBuildOptions={(p) => setBuildProj(p)}
            onOpenWebhook={openWebhook}
            onShowLogs={(title, text) => setLogsModal({ open: true, title, text })}
            onConnectDbContainer={(target) => setConnectDbTarget(target)}
            onToast={toast}
          />
        )}
        {current.page === "deployment" && current.param && (
          <DeploymentDetailPage id={current.param} onToast={toast} />
        )}
        {current.page === "services" && (
          <ServicesPage
            refreshKey={refreshKey}
            onInstallTemplate={(tpl) => {
              syncGraph();
              setInstallTpl(tpl);
            }}
            onShowLogs={(title, text) => setLogsModal({ open: true, title, text })}
            onRefresh={bumpRefresh}
            onToast={toast}
          />
        )}
        {current.page === "databases" && (
          <DatabasesPage
            refreshKey={refreshKey}
            onNewDb={openNewDb}
            onRefresh={bumpRefresh}
            onToast={toast}
          />
        )}
        {current.page === "database" && current.param && (
          <DatabaseDetailPage
            id={current.param}
            refreshKey={refreshKey}
            onEditDb={openEditDb}
            onToast={toast}
          />
        )}
        {current.page === "vercel" && (
          <VercelPage refreshKey={refreshKey} onRefresh={bumpRefresh} />
        )}
        {current.page === "vercel-project" && current.param && (
          <VercelProjectPage
            pid={current.param}
            refreshKey={refreshKey}
            onRefresh={bumpRefresh}
            onShowLogs={(title, text) => setLogsModal({ open: true, title, text })}
            onToast={toast}
          />
        )}
        {current.page === "storage" && (
          <StoragePage prefix={current.param ?? ""} refreshKey={refreshKey} onRefresh={bumpRefresh} onToast={toast} />
        )}
        {current.page === "render" && <RenderPage refreshKey={refreshKey} onRefresh={bumpRefresh} />}
        {current.page === "render-service" && current.param && (
          <RenderServicePage id={current.param} refreshKey={refreshKey} onRefresh={bumpRefresh} onToast={toast} />
        )}
        {current.page === "containers" && (
          <ContainersPage
            routeServerId={current.param}
            refreshKey={refreshKey}
            onShowLogs={(title, text) => setLogsModal({ open: true, title, text })}
            onConnectDbContainer={(target) => setConnectDbTarget(target)}
            onRefresh={bumpRefresh}
            onToast={toast}
          />
        )}
        {current.page === "servers" && (
          <ServersPage
            refreshKey={refreshKey}
            onAddServer={() => setAddServerOpen(true)}
            onRefresh={bumpRefresh}
            onToast={toast}
          />
        )}
        {current.page === "audit" && <AuditPage refreshKey={refreshKey} />}
        {current.page === "settings" && <SettingsPage me={me} onMeChanged={refreshMe} refreshKey={refreshKey} onToast={toast} />}
        {current.page === "team" && <TeamPage me={me} refreshKey={refreshKey} onToast={toast} />}
        </>)}
        </Suspense>
        </ErrorBoundary>
      </main>

      <PasswordCheck />

      <CommandPalette
        open={cmdOpen}
        onOpenChange={setCmdOpen}
        graph={graph}
        onNewProject={openNewProject}
        onNewDb={openNewDb}
        onAddServer={() => setAddServerOpen(true)}
        onShowShortcuts={() => setShortcutsOpen(true)}
        onToggleStreamer={toggleStreamer}
      />

      <ShortcutsModal open={shortcutsOpen} onOpenChange={setShortcutsOpen} />

      <ProjectFormModal
        open={projModal.open}
        onOpenChange={(open) => setProjModal((prev) => ({ ...prev, open }))}
        project={projModal.project}
        servers={graph.servers}
        onSaved={(p, isNew) => {
          bumpRefresh();
          syncGraph();
          if (isNew) location.hash = `#/projects/${p.id}`;
        }}
        onToast={toast}
      />

      <BuildModal
        open={!!buildProj}
        onOpenChange={(open) => !open && setBuildProj(null)}
        project={buildProj}
      />

      <WebhookModal
        open={webhookModal.open}
        onOpenChange={(open) => setWebhookModal((prev) => ({ ...prev, open }))}
        webhook={webhookModal.data}
        onCopied={() => toast("Copied to clipboard")}
      />

      <InstallServiceModal
        open={!!installTpl}
        onOpenChange={(open) => !open && setInstallTpl(null)}
        template={installTpl}
        servers={graph.servers}
        onInstalled={() => {
          bumpRefresh();
          syncGraph();
        }}
      />

      {isAdmin() && <DatabaseFormModal
        open={dbModal.open}
        onOpenChange={(open) => setDbModal((prev) => ({ ...prev, open }))}
        db={dbModal.db}
        servers={graph.servers}
        onSaved={(c, isNew) => {
          bumpRefresh();
          syncGraph();
          if (isNew) location.hash = `#/databases/${c.id}`;
        }}
        onToast={toast}
      />}

      <ConnectDbContainerModal
        open={!!connectDbTarget}
        onOpenChange={(open) => !open && setConnectDbTarget(null)}
        target={connectDbTarget}
        servers={graph.servers}
        onConnected={(c) => {
          syncGraph();
          location.hash = `#/databases/${c.id}`;
        }}
        onToast={toast}
      />

      <AddServerModal
        open={addServerOpen}
        onOpenChange={setAddServerOpen}
        onAdded={() => {
          bumpRefresh();
          syncGraph();
        }}
        onToast={toast}
      />

      <LogsModal
        open={logsModal.open}
        onOpenChange={(open) => setLogsModal((prev) => ({ ...prev, open }))}
        title={logsModal.title}
        text={logsModal.text}
        onCopied={() => toast("Logs copied")}
      />

      {chord && (
        <OgSurface
          variant="overlay"
          className="fixed left-5 bottom-5 z-50 flex items-center gap-2 !rounded-full px-4 py-2 text-xs"
        >
          <OgKbd>{chord}</OgKbd>
          <span className="text-muted-fg">
            {chord === "G"
              ? !isAdmin() ? "O Overview · P Projects · D DBs · , Settings" : "O Overview · P Projects · V Services · D DBs · C Containers · S Servers · A Audit"
              : "P New Project · D Add DB · S Add Server"}
          </span>
        </OgSurface>
      )}
    </div>
  );
}
