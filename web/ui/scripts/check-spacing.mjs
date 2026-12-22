// Fails the build when a page uses a padding, margin or gap outside the shared scale.
// Also fails on outer margins: the parent sets the space between its children with gap.
// The scale: 4, 8, 12, 16, 24 and 32 px. The landing page may also use 64 and 96.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src", import.meta.url));
const STEPS = ["0", "px", "auto", "1", "2", "3", "4", "6", "8"];
const SPACING = /(?<![\w-])-?(?:p|m)[xytrbl]?-(\[[^\]]*\]|\d[\w.]*|px|auto)|(?<![\w-])-?(?:gap|space)(?:-[xy])?-(\[[^\]]*\]|\d[\w.]*|px)/g;
const MARGIN = /(?<![\w-])-?m[xytrbl]?-(?!0(?![\w.])|auto)(?:\[|\d|px)[\w.\]]*/g;

export function problems(code, landing) {
  const out = [];
  const add = (index, text) => out.push({ line: code.slice(0, index).split("\n").length, text });
  const steps = landing ? [...STEPS, "16", "24"] : STEPS;
  for (const m of code.matchAll(SPACING)) if (!steps.includes(m[1] ?? m[2])) add(m.index, `${m[0]} is not on the scale`);
  for (const m of code.matchAll(MARGIN)) add(m.index, `${m[0]} is an outer margin, use gap on the parent`);
  // The opening tag up to its className, never past the next tag.
  for (const m of code.matchAll(/<OgCard\b[^<]*?className="([^"]*)"/g)) if (/(?<![\w-])p[xytrbl]?-/.test(m[1])) add(m.index, "OgCard sets its own padding");
  for (const m of code.matchAll(/style=\{\{[^}]*\b(?:padding|margin)/g)) add(m.index, "padding or margin in an inline style");
  return out;
}

// Self-check, so a broken pattern can't pass everything.
const bad = '<a className="sm:p-2.5 !-mt-5 gap-x-[13px] mx-7 mb-4"/><OgCard\n className="p-4"/><i style={{ marginTop: 4 }}/>';
const good = '<a className="p-4 mx-auto gap-2 mt-0 space-y-3 top-5 scroll-mt-24" id="p-ov"/><OgCard><b className="p-4"/></OgCard>';
if (problems(bad).length !== 9 || problems(good).length !== 0) throw new Error("check-spacing.mjs is broken");

let count = 0;
for (const file of readdirSync(src, { recursive: true }).filter((f) => f.endsWith(".tsx"))) {
  for (const p of problems(readFileSync(join(src, file), "utf8"), file.endsWith("HomePage.tsx"))) {
    console.error(`src/${file.replaceAll("\\", "/")}:${p.line}  ${p.text}`);
    count++;
  }
}
if (count) {
  console.error(`\n${count} spacing problem(s). Use 1, 2, 3, 4, 6 or 8.`);
  process.exit(1);
}
