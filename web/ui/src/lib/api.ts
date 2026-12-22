import type {
  Container,
  DBListResp,
  Project,
  ServerItem,
  ServersResp,
  Service,
  TopologyGraph,
} from "@/types";
import { isAdmin } from "./access";
import { normServer } from "./graph";
import { storage } from "./utils";

/** An API refusal. code is set when the dashboard should react to it, not only show the message. */
export class ApiError extends Error {
  constructor(message: string, readonly code = "") {
    super(message);
  }
}

// Sensitive changes need a recent password: ask for it, then repeat the call. Set by PasswordCheck.
let askPassword: (() => Promise<boolean>) | null = null;
export function setPasswordPrompt(fn: (() => Promise<boolean>) | null) {
  askPassword = fn;
}

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

// Which account (Vercel / Render / storage bucket) each page is looking at, remembered per browser.
export const getAccount = (kind: string): string => storage.get<string>(`veronica.account.${kind}`, "");
export const setAccount = (kind: string, id: string) => storage.set(`veronica.account.${kind}`, id);

// Adds ?account= to the calls that belong to one account. No choice made = the server's default (the first).
export function withAccount(path: string): string {
  const m = path.match(/^\/api\/(vercel|render|storage)\b/);
  const id = m ? getAccount(m[1]) : "";
  if (!id || path.includes("account=")) return path;
  return path + (path.includes("?") ? "&" : "?") + "account=" + encodeURIComponent(id);
}

export async function api<T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  signal?: AbortSignal
): Promise<T> {
  const headers: Record<string, string> = { "X-Veronica": "1" };
  const opts: RequestInit = { method, headers, credentials: "same-origin", signal };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(withAccount(path), opts);
  let data: Record<string, unknown> | null = null;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    /* empty response */
  }
  if (res.status === 401 && path !== "/api/login") {
    if (onUnauthorized) onUnauthorized();
    throw new Error("Session expired");
  }
  if (!res.ok) {
    const msg = (data && typeof data.error === "string" && data.error) || `${res.status} ${res.statusText}`;
    const code = typeof data?.code === "string" ? data.code : "";
    if (code === "confirm" && askPassword && (await askPassword())) return api<T>(method, path, body, signal);
    throw new ApiError(msg, code);
  }
  return data as T;
}

export async function loadTopology(signal?: AbortSignal): Promise<{
  graph: TopologyGraph;
  serversMeta: ServersResp | null;
}> {
  const admin = isAdmin(); // members would only get a 403
  const [sr, pr, sv, db] = await Promise.allSettled([
    admin ? api<ServersResp>("GET", "/api/servers", undefined, signal) : null,
    api<Project[]>("GET", "/api/projects", undefined, signal),
    admin ? api<Service[]>("GET", "/api/services", undefined, signal) : [],
    api<DBListResp>("GET", "/api/databases", undefined, signal),
  ]);
  const serversMeta = sr.status === "fulfilled" ? sr.value : null;
  return {
    serversMeta,
    graph: {
      servers: serversMeta ? serversMeta.servers : [],
      projects: pr.status === "fulfilled" ? pr.value : [],
      services: sv.status === "fulfilled" ? sv.value : [],
      databases: db.status === "fulfilled" && db.value ? db.value.databases || [] : [],
    },
  };
}

export async function fetchServerContainers(
  servers: ServerItem[],
  signal?: AbortSignal,
  timeoutMs = 12000
): Promise<Map<string, Container[] | null>> {
  const map = new Map<string, Container[] | null>();
  await Promise.allSettled(
    servers.map(async (sv) => {
      const sid = normServer(sv.id);
      const localCtrl = new AbortController();
      const onParentAbort = () => localCtrl.abort();
      if (signal) {
        if (signal.aborted) {
          localCtrl.abort();
          map.set(sid, null);
          return;
        }
        signal.addEventListener("abort", onParentAbort, { once: true });
      }
      const timer = window.setTimeout(() => localCtrl.abort(), timeoutMs);
      try {
        const cs = await api<Container[]>("GET", `/api/containers?server=${encodeURIComponent(sid)}`, undefined, localCtrl.signal);
        map.set(sid, cs || []);
      } catch {
        map.set(sid, null);
      } finally {
        window.clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onParentAbort);
      }
    })
  );
  return map;
}

export function serverNameOf(id: string | undefined, servers: ServerItem[]): string {
  if (!id || id === "local") return "local";
  const found = servers.find((x) => x.id === id);
  return found ? (found.local ? "local" : found.name) : id;
}
