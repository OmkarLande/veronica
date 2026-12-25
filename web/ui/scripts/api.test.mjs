import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { buildSync } from "esbuild"; // comes with Vite

const { outputFiles } = buildSync({ entryPoints: ["src/lib/api.ts"], bundle: true, write: false, format: "esm", logLevel: "silent" });
globalThis.localStorage = { getItem: () => null, setItem() {} };
const { api, clearTopology, latestGate, loadTopology } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

const realFetch = globalThis.fetch;
const realAny = AbortSignal.any;
afterEach(() => {
  globalThis.fetch = realFetch;
  AbortSignal.any = realAny;
  clearTopology();
});
const never = (_, { signal } = {}) => new Promise((_, no) => signal?.addEventListener("abort", () => no(signal.reason)));

test("a slow read says it took too long; the caller's cancel stays a cancel", async () => {
  globalThis.fetch = never;
  await assert.rejects(api("GET", "/api/x", undefined, undefined, 10), /took too long/);
  const ctrl = new AbortController();
  const read = api("GET", "/api/x", undefined, ctrl.signal, 1000);
  ctrl.abort();
  await assert.rejects(read, { name: "AbortError" });
});

test("timeout fallback works without AbortSignal.any", async () => {
  AbortSignal.any = undefined;
  globalThis.fetch = never;

  const ctrl1 = new AbortController();
  await assert.rejects(api("GET", "/api/x", undefined, ctrl1.signal, 15), /took too long/);

  const ctrl2 = new AbortController();
  const read = api("GET", "/api/x", undefined, ctrl2.signal, 1000);
  ctrl2.abort();
  await assert.rejects(read, { name: "AbortError" });

  // Already-aborted caller signal fails immediately as a cancel, not a timeout.
  const ctrl3 = new AbortController();
  ctrl3.abort();
  globalThis.fetch = async (_, { signal }) => {
    signal.throwIfAborted();
    return new Response("{}");
  };
  await assert.rejects(api("GET", "/api/x", undefined, ctrl3.signal, 15), { name: "AbortError" });
});

test("a limit that hits while the body arrives is not an empty answer", async () => {
  globalThis.fetch = async (_, { signal }) => ({ ok: true, status: 200, json: () => never(_, { signal }) });
  await assert.rejects(api("GET", "/api/x", undefined, undefined, 10), /took too long/);
});

test("writes and DB schema reads have no default limit", async () => {
  let signal = "unset";
  globalThis.fetch = async (_, opts) => ((signal = opts.signal), new Response("{}"));
  await api("POST", "/api/x", {});
  assert.equal(signal, undefined);
  signal = "unset";
  await api("GET", "/api/databases/db1/schema");
  assert.equal(signal, undefined);
});

test("topology loads at once are shared, but never across a change or sign-out", async () => {
  let reads = 0;
  globalThis.fetch = async (_, { method }) => (method === "GET" && reads++, new Response("[]"));
  await Promise.all([loadTopology(), loadTopology()]);
  const once = reads;
  assert.ok(once > 0);
  const before = loadTopology();
  await api("POST", "/api/x", {});
  await Promise.all([before, loadTopology()]);
  assert.equal(reads, once * 3);

  // 401 also drops an in-flight shared topology promise.
  const resolvers = [];
  globalThis.fetch = async (url) => {
    reads++;
    if (url === "/api/me") return new Response("{}", { status: 401 });
    return new Promise((r) => resolvers.push(() => r(new Response("[]"))));
  };
  const first = loadTopology();
  await assert.rejects(api("GET", "/api/me"), /Session expired/);
  globalThis.fetch = async () => (reads++, new Response("[]"));
  const second = loadTopology();
  assert.notEqual(first, second);
  resolvers.forEach((fn) => fn());
  await Promise.all([first, second]);
});

test("latestGate keeps only the newest request and drops in-flight ones on cancel", () => {
  const gate = latestGate();
  const r1 = gate.next();
  assert.equal(r1(), true);
  const r2 = gate.next();
  assert.equal(r1(), false);
  assert.equal(r2(), true);
  gate.cancel();
  assert.equal(r2(), false);
});
