import assert from "node:assert/strict";
import { test } from "node:test";
import { compareCells, csvCell, isDangerous, isNumericType, tsvCell, uniqueNames } from "../src/components/queryText.ts";

test("dangerous SQL is found behind comments and quoted text", () => {
  const warn = (sql, kind = "postgres") => assert.equal(isDangerous(sql, kind), true, sql);
  const pass = (sql, kind = "postgres") => assert.equal(isDangerous(sql, kind), false, sql);

  for (const kind of ["postgres", "mysql"]) {
    warn("DROP TABLE a", kind);
    warn("-- tidy up\nDROP TABLE a", kind);
    warn("/* tidy\nup */ truncate a", kind);
    warn("DELETE FROM a -- WHERE id = 1", kind);
    warn("DELETE FROM a /* WHERE id = 1 */", kind);
    warn("UPDATE a SET b = 'WHERE'", kind);
    warn("UPDATE a SET b = 'it''s WHERE'", kind);
    pass("UPDATE a SET b = '-- x' WHERE id = 1", kind);
    pass("UPDATE a SET b = '/* x' WHERE id = 1", kind);
    pass("DELETE FROM a WHERE id = 1", kind);
    pass("SELECT 'DROP TABLE a'", kind);
    pass("-- DROP TABLE a\nSELECT 1", kind);
  }
  warn("UPDATE a SET b = $x$ WHERE $x$");
  warn("UPDATE a SET b = $$ it's WHERE $$");
  warn("UPDATE a SET b = E'\\' WHERE '");
  pass("UPDATE a SET b = $$ -- $$ WHERE id = 1");
  pass("UPDATE a SET b = 'c:\\' WHERE id = 1");
  warn("/* a /* b */ c */ DROP TABLE a");
  warn("DELETE FROM a /* a /* b */ WHERE */");

  warn("# note\nDROP TABLE a", "mysql");
  warn("DELETE FROM a # WHERE", "mysql");
  warn("UPDATE a SET b = '\\' WHERE '", "mysql");
  warn("UPDATE a SET `WHERE` = 1", "mysql");
  warn("/*!50000 DROP TABLE a */", "mysql");
  pass("/*!40101 SET NAMES utf8 */", "mysql");
});

test("exports can't run formulas in a spreadsheet", () => {
  assert.equal(csvCell("=1+1"), "'=1+1");
  assert.equal(csvCell('=HYPERLINK("x","y")'), `"'=HYPERLINK(""x"",""y"")"`);
  assert.equal(csvCell("\rx"), `"'\rx"`);
  assert.equal(tsvCell("\t=1"), "' =1");
  assert.equal(tsvCell("a\r\nb"), "a  b");
  for (const v of ["@x", "-a", "+a", "-1+1", "-"]) assert.equal(csvCell(v), `'${v}`);
  for (const v of ["-5", "+5", "-0.5e-3", "-.5", "a=b", ""]) assert.equal(csvCell(v), v);
  assert.equal(csvCell(null), "");
});

test("repeated column names keep every value", () => {
  assert.deepEqual(uniqueNames(["id", "id", "name", "id"]), ["id", "id_2", "name", "id_3"]);
  assert.deepEqual(uniqueNames(["id", "id", "id_2"]), ["id", "id_3", "id_2"]);
  assert.deepEqual(uniqueNames(["id_2", "id", "id", "id_2"]), ["id_2", "id", "id_3", "id_2_2"]);
});

test("only number columns sort as numbers", () => {
  for (const t of ["integer", "bigint", "double precision", "newdecimal", "longlong"]) assert.ok(isNumericType(t), t);
  for (const t of ["interval", "point", "money", "integer[]", "int4range", "long_blob"]) assert.ok(!isNumericType(t), t);
  assert.deepEqual(["10", "NaN", "-3", "9"].sort((a, b) => compareCells(a, b, true)), ["-3", "9", "10", "NaN"]);
});
