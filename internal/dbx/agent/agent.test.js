"use strict";
// Run with: node --test internal/dbx/agent
const test = require("node:test");
const assert = require("node:assert");
const { mysqlCanWrite } = require("./agent.js");

test("mysqlCanWrite accepts readers only", () => {
  const to = " TO `u`@`%`";
  for (const ok of [
    ["GRANT USAGE ON *.*" + to, "GRANT SELECT, SHOW VIEW ON `app`.*" + to],
    ["GRANT SELECT (`id`, `name`) ON `app`.`users`" + to],
  ]) assert.equal(mysqlCanWrite(ok), "", ok.join());
  for (const bad of [
    [],
    ["GRANT ALL PRIVILEGES ON `app`.*" + to],
    ["GRANT USAGE ON *.*" + to, "GRANT SELECT, INSERT ON `app`.*" + to],
    ["GRANT SELECT (`id`), UPDATE (`name`) ON `app`.`users`" + to],
    ["GRANT SELECT ON `app`.*" + to + " WITH GRANT OPTION"],
    ["GRANT EXECUTE ON `app`.*" + to],
    ["GRANT FILE ON *.*" + to],
    ["GRANT `writer`@`%`" + to],
    ["GRANT SELECT (`a ON b`), INSERT (`c`) ON `app`.`t`" + to],
  ]) assert.notEqual(mysqlCanWrite(bad), "", bad.join());
});
