import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { buildSync } from "esbuild"; // comes with Vite

const { outputFiles } = buildSync({ entryPoints: ["src/lib/api.ts"], bundle: true, write: false, format: "esm", logLevel: "silent" });
globalThis.localStorage = { getItem: () => null, setItem() {} };
const { api, loadTopology } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

const realFetch = globalThis.fetch;
afterEach(() => void (globalThis.fetch = realFetch));
const never = (_, { signal } = {}) => new Promise((_, no) => signal?.addEventListener("abort", () => no(signal.reason)));

test("a slow read says it took too long; the caller's cancel stays a cancel", async () => {
  globalThis.fetch = never;
  await assert.rejects(api("GET", "/api/x", undefined, undefined, 10), /took too long/);
  const ctrl = new AbortController();
  const read = api("GET", "/api/x", undefined, ctrl.signal, 1000);
  ctrl.abort();
  await assert.rejects(read, { name: "AbortError" });
});

test("a limit that hits while the body arrives is not an empty answer", async () => {
  globalThis.fetch = async (_, { signal }) => ({ ok: true, status: 200, json: () => never(_, { signal }) });
  await assert.rejects(api("GET", "/api/x", undefined, undefined, 10), /took too long/);
});

test("writes have no limit unless asked", async () => {
  let signal = "unset";
  globalThis.fetch = async (_, opts) => ((signal = opts.signal), new Response("{}"));
  await api("POST", "/api/x", {});
  assert.equal(signal, undefined);
});

test("topology loads at once are shared, but never across a change", async () => {
  let reads = 0;
  globalThis.fetch = async (_, { method }) => (method === "GET" && reads++, new Response("[]"));
  await Promise.all([loadTopology(), loadTopology()]);
  const once = reads;
  assert.ok(once > 0);
  const before = loadTopology();
  await api("POST", "/api/x", {});
  await Promise.all([before, loadTopology()]);
  assert.equal(reads, once * 3);
});
