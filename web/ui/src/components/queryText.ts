// Text rules of the SQL console, kept free of React so `npm test` can load them.

const DANGER_RE = /^\s*(DROP|TRUNCATE)\b|^\s*(DELETE|UPDATE)\b(?![\s\S]*\bWHERE\b)/i;
const DANGER_WORD_RE = /\b(DROP|TRUNCATE|DELETE|UPDATE)\b/i;
const PG_SKIP_RE =
  /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\bE'(?:\\[\s\S]|[^'\\])*'|'[^']*'|"[^"]*"|\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$/gi;
const MYSQL_SKIP_RE =
  /(?:--|#)[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"|`[^`]*`/g;

/** True when one statement drops data, or deletes or updates without WHERE. Comments and quoted text don't count. */
export function isDangerous(sql: string, kind: string): boolean {
  const mysql = kind === "mysql";
  const bare = sql.replace(mysql ? MYSQL_SKIP_RE : PG_SKIP_RE, " ");
  // A leftover */ is a nested Postgres comment, and MySQL runs what is inside /*! */: warn when in doubt.
  const unsure = bare.includes("*/") || (mysql && /\/\*M?!/i.test(sql));
  return DANGER_RE.test(bare) || (unsure && DANGER_WORD_RE.test(sql));
}

// Type names as the agent sends them: format_type() for Postgres, lower-case driver names for MySQL
const NUMERIC_RE =
  /^(smallint|integer|bigint|numeric|real|double precision|oid|tiny|short|int24|long|longlong|float|double|decimal|newdecimal|year)$/;
export const isNumericType = (type: string) => NUMERIC_RE.test(type);

export function compareCells(x: string, y: string, numeric: boolean): number {
  if (numeric && !Number.isNaN(Number(x)) && !Number.isNaN(Number(y))) return Number(x) - Number(y) || 0;
  return x.localeCompare(y, undefined, { numeric: true });
}

/** Spreadsheets run text that starts like a formula; a leading ' keeps it text. Plain numbers stay as they are. */
function plainText(v: string): string {
  return /^[=+\-@\t\r]/.test(v) && !/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(v) ? `'${v}` : v;
}

type Cell = string | null;

export function csvCell(v: Cell): string {
  const s = plainText(v ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const tsvCell = (v: Cell) => plainText(v ?? "").replace(/[\t\r\n]/g, " ");

/** Column names for JSON keys: a repeated id becomes id_2, skipping names another column already has. */
export function uniqueNames(names: string[]): string[] {
  const taken = new Set(names);
  const seen = new Set<string>();
  return names.map((name) => {
    let key = name;
    for (let n = 2; seen.has(name) && taken.has(key); n++) key = `${name}_${n}`;
    seen.add(name);
    taken.add(key);
    return key;
  });
}
