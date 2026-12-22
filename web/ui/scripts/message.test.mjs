import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultMessage, fillMessage, messageText, movePiece, parseMessage, piece, samples } from "../src/lib/message.ts";

const round = (t) => messageText(parseMessage(t));

test("saved messages survive a round trip", () => {
  for (const t of ["", "**{{title}}**\n{{body}}", "{{kind}}: {{name}}\n\n{{detail}} !", "{{name}} {{kind}}", "plain", "**Heads up** {{title}}", "**{{name}}** **{{kind}}**", "** {{name}}", "2 ** 3 ** {{nope}}", "****", "{{nope}} {{title}}", "{ {{name}} }", " {{name}}  {{kind}}\n"]) assert.equal(round(t), t);
  assert.equal(round("a\r\nb"), "a\nb");
});

test("fields next to each other get a space, empty text none", () => {
  assert.equal(messageText([piece("field", "name"), piece("text", ""), piece("field", "kind")]), "{{name}} {{kind}}");
});

test("bold is a property of a piece, not text to type", () => {
  const p = parseMessage("**{{title}}** by **me**");
  assert.deepEqual(p.map((x) => [x.type, x.value, x.bold]), [["field", "title", true], ["text", " by ", false], ["text", "me", true]]);
});

test("moving a piece", () => {
  const p = ["a", "b", "c"].map((v) => piece("text", v));
  assert.equal(messageText(movePiece(p, 0, 3)), "bca");
  assert.equal(messageText(movePiece(p, 2, 0)), "cab");
  assert.equal(messageText(movePiece(p, 1, 1)), "abc");
  assert.equal(messageText(movePiece(p, 1, 2)), "abc");
});

test("the preview fills every field once", () => {
  const ev = samples("shop")[0];
  assert.equal(fillMessage(defaultMessage("discord"), ev), "**❌ Deploy failed: shop #42**\ntests failed: exit status 1");
  assert.equal(fillMessage("{{detail}}", { ...ev, values: { ...ev.values, detail: "{{name}} $&" } }), "{{name}} $&");
});
