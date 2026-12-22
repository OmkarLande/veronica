// Alert messages as a list of pieces, so they can be built without typing {{placeholders}}.
// The server still stores plain text: see Event in internal/notify/notify.go.

export const FIELDS = {
  title: { label: "Headline", hint: "What happened and where" },
  body: { label: "Summary", hint: "Everything worth knowing" },
  detail: { label: "Details", hint: "Only the error or note" },
  name: { label: "Name", hint: "Project, server or database" },
  kind: { label: "Event code", hint: "Short code, for scripts" },
} as const;
export type Field = keyof typeof FIELDS;

/** value is a field's name, or the text itself. */
export interface Piece {
  id: number;
  type: "field" | "text" | "break";
  value: string;
  /** Discord only: written as **…**. */
  bold?: boolean;
}

let lastId = 0;
export const piece = (type: Piece["type"], value = "", bold = false): Piece => ({ id: ++lastId, type, value, bold });

const isField = (p?: Piece) => p?.type === "field";

export function parseMessage(template: string): Piece[] {
  const all = template
    .replace(/\r\n?/g, "\n")
    .split(/(\*\*\{\{(?:title|body|detail|name|kind)\}\}\*\*|\*\*[^*{}\n]+\*\*|\{\{(?:title|body|detail|name|kind)\}\}|\n)/)
    .filter(Boolean)
    .map((s) => {
      if (s === "\n") return piece("break");
      const bold = /^\*\*[^*]+\*\*$/.test(s);
      const inner = bold ? s.slice(2, -2) : s;
      const field = /^\{\{(\w+)\}\}$/.exec(inner)?.[1];
      return field && field in FIELDS ? piece("field", field, bold) : piece("text", inner, bold);
    });
  // The space between two fields is added back by messageText.
  return all.filter((p, i) => !(p.value === " " && isField(all[i - 1]) && isField(all[i + 1])));
}

export function messageText(pieces: Piece[]): string {
  const used = pieces.filter((p) => p.type !== "text" || p.value);
  return used
    .map((p, i) => {
      if (p.type === "break") return "\n";
      const inner = isField(p) ? `{{${p.value}}}` : p.value;
      return (isField(p) && isField(used[i - 1]) ? " " : "") + (p.bold ? `**${inner}**` : inner);
    })
    .join("");
}

/** Moves the piece at from into the gap before index to (counted before the move). */
export function movePiece(pieces: Piece[], from: number, to: number): Piece[] {
  const out = [...pieces];
  const [p] = out.splice(from, 1);
  out.splice(to > from ? to - 1 : to, 0, p);
  return out;
}

export interface SampleEvent {
  label: string;
  /** Only sent to global channels. */
  global?: boolean;
  values: Record<Field, string>;
}

const sample = (label: string, kind: string, name: string, title: string, detail: string, body = detail, global = false): SampleEvent => ({
  label,
  global,
  values: { kind, name, title, detail, body },
});

// Worded like the real ones in internal/server.
export const samples = (name = "my-app"): SampleEvent[] => [
  sample("Build failed", "deploy_failed", name, `❌ Deploy failed: ${name} #42`, "tests failed: exit status 1"),
  sample("Build started", "build_started", name, `🔨 Build started: ${name} #42`, "Commit a1b2c3d by Sam: Fix the login page", "Commit a1b2c3d by Sam: Fix the login page\nEnv: DATABASE_URL=•••"),
  sample("Build succeeded", "deploy_ok", name, `✅ Deployed: ${name} #42`, "Took 1m12s."),
  sample("Down", "down", name, `🔴 Down: ${name}`, "HTTP 502", "3 checks in a row failed: HTTP 502"),
  sample("Recovered", "recovered", name, `✅ Recovered: ${name}`, "Back after 6m0s."),
  sample("Backup failed", "backup_failed", "app-db", "⚠️ Backup failed: app-db", "connection refused", undefined, true),
];

export const fillMessage = (template: string, ev: SampleEvent): string =>
  template.replace(/\{\{(title|body|detail|name|kind)\}\}/g, (_, f: Field) => ev.values[f]);

/** What a channel sends without a message of its own. An email has the headline as its subject. */
export const defaultMessage = (type?: string): string =>
  type === "discord" ? "**{{title}}**\n{{body}}" : type === "email" ? "{{body}}" : "{{title}}\n{{body}}";
