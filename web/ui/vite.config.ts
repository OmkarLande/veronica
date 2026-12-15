import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "vite";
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

export default defineConfig({
  plugins: [react(), tailwindcss(), cleanAssetsPlugin()],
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
