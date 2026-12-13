import type { Container, ContainerLink, DBConn, Project, Service, TopologyGraph, VercelProject } from "@/types";

export function normServer(id?: string | null): string {
  return !id || id === "local" ? "local" : id;
}

export function normPath(p?: string | null): string {
  return String(p || "").trim().replace(/\/+$/, "");
}

export function pathBase(p?: string | null): string {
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

export function normRepoSlug(url?: string | null): string {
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

  // 1. Match Project on same server (explicit current, vero-<name>-, compose working_dir, compose project, or <name>- prefix)
  let project: Project | null = null;
  for (const p of graph.projects) {
    if (normServer(p.serverId) !== sid) continue;
    const pLow = (p.name || "").toLowerCase();
    if (p.current && p.current === cname) {
      project = p;
      break;
    }
    if (p.mode !== "compose" && cname.startsWith("vero-" + p.name + "-")) {
      project = p;
      break;
    }
    if (p.mode === "compose") {
      const pDir = normPath(p.remoteDir);
      const pBase = pathBase(pDir).toLowerCase();
      if (composeDir && pDir && composeDir === pDir) {
        project = p;
        break;
      }
      if (composeProject) {
        const cpLow = composeProject.toLowerCase();
        if (cpLow === pLow || (pBase && cpLow === pBase)) {
          project = p;
          break;
        }
      }
      // Fallback: compose stack container naming convention (<project>-<service>-<n> or <project>-<service>)
      if (pLow && (cnameLow === pLow || cnameLow.startsWith(pLow + "-") || cnameLow.startsWith(pLow + "_"))) {
        project = p;
        break;
      }
      if (pBase && (cnameLow.startsWith(pBase + "-") || cnameLow.startsWith(pBase + "_"))) {
        project = p;
        break;
      }
    }
  }

  // 2. Match Service on same server
  let service: Service | null = null;
  for (const sv of graph.services) {
    if (normServer(sv.serverId) !== sid) continue;
    if (sv.container === cname || (composeProject && composeProject === sv.container)) {
      service = sv;
      break;
    }
  }

  // 3. Match ALL Databases hosted by this container (1 container like stack-postgres-1 can serve multiple DBs!)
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

  // 4. Control plane detection
  const isControlPlane = sid === "local" && /^(veronica|caddy|.*socket-proxy)/i.test(cname);

  // 5. DB candidate detection when not linked yet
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
