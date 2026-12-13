import { useCallback, useEffect, useRef, useState } from "react";
import { OgSkeleton, useOgToast } from "@og-ui/react";
import { CommandPalette } from "@/components/CommandPalette";
import { Topbar, type NavKey } from "@/components/Topbar";
import { AddServerModal } from "@/components/modals/AddServerModal";
import { BuildModal } from "@/components/modals/BuildModal";
import { ConnectDbContainerModal } from "@/components/modals/ConnectDbContainerModal";
import { DatabaseFormModal } from "@/components/modals/DatabaseFormModal";
import { InstallServiceModal } from "@/components/modals/InstallServiceModal";
import { LogsModal } from "@/components/modals/LogsModal";
import { ProjectFormModal } from "@/components/modals/ProjectFormModal";
import { ShortcutsModal } from "@/components/modals/ShortcutsModal";
import { WebhookModal } from "@/components/modals/WebhookModal";
import { Kbd } from "@/components/ui/kbd";
import { api, loadTopology, setUnauthorizedHandler } from "@/lib/api";
import { isEditableTarget } from "@/lib/shortcuts";
import { useRouteMotion } from "@/lib/motion";
import { useStreamer } from "@/lib/streamer";
import { AuditPage } from "@/pages/AuditPage";
import { ContainersPage } from "@/pages/ContainersPage";
import { DatabaseDetailPage } from "@/pages/DatabaseDetailPage";
import { DatabasesPage } from "@/pages/DatabasesPage";
import { DeploymentDetailPage } from "@/pages/DeploymentDetailPage";
import { HomePage } from "@/pages/HomePage";
import { LoginPage } from "@/pages/LoginPage";
import { OverviewPage } from "@/pages/OverviewPage";
import { ProjectDetailPage } from "@/pages/ProjectDetailPage";
import { ProjectsPage } from "@/pages/ProjectsPage";
import { RenderPage } from "@/pages/RenderPage";
import { RenderServicePage } from "@/pages/RenderServicePage";
import { StoragePage } from "@/pages/StoragePage";
import { ServersPage } from "@/pages/ServersPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { ServicesPage } from "@/pages/ServicesPage";
import { VercelPage } from "@/pages/VercelPage";
import { VercelProjectPage } from "@/pages/VercelProjectPage";
import type { DBConn, Deployment, MeInfo, Project, Template, TopologyGraph } from "@/types";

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
  return { nav: "overview", page: "overview" };
}

export function App() {
  const [me, setMe] = useState<MeInfo | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [hash, setHash] = useState(() => location.hash || "#/");
  const [refreshKey, setRefreshKey] = useState(0);
  const ogToast = useOgToast();
  const streamer = useStreamer();

  const [graph, setGraph] = useState<TopologyGraph>({ servers: [], projects: [], services: [], databases: [] });
  const [cmdOpen, setCmdOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [chord, setChord] = useState<"G" | "C" | null>(null);
  const chordTimerRef = useRef<number | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  useRouteMotion(mainRef, `${me ? "in" : "out"}:${hash}`);

  // Shared Modals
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

  const bumpRefresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  const syncGraph = useCallback(() => {
    loadTopology()
      .then((t) => setGraph(t.graph))
      .catch(() => {});
  }, []);

  const boot = useCallback(async () => {
    setCheckingAuth(true);
    try {
      const m = await api<MeInfo>("GET", "/api/me");
      setMe(m);
      syncGraph();
    } catch {
      setMe(null);
    } finally {
      setCheckingAuth(false);
    }
  }, [syncGraph]);

  useEffect(() => {
    setUnauthorizedHandler(() => setMe(null));
    boot();
  }, [boot]);

  useEffect(() => {
    const onHash = () => setHash(location.hash || "#/");
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const openNewProject = useCallback(async () => {
    await loadTopology().then((t) => setGraph(t.graph)).catch(() => {});
    setProjModal({ open: true, project: null });
  }, []);

  const openEditProject = useCallback(async (p: Project) => {
    await loadTopology().then((t) => setGraph(t.graph)).catch(() => {});
    setProjModal({ open: true, project: p });
  }, []);

  const openNewDb = useCallback(async () => {
    await loadTopology().then((t) => setGraph(t.graph)).catch(() => {});
    setDbModal({ open: true, db: null });
  }, []);

  const openEditDb = useCallback(async (db: DBConn) => {
    await loadTopology().then((t) => setGraph(t.graph)).catch(() => {});
    setDbModal({ open: true, db });
  }, []);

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
        if (goMap[k]) location.hash = goMap[k];
        return;
      }

      if (chord === "C") {
        e.preventDefault();
        clearChord();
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

      if (k === "c") {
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

      if (k === "n") {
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

  const logout = async () => {
    await api("POST", "/api/logout").catch(() => {});
    setMe(null);
  };

  if (checkingAuth) {
    return (
      <div className="min-h-screen grid place-items-center p-6">
        <div className="og-card w-full max-w-[360px] items-center text-center gap-3" aria-busy="true">
          <img src="/logo.svg" alt="" className="w-12 h-12 mx-auto" />
          <div className="text-xs font-mono uppercase tracking-[0.18em] text-muted">Initializing Veronica</div>
          <OgSkeleton shape="text" className="w-40 mx-auto" />
        </div>
      </div>
    );
  }

  if (!me) {
    const showPublicHome = current.page === "overview" || current.page === "home";
    if (showPublicHome) {
      return (
        <HomePage
          onSignIn={() => {
            location.hash = "#/login";
          }}
        />
      );
    }
    return (
      <LoginPage
        onBackHome={() => {
          location.hash = "#/home";
        }}
        onSuccess={() => {
          if (location.hash === "#/login") location.hash = "#/";
          void boot();
        }}
      />
    );
  }

  if (current.page === "home") {
    return (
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
    );
  }

  return (
    <div className="min-h-screen max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 pt-4 pb-20 flex flex-col gap-6">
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

      <main ref={mainRef} className="w-full min-w-0">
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
        {current.page === "settings" && <SettingsPage refreshKey={refreshKey} onToast={toast} />}
      </main>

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
          syncGraph();
          bumpRefresh();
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
          syncGraph();
          bumpRefresh();
        }}
      />

      <DatabaseFormModal
        open={dbModal.open}
        onOpenChange={(open) => setDbModal((prev) => ({ ...prev, open }))}
        db={dbModal.db}
        servers={graph.servers}
        onSaved={(c, isNew) => {
          syncGraph();
          bumpRefresh();
          if (isNew) location.hash = `#/databases/${c.id}`;
        }}
        onToast={toast}
      />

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
          syncGraph();
          bumpRefresh();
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
        <div className="og-surface og-surface--overlay fixed left-5 bottom-5 z-50 flex items-center gap-2 !rounded-full px-3.5 py-2 text-xs">
          <Kbd>{chord}</Kbd>
          <span className="text-muted-fg">
            {chord === "G"
              ? "O Overview · P Projects · V Services · D DBs · C Containers · S Servers · A Audit"
              : "P New Project · D Add DB · S Add Server"}
          </span>
        </div>
      )}
    </div>
  );
}
