// Vite config: the dev server proxies the API to the Python server (python server/server.py),
// `npm run build` writes static files to web/dist, which server.py serves in production.
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

const cfg = JSON.parse(readFileSync(new URL("../app.config.json", import.meta.url), "utf8"));
const backend = `http://127.0.0.1:${cfg.port}`;

export default defineConfig({
  base: "./",  // relative URLs: the app also works under a sub-path (Tailscale Funnel /<name>/)
  define: { __APP__: JSON.stringify(cfg) },
  server: { port: 5173, proxy: { "/api": backend, "/ormstyle.json": backend } },
  build: { outDir: "dist", target: "es2022", chunkSizeWarningLimit: 2500 },
  worker: { format: "es" },  // MapLibre 6 worker is an ES module
});
