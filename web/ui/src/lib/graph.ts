import type { Container, ContainerLink, DBConn, Project, Service, TopologyGraph, VercelProject } from "@/types";

export function normServer(id?: string | null): string {
  return !id || id === "local" ? "local" : id;
}

function normPath(p?: string | null): string {
  return String(p || "").trim().replace(/\/+$/, "");
}

function pathBase(p?: string | null): string {
  const n = normPath(p);
  if (!n) return "";
  const parts = n.split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

export function parseLabels(str?: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!str) return out;
  for (const part of String(str).split(",")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
    }
  }
  return out;
}

function normRepoSlug(url?: string | null): string {
  return String(url || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?github\.com\//, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
}

export function matchContainer(container: Container, serverId: string | undefined, graph: TopologyGraph): ContainerLink {
  const sid = normServer(serverId);
  const labels = parseLabels(container.labels);
  const cname = container.name || "";
  const cnameLow = cname.toLowerCase();
  const composeDir = normPath(labels["com.docker.compose.project.working_dir"]);
  const composeProject = labels["com.docker.compose.project"] || "";
  const composeService = labels["com.docker.compose.service"] || "";

  // The running container, a vero-<name>- prefix, or for compose the working dir, the compose project, then the stack's name prefix.
  const project =
    graph.projects.find((p) => {
      if (normServer(p.serverId) !== sid) return false;
      if (p.current && p.current === cname) return true;
      if (p.mode !== "compose") return cname.startsWith("vero-" + p.name + "-");
      const dir = normPath(p.remoteDir);
      if (composeDir && composeDir === dir) return true;
      const names = [(p.name || "").toLowerCase(), pathBase(dir).toLowerCase()].filter(Boolean);
      return (
        names.includes(composeProject.toLowerCase()) ||
        (p.name || "").toLowerCase() === cnameLow ||
        names.some((n) => cnameLow.startsWith(n + "-") || cnameLow.startsWith(n + "_"))
      );
    }) ?? null;

  const service =
    graph.services.find(
      (sv) =>
        normServer(sv.serverId) === sid &&
        (sv.container === cname || (composeProject && composeProject === sv.container))
    ) ?? null;

  // One container, like stack-postgres-1, can serve several databases.
  const databases: DBConn[] = [];
  for (const db of graph.databases) {
    if (normServer(db.serverId) !== sid) continue;
    if (
      db.host === cname ||
      (composeService && db.host === composeService) ||
      (service && db.host === service.container)
    ) {
      databases.push(db);
    }
  }

  const isControlPlane = sid === "local" && /^(veronica|caddy|.*socket-proxy)/i.test(cname);

  // A database image nobody has linked yet.
  let dbCandidate: "postgres" | "mysql" | null = null;
  if (databases.length === 0) {
    const img = (container.image || "").toLowerCase();
    if (/postgres|postgis|timescale|pgvector/.test(img)) dbCandidate = "postgres";
    else if (/mysql|mariadb/.test(img)) dbCandidate = "mysql";
  }

  return { project, service, databases, composeService, composeProject, isControlPlane, dbCandidate };
}

export function projectContainers(
  project: Project,
  containers: Container[] | null | undefined
): Array<{ container: Container; link: ContainerLink }> {
  if (!project || !Array.isArray(containers)) return [];
  const miniGraph: TopologyGraph = { servers: [], projects: [project], services: [], databases: [] };
  return containers
    .map((c) => ({ container: c, link: matchContainer(c, project.serverId, miniGraph) }))
    .filter((item) => item.link.project?.id === project.id);
}

export function projectDatabases(
  project: Project,
  databases: DBConn[],
  matchedContainers: Array<{ container: Container; link: ContainerLink }> = []
): DBConn[] {
  if (!project || !Array.isArray(databases)) return [];
  const sid = normServer(project.serverId);
  const pName = (project.name || "").toLowerCase();
  const pStem = pName.split("-")[0]; // e.g. "shop" from "shop-api"
  const pBase = pathBase(project.remoteDir).toLowerCase();
  const hostHints = new Set<string>();

  for (const item of matchedContainers) {
    if (item.container.name) hostHints.add(item.container.name.toLowerCase());
    if (item.link.composeService) hostHints.add(item.link.composeService.toLowerCase());
  }

  return databases.filter((db) => {
    if (normServer(db.serverId) !== sid) return false;
    const hostLow = (db.host || "").toLowerCase();
    const netLow = (db.network || "").toLowerCase();
    const dbNameLow = (db.name || "").toLowerCase();
    const dbDbLow = (db.database || "").toLowerCase();
    if (hostHints.has(hostLow)) return true;
    if (pName && (netLow.includes(pName) || dbNameLow.includes(pName) || dbDbLow.includes(pName))) return true;
    if (pStem && pStem.length >= 4 && (dbNameLow.startsWith(pStem + "-") || dbDbLow.startsWith(pStem))) return true;
    if (pBase && (netLow.includes(pBase) || dbNameLow.includes(pBase))) return true;
    return false;
  });
}

export function serviceDatabase(service: Service, databases: DBConn[]): DBConn | null {
  if (!service || !Array.isArray(databases)) return null;
  const sid = normServer(service.serverId);
  return (
    databases.find(
      (db) => normServer(db.serverId) === sid && (db.host === service.container || db.name === service.name)
    ) || null
  );
}

export function vercelProjectMatch(vProj: VercelProject, projects: Project[]): Project | null {
  if (!vProj || !vProj.repo || !Array.isArray(projects)) return null;
  const slug = normRepoSlug(vProj.repo);
  if (!slug) return null;
  return projects.find((p) => normRepoSlug(p.repoUrl) === slug) || null;
}
