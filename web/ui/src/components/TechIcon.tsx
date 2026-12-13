import * as React from "react";
import {
  Activity,
  Box,
  Boxes,
  Cloud,
  Cpu,
  Database,
  FileCode2,
  GitBranch,
  Globe,
  HardDrive,
  Layers,
  LayoutGrid,
  Pencil,
  Server,
  Settings,
  Shield,
  Terminal,
  Workflow,
  Zap,
} from "lucide-react";
import { cn } from "@/lib/utils";

export function BrandIcon({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  const k = (name || "").toLowerCase();
  const cls = cn("w-4 h-4 shrink-0", className);

  // Crisp brand/tech marks
  if (k === "vercel" || k === "nextjs" || k === "next") {
    return (
      <svg viewBox="0 0 24 24" className={cls} fill="currentColor" aria-hidden="true">
        <path d="M12 3.5L21.5 20H2.5L12 3.5Z" />
      </svg>
    );
  }
  if (k === "vite") {
    return (
      <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
        <path d="M20 4L12 20 4 4l8 3 8-3z" />
      </svg>
    );
  }
  if (k === "react" || k === "create-react-app") {
    return (
      <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
        <ellipse cx="12" cy="12" rx="9" ry="3.7" />
        <ellipse cx="12" cy="12" rx="9" ry="3.7" transform="rotate(60 12 12)" />
        <ellipse cx="12" cy="12" rx="9" ry="3.7" transform="rotate(120 12 12)" />
      </svg>
    );
  }
  if (k === "github") {
    return (
      <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M9 19c-4.5 1.4-4.5-2.3-6-2.8m12 5.6v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21" />
      </svg>
    );
  }
  if (k === "docker") {
    return (
      <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="10" width="3.5" height="3" />
        <rect x="7.5" y="10" width="3.5" height="3" />
        <rect x="12" y="10" width="3.5" height="3" />
        <rect x="7.5" y="6" width="3.5" height="3" />
        <rect x="12" y="6" width="3.5" height="3" />
        <path d="M2 14h18.5c-.5 3.8-3.6 6-8.5 6-5.5 0-9.5-2.5-10-6z" />
      </svg>
    );
  }
  if (k === "go" || k === "golang") {
    return <Terminal className={cls} />;
  }
  if (k === "express" || k === "node") {
    return <Zap className={cls} />;
  }
  if (k.includes("postgres") || k.includes("mysql") || k.includes("mongo")) {
    return <Database className={cls} />;
  }
  if (k.includes("redis")) return <Layers className={cls} />;
  if (k.includes("minio") || k === "s3") return <Cloud className={cls} />;
  if (k.includes("n8n")) return <Workflow className={cls} />;
  if (k.includes("kuma") || k.includes("uptime")) return <Activity className={cls} />;
  if (k.includes("adminer") || k.includes("beaver")) return <FileCode2 className={cls} />;
  if (k.includes("excali")) return <Pencil className={cls} />;
  if (k === "compose") return <Boxes className={cls} />;
  if (k === "image") return <Box className={cls} />;
  if (k === "projects") return <Layers className={cls} />;
  if (k === "services") return <LayoutGrid className={cls} />;
  if (k === "servers") return <Server className={cls} />;
  if (k === "containers") return <Box className={cls} />;
  if (k === "caddy" || k === "shield") return <Shield className={cls} />;
  if (k === "mcp") return <Cpu className={cls} />;
  if (k === "globe") return <Globe className={cls} />;
  if (k === "branch") return <GitBranch className={cls} />;
  if (k === "backup") return <HardDrive className={cls} />;
  if (k === "settings") return <Settings className={cls} />;

  return <Box className={cls} />;
}

import { OgSegmented } from "@og-ui/react";

export function SegmentedPills<T extends string>({
  options,
  value,
  onChange,
  label = "Filter",
}: {
  options: Array<{ value: T; label: string; count?: number; icon?: React.ReactNode }>;
  value: T;
  onChange: (v: T) => void;
  label?: string;
}) {
  return (
    <OgSegmented
      label={label}
      size="sm"
      value={value}
      onValueChange={onChange}
      options={options.map((o) => ({
        value: o.value,
        label: o.label,
        count: o.count,
        icon: o.icon,
      }))}
    />
  );
}
