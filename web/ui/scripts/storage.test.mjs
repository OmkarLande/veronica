import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSync } from "esbuild"; // comes with Vite
import { previewKind, readText } from "../src/lib/filePreview.ts";
import { pinAccount, visiblePicked } from "../src/lib/storageBatch.ts";

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
};
const { outputFiles } = buildSync({ entryPoints: ["src/lib/api.ts"], bundle: true, write: false, format: "esm", logLevel: "silent" });
const { setAccount, withAccount } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

test("bulk actions leave out selected items that a filter hides", () => {
  const selected = new Set(["a.txt", "hidden.txt", "docs/"]);
  assert.deepEqual(visiblePicked(["docs/", "a.txt", "b.txt"], selected), ["docs/", "a.txt"]);
  assert.deepEqual(visiblePicked([], selected), []);
});

const stream = (...chunks) => new Blob(chunks).stream();

test("the viewer picks a preview from the file name", () => {
  assert.equal(previewKind("a/Report.PDF"), "pdf");
  assert.equal(previewKind("deck.pptx"), "pptx");
  assert.equal(previewKind("old.doc"), "text"); // binary, so it ends up as "no preview"
  assert.equal(previewKind("Dockerfile"), "text");
});

test("text is read at any size, and binary files are refused", async () => {
  const big = "aé".repeat(1 << 20); // 3 MB, with characters split across chunks
  assert.deepEqual(await readText(stream(big), 64 << 20), { text: big, cut: false });
  assert.deepEqual(await readText(stream("\uFEFFhi"), 5), { text: "\uFEFFhi", cut: false });
  assert.deepEqual(await readText(stream("aé"), 2), { text: "a", cut: true });
  assert.equal(await readText(stream("ab\0c"), 100), null);
  assert.equal(await readText(stream(new Uint8Array([0x89, 0x50])), 100), null);
  assert.equal(await readText(stream(new Uint8Array([0x61, 0xc3])), 100), null); // ends mid-character
});

test("a pinned request keeps its account after switching buckets", () => {
  setAccount("storage", "bucket-a");
  const pinnedA = pinAccount("/api/storage/object?key=a", "bucket-a");
  const pinnedDefault = pinAccount("/api/storage/shares", "");
  assert.equal(pinnedA, "/api/storage/object?key=a&account=bucket-a");
  assert.equal(pinnedDefault, "/api/storage/shares?account=");
  assert.equal(pinAccount("/api/storage/object?key=a", "b 2"), "/api/storage/object?key=a&account=b%202");

  // Switching to bucket-b affects unpinned requests, while pinned requests keep their original bucket (including default "").
  setAccount("storage", "bucket-b");
  assert.equal(withAccount("/api/storage/shares"), "/api/storage/shares?account=bucket-b");
  assert.equal(withAccount(pinnedA), "/api/storage/object?key=a&account=bucket-a");
  assert.equal(withAccount(pinnedDefault), "/api/storage/shares?account=");
  // A filename containing "account=" is encoded, so withAccount() still adds the selected bucket.
  const tricky = `/api/storage/object?key=${encodeURIComponent("account=x")}`;
  assert.equal(withAccount(tricky), `${tricky}&account=bucket-b`);
});
