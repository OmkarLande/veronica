import { useRef, useState } from "react";
import { OgButton, OgDialog, OgKbd, useOgTheme } from "@og-ui/react";
import {
  Box,
  Cloud,
  Database,
  Eye,
  EyeOff,
  FolderOpen,
  History,
  Home,
  Keyboard,
  Layers,
  LayoutGrid,
  LogOut,
  Menu,
  Moon,
  Plus,
  Search,
  Server,
  Settings,
  Sun,
} from "lucide-react";
import { isAdmin } from "@/lib/access";
import { pulseElement } from "@/lib/motion";
import { useStreamer } from "@/lib/streamer";
import { cn, storage } from "@/lib/utils";
import { BrandIcon } from "./TechIcon";

export type NavKey =
  | "home"
  | "overview"
  | "projects"
  | "services"
  | "databases"
  | "vercel"
  | "render"
  | "storage"
  | "containers"
  | "servers"
  | "audit"
  | "settings";

const PRIMARY_NAV: Array<{ key: NavKey; href: string; label: string; icon: React.ReactNode }> = [
  { key: "overview", href: "#/", label: "Overview", icon: <LayoutGrid className="w-3.5 h-3.5" /> },
  { key: "projects", href: "#/projects", label: "Projects", icon: <Layers className="w-3.5 h-3.5" /> },
  { key: "services", href: "#/services", label: "Services", icon: <BrandIcon name="services" className="w-3.5 h-3.5" /> },
  { key: "databases", href: "#/databases", label: "Databases", icon: <Database className="w-3.5 h-3.5" /> },
  { key: "vercel", href: "#/vercel", label: "Vercel", icon: <BrandIcon name="vercel" className="w-3.5 h-3.5" /> },
  { key: "render", href: "#/render", label: "Render", icon: <Cloud className="w-3.5 h-3.5" /> },
  { key: "storage", href: "#/storage", label: "Storage", icon: <FolderOpen className="w-3.5 h-3.5" /> },
  { key: "containers", href: "#/containers", label: "Containers", icon: <Box className="w-3.5 h-3.5" /> },
  { key: "servers", href: "#/servers", label: "Servers", icon: <Server className="w-3.5 h-3.5" /> },
];

const MEMBER_NAV: NavKey[] = ["overview", "projects", "databases"];

export function Topbar({
  activeNav,
  user,
  onNewProject,
  onOpenCmd,
  onOpenShortcuts,
  onLogout,
  onToggleStreamer,
}: {
  activeNav: NavKey;
  user: string;
  onNewProject: () => void;
  onOpenCmd: () => void;
  onOpenShortcuts: () => void;
  onLogout: () => void;
  onToggleStreamer: () => void;
}) {
  const admin = isAdmin();
  const nav = PRIMARY_NAV.filter((i) => admin || MEMBER_NAV.includes(i.key));
  const { mode, setMode } = useOgTheme();
  const st = useStreamer();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const streamerBtnRef = useRef<HTMLButtonElement | null>(null);

  const isDark =
    mode === "dark" ||
    (mode === "auto" && typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches);

  const toggleMode = () => {
    const next = isDark ? "light" : "dark";
    setMode(next);
    storage.set("veronica.mode", next);
  };

  return (
    <>
      <header className="og-navbar og-navbar--sticky og-surface--overlay !rounded-[var(--og-radius-lg)] !px-3 !py-2 !gap-3 z-30">
        <a href="#/" aria-label="Veronica, overview" className="og-navbar__brand shrink-0">
          <img src="/logo.svg" alt="" className="w-7 h-7" />
          <span className="hidden sm:inline text-xs font-extrabold tracking-[0.2em]">VERONICA</span>
        </a>

        <nav
          aria-label="Primary"
          className="hidden xl:flex items-center gap-1 mx-auto min-w-0 overflow-x-auto [scrollbar-width:none]"
        >
          {nav.map((item) => {
            const active = activeNav === item.key;
            return (
              <a
                key={item.key}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className="og-navbar__link inline-flex items-center !px-2 !text-[13px] whitespace-nowrap"
              >
                <span>{item.label}</span>
              </a>
            );
          })}
        </nav>

        <div className="og-navbar__actions shrink-0">
          {admin && <OgButton
            variant="primary"
            size="sm"
            icon
            shine
            onClick={onNewProject}
            title="New project (C then P)"
            aria-label="New project"
          >
            <Plus className="w-4 h-4" />
          </OgButton>}

          <OgButton
            size="sm"
            onClick={onOpenCmd}
            title="Quick search (Ctrl+K or /)"
            aria-label="Quick search"
            className="!gap-2 !px-3"
          >
            <Search className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline-flex xl:hidden 2xl:inline-flex items-center gap-1">
              <OgKbd className="!font-sans">⌘</OgKbd>
              <OgKbd>K</OgKbd>
            </span>
          </OgButton>

          <OgButton
            ref={streamerBtnRef}
            size="sm"
            variant={st.enabled ? undefined : "ghost"}
            onClick={() => {
              pulseElement(streamerBtnRef.current);
              onToggleStreamer();
            }}
            title={st.enabled ? "Streamer mode ON (Shift+S)" : "Streamer mode OFF (Shift+S)"}
            aria-label="Toggle streamer mode"
            aria-pressed={st.enabled}
            className={cn(
              "!gap-2",
              st.enabled &&
                "!border-[color-mix(in_oklab,var(--og-color-warning)_55%,transparent)] !bg-[color-mix(in_oklab,var(--og-color-warning)_16%,var(--og-surface-raised-fill))] !text-[color-mix(in_oklab,var(--og-color-warning)_55%,var(--og-color-text))]"
            )}
          >
            {st.enabled ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            <span className="hidden md:inline xl:hidden text-xs">{st.enabled ? "Streamer ON" : "Streamer"}</span>
          </OgButton>

          <OgButton
            variant="ghost"
            size="sm"
            icon
            onClick={toggleMode}
            title={isDark ? "Switch to light mode" : "Switch to dark mode"}
            aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
          >
            {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </OgButton>

          <OgButton
            variant="ghost"
            size="sm"
            icon
            onClick={onOpenShortcuts}
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
            className="hidden sm:inline-flex"
          >
            <Keyboard className="w-4 h-4" />
          </OgButton>

          <a
            href="#/home"
            title="Home / Product overview (G then H)"
            aria-label="Home page"
            aria-current={activeNav === "home" ? "page" : undefined}
            className={cn(
              "hidden sm:inline-flex og-button og-button--sm og-button--icon",
              activeNav === "home" ? "border-[var(--og-color-accent)]" : "og-button--ghost"
            )}
          >
            <Home className="w-4 h-4" />
          </a>

          {admin && <a
            href="#/audit"
            title="Audit log (G then A)"
            aria-label="Audit log"
            aria-current={activeNav === "audit" ? "page" : undefined}
            className={cn(
              "hidden sm:inline-flex og-button og-button--sm og-button--icon",
              activeNav === "audit" ? "border-[var(--og-color-accent)]" : "og-button--ghost"
            )}
          >
            <History className="w-4 h-4" />
          </a>}

          <a
            href="#/settings"
            title="Settings (G then ,)"
            aria-label="Settings"
            aria-current={activeNav === "settings" ? "page" : undefined}
            className={cn(
              "hidden sm:inline-flex og-button og-button--sm og-button--icon",
              activeNav === "settings" ? "border-[var(--og-color-accent)]" : "og-button--ghost"
            )}
          >
            <Settings className="w-4 h-4" />
          </a>

          <span className="hidden 2xl:inline-block px-2 text-xs font-semibold text-muted max-w-[92px] truncate">
            {st.user(user)}
          </span>

          <OgButton
            variant="ghost"
            size="sm"
            icon
            onClick={onLogout}
            title="Log out"
            aria-label="Log out"
            className="hidden sm:inline-flex hover:!text-[var(--og-color-danger)]"
          >
            <LogOut className="w-4 h-4" />
          </OgButton>

          <OgButton
            size="sm"
            icon
            onClick={() => setDrawerOpen(true)}
            aria-label="Open navigation menu"
            className="xl:hidden"
          >
            <Menu className="w-4 h-4" />
          </OgButton>
        </div>
      </header>

      <OgDialog open={drawerOpen} onOpenChange={setDrawerOpen} title="Navigation" drawer="left">
        <nav className="flex flex-col gap-1" aria-label="Mobile navigation">
          {nav.map((item) => (
            <a
              key={item.key}
              href={item.href}
              aria-current={activeNav === item.key ? "page" : undefined}
              onClick={() => setDrawerOpen(false)}
              className="og-navbar__link inline-flex items-center gap-3"
            >
              {item.icon}
              <span>{item.label}</span>
            </a>
          ))}
          <div className="py-2"><hr className="border-[var(--og-color-divider)]" /></div>
          <a
            href="#/home"
            aria-current={activeNav === "home" ? "page" : undefined}
            onClick={() => setDrawerOpen(false)}
            className="og-navbar__link inline-flex items-center gap-3"
          >
            <Home className="w-3.5 h-3.5" />
            <span>Home</span>
          </a>
          {admin && <a
            href="#/audit"
            aria-current={activeNav === "audit" ? "page" : undefined}
            onClick={() => setDrawerOpen(false)}
            className="og-navbar__link inline-flex items-center gap-3"
          >
            <History className="w-3.5 h-3.5" />
            <span>Audit log</span>
          </a>}
          <a
            href="#/settings"
            aria-current={activeNav === "settings" ? "page" : undefined}
            onClick={() => setDrawerOpen(false)}
            className="og-navbar__link inline-flex items-center gap-3"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>Settings</span>
          </a>
          <button
            type="button"
            onClick={() => {
              setDrawerOpen(false);
              onOpenShortcuts();
            }}
            className="og-navbar__link inline-flex items-center gap-3 text-left cursor-pointer"
          >
            <Keyboard className="w-3.5 h-3.5" />
            <span>Keyboard shortcuts</span>
          </button>
          <div className="pt-3 flex flex-col">
            <OgButton
              variant="danger"
              onClick={() => {
                setDrawerOpen(false);
                onLogout();
              }}
            >
              <LogOut className="w-3.5 h-3.5" />
              Log out ({st.user(user)})
            </OgButton>
          </div>
        </nav>
      </OgDialog>
    </>
  );
}
