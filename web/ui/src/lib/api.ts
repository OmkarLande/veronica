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
// Schema reads can build the DB agent image on first use (up to 10 minutes), so let the server's own timeout govern them.
const SLOW_READS = /^\/api\/(vercel|render|storage\/size)\b/;
const UNBOUNDED_READS = /^\/api\/databases\/[^/]+\/schema\b/;
const readTimeout = (path: string) => (UNBOUNDED_READS.test(path) ? 0 : SLOW_READS.test(path) ? 90_000 : 35_000);

function makeTimeoutError(): Error {
  return typeof DOMException !== "undefined"
    ? new DOMException("The operation timed out.", "TimeoutError")
    : Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
}

function combineSignal(signal: AbortSignal | undefined, timeoutMs: number): { stop?: AbortSignal; cleanup: () => void } {
  if (!timeoutMs) return { stop: signal, cleanup: () => {} };
  if (!signal && typeof AbortSignal.timeout === "function") {
    return { stop: AbortSignal.timeout(timeoutMs), cleanup: () => {} };
  }
  if (signal && typeof AbortSignal.any === "function" && typeof AbortSignal.timeout === "function") {
    return { stop: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]), cleanup: () => {} };
  }
  // Fallback for browsers without AbortSignal.any (Safari <17.4, Firefox <124) or AbortSignal.timeout.
  const ctrl = new AbortController();
  if (signal?.aborted) {
    ctrl.abort(signal.reason);
    return { stop: ctrl.signal, cleanup: () => {} };
  }
  const onAbort = () => ctrl.abort(signal?.reason);
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(makeTimeoutError()), timeoutMs);
  return {
    stop: ctrl.signal,
    cleanup: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

/** Reads time out. Writes don't unless asked: some run for minutes, and giving up here wouldn't undo them. */
export async function api<T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  timeoutMs = method === "GET" ? readTimeout(path) : 0
): Promise<T> {
  const headers: Record<string, string> = { "X-Veronica": "1" };
  const { stop, cleanup } = combineSignal(signal, timeoutMs);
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
    const timedOut =
      ((ex instanceof DOMException || ex instanceof Error) && ex.name === "TimeoutError") ||
      (stop?.aborted && (stop.reason as { name?: string } | undefined)?.name === "TimeoutError");
    if (timedOut) throw new Error("The server took too long to answer. Try again.");
    throw ex;
  } finally {
    cleanup();
    if (method !== "GET") topology = null; // it may have been read before this change
  }
  if (res.status === 401 && path !== "/api/login") {
    topology = null;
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

type Part = keyof TopologyGraph;
type Topology = {
  graph: TopologyGraph;
  serversMeta: ServersResp | null;
  s3: boolean;
  /** Why a list is missing; it's empty in graph. */
  errors: Partial<Record<Part, unknown>>;
};
let topology: Promise<Topology> | null = null;

/** Drops any in-flight shared topology request (e.g. on sign-out). */
export function clearTopology() {
  topology = null;
}

/** Tracks request generations so stale responses are ignored and cancel() drops in-flight ones. */
export function latestGate() {
  let seq = 0;
  return {
    next: () => {
      const id = ++seq;
      return () => id === seq;
    },
    cancel: () => {
      seq++;
    },
  };
}

/** Callers that ask while a load is running share it. Throws when a list in `need` could not be loaded. */
export async function loadTopology(need: Part[] = []): Promise<Topology> {
  if (!topology) {
    const load = fetchTopology().finally(() => {
      if (topology === load) topology = null;
    });
    topology = load;
  }
  const t = await topology;
  for (const part of need) if (part in t.errors) throw t.errors[part];
  return t;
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
  const errors: Topology["errors"] = {};
  if (sr.status === "rejected") errors.servers = sr.reason;
  if (pr.status === "rejected") errors.projects = pr.reason;
  if (sv.status === "rejected") errors.services = sv.reason;
  if (db.status === "rejected") errors.databases = db.reason;
  return {
    errors,
    serversMeta,
    s3: db.status === "fulfilled" && !!db.value?.s3,
    graph: {
      servers: serversMeta ? serversMeta.servers : [],
      projects: (pr.status === "fulfilled" && pr.value) || [],
      services: (sv.status === "fulfilled" && sv.value) || [],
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
