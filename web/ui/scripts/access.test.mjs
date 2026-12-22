import assert from "node:assert/strict";
import { test } from "node:test";
import { accessSentence } from "../src/lib/access.ts";

const things = { project: [{ id: "a", name: "donna" }, { id: "b", name: "engineerfeed" }], database: [{ id: "a", name: "donna-db" }] };
const say = (role, ...grants) => accessSentence(" Raj ", role, grants.map(([kind, id, level]) => ({ kind, id, level })), things);

test("access reads as a sentence", () => {
  assert.equal(say("member"), "Raj can sign in but sees no projects or databases yet.");
  assert.equal(say("member", ["project", "a", "manage"]), "Raj can manage donna.");
  assert.equal(say("member", ["project", "b", "view"], ["project", "a", "deploy"]), "Raj can deploy donna and view engineerfeed.");
  // The database has the same ID as a project, and "gone" was deleted.
  assert.equal(say("member", ["project", "b", "view"], ["database", "a", "write"], ["project", "a", "deploy"], ["project", "gone", "view"]), "Raj can deploy donna, view engineerfeed and write to donna-db.");
  assert.equal(say("admin", ["project", "a", "view"]), "Raj can do everything except manage other admins.");
  assert.match(accessSentence("", "admin", [], things), /^This person can/);
});
