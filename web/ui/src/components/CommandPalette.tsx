import { OgCommand, useOgTheme, type OgCommandItem } from "@og-ui/react";
import {
  Database,
  EyeOff,
  HardDrive,
  History,
  Home,
  Keyboard,
  Layers,
  Plus,
  Server,
  Settings,
  SunMoon,
} from "lucide-react";
import { isAdmin } from "@/lib/access";
import { serverNameOf } from "@/lib/api";
import { normServer } from "@/lib/graph";
import { useStreamer } from "@/lib/streamer";
import { storage } from "@/lib/utils";
import type { TopologyGraph } from "@/types";
import { BrandIcon } from "./TechIcon";

export function CommandPalette({
  open,
  onOpenChange,
  graph,
  onNewProject,
  onNewDb,
  onAddServer,
  onShowShortcuts,
  onToggleStreamer,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  graph: TopologyGraph;
  onNewProject: () => void;
  onNewDb: () => void;
  onAddServer: () => void;
  onShowShortcuts: () => void;
  onToggleStreamer: () => void;
}) {
  const st = useStreamer();
  const { mode, setMode } = useOgTheme();

  const toggleMode = () => {
    const isDark =
      mode === "dark" ||
      (mode === "auto" && typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const next = isDark ? "light" : "dark";
    setMode(next);
    storage.set("veronica.mode", next);
  };

  const items: OgCommandItem[] = [
    { id: "p-ov", group: "Pages", label: "Overview", meta: "Mission control", icon: <BrandIcon name="services" />, shortcut: ["G", "O"], href: "#/" },
    { id: "p-hm", group: "Pages", label: "Home", meta: "Public landing & architecture", icon: <Home className="w-4 h-4" />, shortcut: ["G", "H"], href: "#/home" },
    { id: "p-pr", group: "Pages", label: "Projects", meta: "Git builds & pipelines", icon: <Layers className="w-4 h-4" />, shortcut: ["G", "P"], href: "#/projects" },
    { id: "p-sv", group: "Pages", label: "Services", meta: "One-click stacks", icon: <BrandIcon name="services" />, shortcut: ["G", "V"], href: "#/services" },
    { id: "p-db", group: "Pages", label: "Databases", meta: "SQL workbench & backups", icon: <Database className="w-4 h-4" />, shortcut: ["G", "D"], href: "#/databases" },
    { id: "p-vc", group: "Pages", label: "Vercel", meta: "Cloud deployments", icon: <BrandIcon name="vercel" />, shortcut: ["G", "E"], href: "#/vercel" },
    { id: "p-rn", group: "Pages", label: "Render", meta: "Cloud services", icon: <BrandIcon name="s3" />, shortcut: ["G", "R"], href: "#/render" },
    { id: "p-sg", group: "Pages", label: "Storage", meta: "Bucket browser, share links", icon: <HardDrive className="w-4 h-4" />, shortcut: ["G", "T"], href: "#/storage" },
    { id: "p-ct", group: "Pages", label: "Containers", meta: "Docker fleet", icon: <BrandIcon name="containers" />, shortcut: ["G", "C"], href: "#/containers" },
    { id: "p-sr", group: "Pages", label: "Servers", meta: "SSH Docker nodes", icon: <Server className="w-4 h-4" />, shortcut: ["G", "S"], href: "#/servers" },
    { id: "p-au", group: "Pages", label: "Audit log", meta: "Security & activity trail", icon: <History className="w-4 h-4" />, shortcut: ["G", "A"], href: "#/audit" },
    { id: "p-st", group: "Pages", label: "Settings", meta: "Accounts, appearance & MCP", icon: <Settings className="w-4 h-4" />, shortcut: ["G", ","], href: "#/settings" },
    {
      id: "a-pr",
      group: "Actions",
      label: "New project",
      meta: "Create deployment pipeline",
      icon: <Plus className="w-4 h-4 text-primary" />,
      shortcut: ["C", "P"],
      onSelect: onNewProject,
    },
    {
      id: "a-db",
      group: "Actions",
      label: "Add database",
      meta: "Register Postgres or MySQL",
      icon: <Plus className="w-4 h-4 text-ok" />,
      shortcut: ["C", "D"],
      onSelect: onNewDb,
    },
    {
      id: "a-sr",
      group: "Actions",
      label: "Add server",
      meta: "Connect SSH Docker host",
      icon: <Plus className="w-4 h-4 text-arc" />,
      shortcut: ["C", "S"],
      onSelect: onAddServer,
    },
    {
      id: "a-sm",
      group: "Actions",
      label: st.enabled ? "Turn off streamer mode" : "Turn on streamer mode",
      meta: "Mask IPs, domains & secrets",
      keywords: "privacy redact mask screenshot portfolio",
      icon: <EyeOff className="w-4 h-4 text-gold" />,
      shortcut: ["Shift", "S"],
      onSelect: onToggleStreamer,
    },
    {
      id: "a-th",
      group: "Actions",
      label: "Switch between dark and light",
      meta: "Appearance",
      keywords: "theme dark light appearance",
      icon: <SunMoon className="w-4 h-4 text-arc" />,
      onSelect: toggleMode,
    },
    {
      id: "a-kb",
      group: "Actions",
      label: "Keyboard shortcuts",
      meta: "View all shortcuts",
      icon: <Keyboard className="w-4 h-4 text-gold" />,
      shortcut: ["?"],
      onSelect: onShowShortcuts,
    },
  ];

  const admin = isAdmin();
  const memberItems = ["p-ov", "p-hm", "p-pr", "p-db", "p-st", "a-sm", "a-th", "a-kb"];
  if (!admin) items.splice(0, items.length, ...items.filter((i) => memberItems.includes(i.id)));

  for (const p of graph.projects) {
    items.push({
      id: `pr-${p.id}`,
      group: "Projects",
      label: p.name,
      meta: admin ? `${serverNameOf(p.serverId, graph.servers)} · ${p.mode || "image"}` : p.branch,
      icon: <BrandIcon name={p.mode === "compose" ? "compose" : "projects"} className="text-arc" />,
      href: `#/projects/${p.id}`,
    });
  }
  for (const s of graph.services) {
    items.push({
      id: `sv-${s.id}`,
      group: "Services",
      label: s.name,
      meta: `${s.template} · ${serverNameOf(s.serverId, graph.servers)}`,
      icon: <BrandIcon name={s.template} className="text-gold" />,
      href: "#/services",
    });
  }
  for (const d of graph.databases) {
    items.push({
      id: `db-${d.id}`,
      group: "Databases",
      label: d.name,
      meta: `${d.kind} · ${st.host(d.host)}`,
      icon: <Database className="w-4 h-4 text-ok" />,
      href: `#/databases/${d.id}`,
    });
  }
  for (const sv of graph.servers) {
    items.push({
      id: `srv-${sv.id}`,
      group: "Servers",
      label: sv.local ? "local" : sv.name,
      meta: sv.local ? "this host" : st.host(sv.host),
      icon: <Server className="w-4 h-4" />,
      href: `#/containers/${normServer(sv.id)}`,
    });
  }

  return (
    <OgCommand
      open={open}
      onOpenChange={onOpenChange}
      items={items}
      placeholder={admin ? "Jump to projects, services, databases, servers, or actions…" : "Jump to projects, databases, or actions…"}
      emptyText="Nothing matches. Try a project, database or page name."
    />
  );
}
