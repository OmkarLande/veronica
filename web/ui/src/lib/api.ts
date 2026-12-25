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

// Longer than the server's own limits, so its specific error wins: 30s for most reads, about a minute for these.
const SLOW_READS = /^\/api\/(vercel|render|storage\/size|databases\/\w+\/schema)\b/;
const readTimeout = (path: string) => (SLOW_READS.test(path) ? 90_000 : 35_000);

/** Reads time out. Writes don't unless asked: some run for minutes, and giving up here wouldn't undo them. */
export async function api<T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  timeoutMs = method === "GET" ? readTimeout(path) : 0
): Promise<T> {
  const headers: Record<string, string> = { "X-Veronica": "1" };
  const limit = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
  // Safari before 17.4 has no AbortSignal.any: there the caller's cancel matters more than the limit.
  const stop = signal && limit ? AbortSignal.any?.([signal, limit]) ?? signal : signal ?? limit;
  const opts: RequestInit = { method, headers, credentials: "same-origin", signal: stop };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  let res: Response;
  let data: Record<string, unknown> | null;
  try {
    res = await fetch(withAccount(path), opts);
    data = await res.json().catch(() => {
      stop?.throwIfAborted();
      return null; // empty response
    });
  } catch (ex) {
    if (ex instanceof DOMException && ex.name === "TimeoutError") throw new Error("The server took too long to answer. Try again.");
    throw ex;
  } finally {
    if (method !== "GET") topology = null; // it may have been read before this change
  }
  if (res.status === 401 && path !== "/api/login") {
    if (onUnauthorized) onUnauthorized();
    throw new Error("Session expired");
  }
  if (!res.ok) {
    const msg = (data && typeof data.error === "string" && data.error) || `${res.status} ${res.statusText}`;
    const code = typeof data?.code === "string" ? data.code : "";
    if (code === "confirm" && askPassword && (await askPassword())) return api<T>(method, path, body, signal, timeoutMs);
    throw new ApiError(msg, code);
  }
  return data as T;
}

type Topology = { graph: TopologyGraph; serversMeta: ServersResp | null };
let topology: Promise<Topology> | null = null;

/** Callers that ask while a load is running share it, so a cancel only means that caller ignores the result. */
export function loadTopology(_signal?: AbortSignal): Promise<Topology> {
  if (topology) return topology;
  const load = fetchTopology().finally(() => {
    if (topology === load) topology = null;
  });
  return (topology = load);
}

async function fetchTopology(): Promise<Topology> {
  const admin = isAdmin(); // members would only get a 403
  const [sr, pr, sv, db] = await Promise.allSettled([
    admin ? api<ServersResp>("GET", "/api/servers") : null,
    api<Project[]>("GET", "/api/projects"),
    admin ? api<Service[]>("GET", "/api/services") : [],
    api<DBListResp>("GET", "/api/databases"),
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
      const list = api<Container[]>("GET", `/api/containers?server=${encodeURIComponent(sid)}`, undefined, signal, timeoutMs);
      map.set(sid, await list.then((cs) => cs || [], () => null));
    })
  );
  return map;
}

export function serverNameOf(id: string | undefined, servers: ServerItem[]): string {
  if (!id || id === "local") return "local";
  const found = servers.find((x) => x.id === id);
  return found ? (found.local ? "local" : found.name) : id;
}
