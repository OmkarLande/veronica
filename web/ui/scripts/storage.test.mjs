import assert from "node:assert/strict";
import { test } from "node:test";
import { pinAccount, visiblePicked } from "../src/lib/storageBatch.ts";

test("bulk actions leave out selected items that a filter hides", () => {
  const selected = new Set(["a.txt", "hidden.txt", "docs/"]);
  assert.deepEqual(visiblePicked(["docs/", "a.txt", "b.txt"], selected), ["docs/", "a.txt"]);
  assert.deepEqual(visiblePicked([], selected), []);
});

test("a pinned request names its account, also when that is the default", () => {
  assert.equal(pinAccount("/api/storage/object?key=a", "b 2"), "/api/storage/object?key=a&account=b%202");
  assert.equal(pinAccount("/api/storage/shares", ""), "/api/storage/shares?account=");
  // withAccount() leaves a path alone when it has "account=", so a file name must not look like one.
  assert.ok(!`/api/storage/object?key=${encodeURIComponent("account=x")}`.includes("account="));
});
