"use strict";
// Veronica DB agent. One JSON request on stdin → one JSON response on stdout.
//
// Request:  { op: "query" | "schema" | "ping", conn: {...}, sql?, readOnly?, maxRows?, onlyReader? }
// Response: { ok, ms, results?: [...], tables?: [...], notices?: [...], error?: {...} }
//
// Credentials arrive on stdin, so they never appear in argv, env or `docker inspect`.

const MAX_ROWS_DEFAULT = 5000;
const MAX_CELL = 10000;
const STATEMENT_TIMEOUT_MS = 30000;

async function main() {
  const started = Date.now();
  let req;
  try {
    req = JSON.parse(await readStdin());
  } catch (e) {
    return reply({ ok: false, error: { message: "bad request: " + e.message } }, started);
  }
  const driver = req.conn && req.conn.kind === "mysql" ? mysqlDriver : req.conn && req.conn.kind === "postgres" ? pgDriver : null;
  if (!driver) return reply({ ok: false, error: { message: "unsupported database kind" } }, started);

  let db;
  try {
    db = await driver.connect(req.conn, !!req.readOnly || req.op !== "query");
  } catch (e) {
    return reply({ ok: false, error: { message: connectMessage(e), code: e.code } }, started);
  }
  try {
    if (req.onlyReader) {
      const why = await db.canWrite();
      if (why) {
        return reply({ ok: false, error: { code: "can_write", message: `Read access needs a database user that can't change anything, but this one ${why}. Ask an admin to connect it with a read-only user.` } }, started);
      }
    }
    if (req.op === "ping") {
      await db.exec("SELECT 1");
      return reply({ ok: true }, started);
    }
    if (req.op === "schema") {
      return reply({ ok: true, tables: await db.schema() }, started);
    }
    if (req.op === "query") {
      return reply(await runQuery(db, req.sql || "", req.maxRows || MAX_ROWS_DEFAULT, req.conn.kind), started);
    }
    return reply({ ok: false, error: { message: "unknown op" } }, started);
  } finally {
    await db.close().catch(() => {});
  }
}

async function runQuery(db, sql, maxRows, kind) {
  const statements = splitStatements(sql, kind);
  if (!statements.length) return { ok: false, error: { message: "nothing to run" } };
  const results = [];
  for (let i = 0; i < statements.length; i++) {
    const st = statements[i];
    const t0 = Date.now();
    try {
      const r = await db.query(st.text, maxRows);
      r.statement = i;
      r.sql = st.text.length > 300 ? st.text.slice(0, 300) + "…" : st.text;
      r.ms = Date.now() - t0;
      results.push(r);
    } catch (e) {
      const err = db.error(e, st);
      err.statement = i;
      err.sql = st.text.length > 300 ? st.text.slice(0, 300) + "…" : st.text;
      return { ok: false, results, notices: db.notices, error: err };
    }
  }
  return { ok: true, results, notices: db.notices };
}

// ---------------------------------------------------------------- Postgres

const pgDriver = {
  async connect(c, readOnly) {
    const { Client } = require("pg");
    const raw = { getTypeParser: () => (v) => v }; // keep server text exactly
    const base = {
      host: c.host, port: c.port || 5432, user: c.user, password: c.password, database: c.database,
      connectionTimeoutMillis: 10000, application_name: "veronica", types: raw,
    };
    const mode = c.sslMode || "prefer";
    const sslFor = (m) => (m === "disable" ? false : m === "verify-ca" || m === "verify-full" ? { rejectUnauthorized: true } : { rejectUnauthorized: false });
    let client = new Client({ ...base, ssl: sslFor(mode === "allow" ? "disable" : mode) });
    try {
      await client.connect();
    } catch (e) {
      // "prefer"/"allow": fall back to the other mode like libpq does.
      if (mode !== "prefer" && mode !== "allow") throw e;
      client = new Client({ ...base, ssl: mode === "prefer" ? false : { rejectUnauthorized: false } });
      await client.connect();
    }
    const notices = [];
    client.on("notice", (n) => notices.push(n.message));
    await client.query(`SET statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    if (readOnly) await client.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY");
    const typeNames = new Map();
    return {
      notices,
      exec: (sql) => client.query(sql),
      close: () => client.end(),
      canWrite: async () => (await client.query({ text: PG_CAN_WRITE, rowMode: "array" })).rows[0]?.[0] || "",
      async query(sql, maxRows) {
        const res = await client.query({ text: sql, rowMode: "array" });
        const list = Array.isArray(res) ? res : [res]; // a single "statement" can still yield several
        const last = list[list.length - 1];
        if (last.fields && last.fields.length) {
          await resolveTypes(client, typeNames, last.fields.map((f) => f.dataTypeID));
          const rows = last.rows.slice(0, maxRows).map((r) => r.map(cell));
          return {
            kind: "rows", command: last.command, rowCount: last.rows.length, truncated: last.rows.length > maxRows,
            columns: last.fields.map((f) => ({ name: f.name, type: typeNames.get(f.dataTypeID) || String(f.dataTypeID) })),
            rows,
          };
        }
        return { kind: "command", command: last.command || "OK", affected: last.rowCount };
      },
      error(e, st) {
        const out = { message: e.message, code: e.code, hint: e.hint, detail: e.detail, where: e.where };
        if (e.position) {
          const abs = st.start + Number(e.position) - 1;
          Object.assign(out, lineCol(st.source, abs));
        } else {
          Object.assign(out, lineCol(st.source, st.start));
        }
        return out;
      },
      async schema() {
        const r = await client.query({
          rowMode: "array",
          text: `SELECT n.nspname, c.relname, c.relkind, c.reltuples::bigint, a.attname,
                        format_type(a.atttypid, a.atttypmod), NOT a.attnotnull,
                        COALESCE(i.indisprimary, false)
                 FROM pg_class c
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                 LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                 LEFT JOIN pg_index i ON i.indrelid = c.oid AND i.indisprimary AND a.attnum = ANY(i.indkey)
                 WHERE c.relkind IN ('r','v','m','p','f')
                   AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
                 ORDER BY 1, 2, a.attnum`,
        });
        const tables = new Map();
        for (const [schema, name, kind, est, col, type, nullable, pk] of r.rows) {
          const key = schema + "." + name;
          if (!tables.has(key)) {
            tables.set(key, {
              schema, name, kind: kind === "v" || kind === "m" ? "view" : "table",
              rowEstimate: Number(est) >= 0 ? Number(est) : null, columns: [],
            });
          }
          if (col) tables.get(key).columns.push({ name: col, type, nullable: nullable === "t", pk: pk === "t" });
        }
        return [...tables.values()];
      },
    };
  },
};

// One row saying how this login could change something, or none. It looks at every role the
// login may switch to, not only the current one. Temporary tables don't count.
const PG_CAN_WRITE = `
  WITH me AS (
    SELECT oid, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls, rolname
    FROM pg_catalog.pg_roles WHERE pg_catalog.pg_has_role(session_user, oid, 'MEMBER')
  ), sch AS (
    SELECT oid, nspname, nspowner, nspacl FROM pg_catalog.pg_namespace
    WHERE nspname NOT IN ('pg_catalog', 'information_schema') AND nspname NOT LIKE 'pg_toast%' AND nspname NOT LIKE 'pg_temp%'
  )
  SELECT why FROM (
    SELECT 1 AS n, 'is a superuser' AS why FROM me WHERE rolsuper
    UNION ALL SELECT 2, 'can manage roles, databases or replication' FROM me WHERE rolcreaterole OR rolcreatedb OR rolreplication
    UNION ALL SELECT 3, 'has the role ' || rolname FROM me
      WHERE rolname IN ('pg_write_all_data', 'pg_write_server_files', 'pg_execute_server_program', 'pg_read_server_files', 'pg_maintain', 'pg_database_owner', 'pg_signal_backend', 'pg_create_subscription')
    UNION ALL SELECT 4, 'can create schemas' FROM me WHERE pg_catalog.has_database_privilege(me.oid, pg_catalog.current_database(), 'CREATE')
    UNION ALL SELECT 5, 'can create tables in schema ' || nspname FROM me, sch WHERE pg_catalog.has_schema_privilege(me.oid, sch.oid, 'CREATE')
    UNION ALL SELECT 6, 'can change ' || sch.nspname || '.' || c.relname FROM me, sch JOIN pg_catalog.pg_class c ON c.relnamespace = sch.oid
      WHERE c.relkind IN ('r', 'v', 'm', 'p', 'f') AND (c.relowner = me.oid
        OR pg_catalog.has_table_privilege(me.oid, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
        OR pg_catalog.has_any_column_privilege(me.oid, c.oid, 'INSERT, UPDATE'))
    UNION ALL SELECT 7, 'can change sequence ' || sch.nspname || '.' || c.relname FROM me, sch JOIN pg_catalog.pg_class c ON c.relnamespace = sch.oid
      WHERE CASE WHEN c.relkind = 'S' THEN c.relowner = me.oid OR pg_catalog.has_sequence_privilege(me.oid, c.oid, 'USAGE, UPDATE') ELSE false END
    UNION ALL SELECT 8, 'can run ' || sch.nspname || '.' || p.proname || ', which works with its owner''s rights' FROM me, sch JOIN pg_catalog.pg_proc p ON p.pronamespace = sch.oid
      WHERE p.prosecdef AND pg_catalog.has_function_privilege(me.oid, p.oid, 'EXECUTE')
  ) x ORDER BY n LIMIT 1`;

async function resolveTypes(client, cache, oids) {
  const missing = [...new Set(oids)].filter((o) => !cache.has(o));
  if (!missing.length) return;
  const r = await client.query({ text: "SELECT oid, format_type(oid, NULL) FROM pg_type WHERE oid = ANY($1)", values: [missing], rowMode: "array" });
  for (const [oid, name] of r.rows) cache.set(Number(oid), name);
}

// ---------------------------------------------------------------- MySQL

const mysqlDriver = {
  async connect(c, readOnly) {
    const mysql = require("mysql2/promise");
    const { Types } = require("mysql2");
    const typeName = Object.fromEntries(Object.entries(Types).map(([k, v]) => [v, k.toLowerCase()]));
    const ssl = !c.sslMode || c.sslMode === "disable" || c.sslMode === "prefer" || c.sslMode === "allow"
      ? undefined
      : { rejectUnauthorized: c.sslMode === "verify-ca" || c.sslMode === "verify-full" };
    const conn = await mysql.createConnection({
      host: c.host, port: c.port || 3306, user: c.user, password: c.password, database: c.database,
      connectTimeout: 10000, ssl, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true,
      decimalNumbers: false, rowsAsArray: true, multipleStatements: false,
    });
    const notices = [];
    await conn.query(`SET SESSION max_execution_time = ${STATEMENT_TIMEOUT_MS}`);
    if (readOnly) await conn.query("SET SESSION TRANSACTION READ ONLY");
    return {
      notices,
      exec: (sql) => conn.query(sql),
      close: () => conn.end(),
      canWrite: async () => mysqlCanWrite((await conn.query("SHOW GRANTS"))[0].map((r) => r[0])),
      async query(sql, maxRows) {
        const [res, fields] = await conn.query(sql);
        if (Array.isArray(res) && fields) {
          return {
            kind: "rows", command: firstWord(sql), rowCount: res.length, truncated: res.length > maxRows,
            columns: fields.map((f) => ({ name: f.name, type: typeName[f.columnType] || String(f.columnType) })),
            rows: res.slice(0, maxRows).map((r) => r.map(cell)),
          };
        }
        if (res && res.warningStatus) {
          try {
            const [w] = await conn.query("SHOW WARNINGS");
            for (const row of w) notices.push(`${row[0]} ${row[1]}: ${row[2]}`);
          } catch { /* ignore */ }
        }
        return { kind: "command", command: firstWord(sql), affected: res ? res.affectedRows : 0, insertId: res && res.insertId ? String(res.insertId) : undefined, info: res && res.info ? res.info : undefined };
      },
      error(e, st) {
        const out = { message: e.sqlMessage || e.message, code: e.code };
        // MySQL reports "... near '...' at line N" relative to the statement.
        const m = /at line (\d+)/.exec(out.message || "");
        const base = lineCol(st.source, st.start);
        out.line = m ? base.line + Number(m[1]) - 1 : base.line;
        out.column = m ? undefined : base.column;
        return out;
      },
      async schema() {
        const [rows] = await conn.query(
          `SELECT c.TABLE_NAME, t.TABLE_TYPE, t.TABLE_ROWS, c.COLUMN_NAME, c.COLUMN_TYPE, c.IS_NULLABLE, c.COLUMN_KEY
           FROM information_schema.COLUMNS c
           JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
           WHERE c.TABLE_SCHEMA = DATABASE()
           ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION`);
        const tables = new Map();
        for (const [name, ttype, est, col, type, nullable, key] of rows) {
          if (!tables.has(name)) {
            tables.set(name, { schema: c.database, name, kind: /VIEW/i.test(ttype) ? "view" : "table", rowEstimate: est == null ? null : Number(est), columns: [] });
          }
          tables.get(name).columns.push({ name: col, type, nullable: nullable === "YES", pk: key === "PRI" });
        }
        return [...tables.values()];
      },
    };
  },
};

const MYSQL_READ = new Set(["USAGE", "SELECT", "SHOW VIEW", "SHOW DATABASES", "PROCESS", "REPLICATION CLIENT"]);

// mysqlCanWrite reads SHOW GRANTS and names the first right that isn't about reading.
// Anything it doesn't recognize, roles included, counts as writing.
function mysqlCanWrite(grants) {
  for (const g of grants) {
    const m = /^GRANT (.+?) ON /.exec(g);
    if (!m) return "has roles, whose rights can't be checked";
    if (/ WITH GRANT OPTION/.test(g)) return "can pass its rights on";
    for (const p of m[1].replace(/\([^)]*\)/g, "").split(",")) {
      if (!MYSQL_READ.has(p.trim().toUpperCase())) return `has the right ${p.trim()}`;
    }
  }
  return grants.length ? "" : "has rights that can't be checked";
}

// ---------------------------------------------------------------- helpers

function cell(v) {
  if (v === null || v === undefined) return null;
  if (Buffer.isBuffer(v)) {
    const hex = v.subarray(0, 512).toString("hex");
    return "\\x" + hex + (v.length > 512 ? "…" : "");
  }
  if (v instanceof Date) return isNaN(v) ? String(v) : v.toISOString();
  if (typeof v === "object") v = JSON.stringify(v);
  const s = String(v);
  return s.length > MAX_CELL ? s.slice(0, MAX_CELL) + "…" : s;
}

function firstWord(sql) {
  const m = /^\s*(?:(?:--[^\n]*\n|#[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*([A-Za-z]+)/.exec(sql);
  return m ? m[1].toUpperCase() : "OK";
}

function lineCol(src, offset) {
  let line = 1, col = 1;
  for (let i = 0; i < offset && i < src.length; i++) {
    if (src[i] === "\n") { line++; col = 1; } else col++;
  }
  return { line, column: col };
}

// splitStatements cuts a script on top-level semicolons, respecting quotes,
// identifiers, comments and Postgres dollar-quoting. Returns {text, start, source}.
function splitStatements(src, kind) {
  const out = [];
  const pg = kind === "postgres";
  let start = 0, i = 0;
  const n = src.length;
  const push = (end) => {
    const raw = src.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    const text = raw.trim();
    if (text && !/^(\s|--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)*$/.test(text)) out.push({ text, start: start + lead, source: src });
    start = end + 1;
  };
  while (i < n) {
    const ch = src[i], nx = src[i + 1];
    if (ch === "-" && nx === "-") { i = src.indexOf("\n", i); if (i < 0) i = n; continue; }
    if (!pg && ch === "#") { i = src.indexOf("\n", i); if (i < 0) i = n; continue; }
    if (ch === "/" && nx === "*") { const e = src.indexOf("*/", i + 2); i = e < 0 ? n : e + 2; continue; }
    if (ch === "'" || ch === '"' || (!pg && ch === "`")) {
      const backslash = !pg || (ch === "'" && i > 0 && /[eE]/.test(src[i - 1]));
      i++;
      while (i < n) {
        if (backslash && src[i] === "\\") { i += 2; continue; }
        if (src[i] === ch) { if (src[i + 1] === ch) { i += 2; continue; } break; }
        i++;
      }
      i++;
      continue;
    }
    if (pg && ch === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(src.slice(i, i + 64));
      if (m) {
        const tag = m[0];
        const e = src.indexOf(tag, i + tag.length);
        i = e < 0 ? n : e + tag.length;
        continue;
      }
    }
    if (ch === ";") { push(i); i++; continue; }
    i++;
  }
  push(n);
  return out;
}

function connectMessage(e) {
  if (e.code === "ENOTFOUND" || e.code === "EAI_AGAIN") return `host not found (${e.hostname || ""}). For services installed by Veronica use the container name, e.g. vero-svc-pg`;
  if (e.code === "ECONNREFUSED") return "connection refused — is the database running and the port right?";
  if (e.code === "ETIMEDOUT") return "connection timed out — check host, port and firewall";
  return e.message || String(e);
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => (data += c));
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", reject);
  });
}

let replied = false;
function reply(obj, started) {
  if (replied) return;
  replied = true;
  obj.ms = Date.now() - started;
  process.stdout.write(JSON.stringify(obj));
}

if (require.main === module) {
  // Hard stop: always answer, even if a server stalls mid-handshake.
  const watchdog = setTimeout(() => {
    reply({ ok: false, error: { message: "timed out waiting for the database (55s)" } }, Date.now());
    process.exit(0);
  }, 55000);
  watchdog.unref();
  main().catch((e) => reply({ ok: false, error: { message: String(e && e.message || e) } }, Date.now()));
} else {
  module.exports = { splitStatements, lineCol, firstWord, mysqlCanWrite, PG_CAN_WRITE };
}
