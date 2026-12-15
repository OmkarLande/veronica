// Renders the landing page to HTML and puts it inside #root of web/static/index.html,
// so visitors and crawlers see the page before any JS runs. Runs after `vite build`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";

const ui = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(ui, ".prerender");
const page = path.resolve(ui, "../static/index.html");

await build({
  configFile: path.join(ui, "vite.config.ts"),
  logLevel: "warn",
  build: { ssr: "src/entry-prerender.tsx", outDir: out, emptyOutDir: true },
  ssr: { noExternal: true },
});
const { render } = await import(pathToFileURL(path.join(out, "entry-prerender.js")).href);
fs.rmSync(out, { recursive: true, force: true });

const html = fs.readFileSync(page, "utf8");
const empty = '<div id="root"></div>';
if (!html.includes(empty)) throw new Error(`prerender: ${empty} not found in ${page}`);
fs.writeFileSync(page, html.replace(empty, `<div id="root">${render()}</div>`));
console.log("prerendered landing page into", path.relative(process.cwd(), page));
