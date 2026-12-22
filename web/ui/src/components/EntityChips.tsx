import { OgChip, OgCopyField, OgStatus } from "@og-ui/react";
import { Database, Server, Shield } from "lucide-react";
import { isAdmin } from "@/lib/access";
import { serverNameOf } from "@/lib/api";
import { normServer } from "@/lib/graph";
import { useStreamer } from "@/lib/streamer";
import { BrandIcon } from "./TechIcon";
import type { DBConn, Project, ServerItem, Service } from "@/types";

export function StatusDot({ state, pulse = false }: { state: string; pulse?: boolean }) {
  const s = (state || "").toLowerCase();
  const variant =
    s === "running" || s === "success" || s === "ready"
      ? "success"
      : s === "failed" || s === "exited" || s === "dead" || s === "error" || s === "canceled"
      ? "danger"
      : s === "queued" || s === "restarting" || s === "created" || s === "paused" || s === "building" || s === "initializing"
      ? "warning"
      : undefined;

  const isLive = pulse && (s === "running" || s === "building" || s === "initializing");

  return (
    <OgStatus variant={isLive ? "accent" : variant} pulse={isLive}>
      {state}
    </OgStatus>
  );
}

export function ServerChip({ serverId, servers }: { serverId?: string; servers: ServerItem[] }) {
  if (!isAdmin()) return null; // members don't get to know the servers
  const sid = normServer(serverId);
  const label = serverNameOf(serverId, servers);
  return (
    <OgChip
      href={`#/containers/${sid}`}
      title={`View containers on ${label}`}
      icon={<Server className="w-3 h-3" />}
    >
      {label}
    </OgChip>
  );
}

export function ProjectChip({ project, extra }: { project: Project; extra?: string }) {
  return (
    <OgChip
      variant={6}
      href={`#/projects/${project.id}`}
      icon={<BrandIcon name={project.mode === "compose" ? "compose" : "projects"} className="w-3 h-3" />}
      count={extra}
    >
      {project.name}
    </OgChip>
  );
}

export function ServiceChip({ service }: { service: Service }) {
  return (
    <OgChip
      variant="warning"
      href="#/services"
      icon={<BrandIcon name={service.template} className="w-3 h-3" />}
    >
      {service.name}
    </OgChip>
  );
}

export function DatabaseChip({ db }: { db: DBConn }) {
  return (
    <OgChip
      variant="success"
      href={`#/databases/${db.id}`}
      icon={<Database className="w-3 h-3" />}
    >
      {db.name}
    </OgChip>
  );
}

export function ContainerChip({
  name,
  serverId,
  state,
  label,
}: {
  name: string;
  serverId?: string;
  state?: string;
  label?: string;
}) {
  const sid = normServer(serverId);
  const variant = state ? (state === "running" ? "success" : "danger") : undefined;
  return (
    <OgChip
      variant={variant}
      dot={!!state}
      icon={!state ? <BrandIcon name="containers" className="w-3 h-3" /> : undefined}
      href={isAdmin() ? `#/containers/${sid}` : undefined}
      className="font-mono"
    >
      {label || name}
    </OgChip>
  );
}

export function ControlPlaneChip() {
  return (
    <OgChip variant="accent" icon={<Shield className="w-3 h-3" />}>
      Control Plane
    </OgChip>
  );
}

export function SecretCopyBox({
  value,
  onCopied,
  secret = false,
}: {
  value: string;
  onCopied?: () => void;
  secret?: boolean;
}) {
  const st = useStreamer();
  return (
    <OgCopyField
      value={value}
      secret={secret || st.enabled}
      onCopy={() => onCopied?.()}
      className="mb-3"
    />
  );
}
