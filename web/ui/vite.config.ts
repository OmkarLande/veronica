import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

function cleanAssetsPlugin() {
  let ssr = false;
  return {
    name: "clean-static-assets",
    configResolved(c: { build: { ssr: unknown } }) {
      ssr = !!c.build.ssr; // the prerender build must not wipe the client assets
    },
    buildStart() {
      if (ssr) return;
      const assetsDir = path.resolve(__dirname, "../static/assets");
      if (fs.existsSync(assetsDir)) {
        fs.rmSync(assetsDir, { recursive: true, force: true });
      }
    },
  };
}

/** Loads the landing page's code beside the entry: found only once the entry runs, it would delay hydration. */
function preloadLanding(): Plugin {
  return {
    name: "preload-landing",
    transformIndexHtml(_html, { bundle }) {
      if (!bundle) return; // dev server
      const chunks = Object.values(bundle).filter((c) => c.type === "chunk");
      const files = new Set<string>();
      const add = (file?: string) => {
        const chunk = chunks.find((c) => c.fileName === file);
        if (!chunk || chunk.isEntry || files.has(chunk.fileName)) return;
        files.add(chunk.fileName);
        chunk.imports.forEach(add);
      };
      add(chunks.find((c) => c.name === "HomePage")?.fileName);
      return [...files].map((f) => ({ tag: "link", attrs: { rel: "modulepreload", crossorigin: "", href: `/${f}` } }));
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), cleanAssetsPlugin(), preloadLanding()],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    outDir: "../static",
    emptyOutDir: false,
    assetsDir: "assets",
    sourcemap: false,
  },
  server: {
    proxy: {
      "/api": "http://localhost:7070",
      "/screenshots": "http://localhost:7070",
      "/vendor": "http://localhost:7070",
      "/logo.svg": "http://localhost:7070",
    },
  },
});
