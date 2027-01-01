import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { visualizer } from "rollup-plugin-visualizer";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { resolve } from "path";

const pkg = JSON.parse(readFileSync(resolve(__dirname, "package.json"), "utf8"));

// V2: web-only build. Use VITE_BASE_PATH for GitHub Pages repo subpath (e.g. /amar-hisab-v2/). Uses Vite config.base.
function offlineAppShellPrecache() {
  const PRECACHE_TOKEN = "__AH_PRECACHE_MANIFEST__";
  return {
    name: "offline-app-shell-precache",
    apply: "build",
    closeBundle() {
      const dist = resolve(__dirname, "dist");
      const manifestPath = resolve(dist, ".vite/manifest.json");
      const swPath = resolve(dist, "sw.js");
      if (!existsSync(swPath)) return;
      let assets = ["./", "./index.html", "./theme-init.js?v=3", "./prepaint.css?v=3"];
      if (existsSync(manifestPath)) {
        try {
          const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
          for (const entry of Object.values(manifest)) {
            if (entry.file) assets.push("./" + entry.file);
            for (const css of entry.css || []) assets.push("./" + css);
            for (const a of entry.assets || []) assets.push("./" + a);
          }
        } catch {}
      }
      assets = [...new Set(assets)];
      let sw = readFileSync(swPath, "utf8");
      if (sw.charCodeAt(0) === 0xFEFF) sw = sw.slice(1);
      if (sw.includes(PRECACHE_TOKEN)) {
        const manifestJson = JSON.stringify(assets); // ["./","./index.html",...]
        // Source: const PRECACHE_RAW = "__AH_PRECACHE_MANIFEST__";
        // Result should be: const PRECACHE_RAW = "[\"./\", ...]";
        const asJsStringLiteral = JSON.stringify(manifestJson); // quoted+escaped
        sw = sw.replace('"__AH_PRECACHE_MANIFEST__"', asJsStringLiteral);
        sw = sw.replace("'__AH_PRECACHE_MANIFEST__'", asJsStringLiteral);
        if (sw.includes(PRECACHE_TOKEN)) {
          // last resort: replace bare token with escaped JSON content inside existing quotes
          sw = sw.replace(PRECACHE_TOKEN, manifestJson.replace(/\\/g,'\\\\').replace(/"/g,'\\"'));
        }
        sw = sw.replace(/^\uFEFF/, "");
        writeFileSync(swPath, sw, "utf8");
      }
    },
  };
}


// CSP connect-src: index.html allowlists Apps Script origins. When a custom
// VITE_API_URL endpoint is configured at build time, append exactly its
// origin (https only, no credentials) so custom deployments keep working
// without opening connect-src to all https:. Invalid values append nothing
// and the app fails closed at runtime with INVALID_API_URL.
function cspConnectSrc() {
  return {
    name: "csp-connect-src",
    transformIndexHtml(html) {
      let extra = "";
      const raw = String(process.env.VITE_API_URL || "").trim();
      if (raw) {
        try {
          const u = new URL(raw);
          if (u.protocol === "https:" && !u.username && !u.password) extra = " " + u.origin;
        } catch { /* invalid: append nothing */ }
      }
      return html.replace(" __AH_CONNECT_SRC__", extra);
    },
  };
}

export default defineConfig(({ mode }) => {
  const base = process.env.VITE_BASE_PATH || "/";

  return {
    root: ".",
    base,
    publicDir: "public",
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    plugins: [
      react(),
      tailwindcss(),
      offlineAppShellPrecache(),
      cspConnectSrc(),
      ...(mode === "analyze"
        ? [visualizer({ open: true, filename: "dist/bundle-stats.html", gzipSize: true })]
        : []),
    ],
    build: {
      outDir: "dist",
      modulePreload: { polyfill: false },
      rollupOptions: {
        input: resolve(__dirname, "index.html"),
        output: {
          manualChunks(id) {
            if (!id.includes("node_modules")) return;
            if (id.includes("react-dom") || id.includes("/react/")) return "vendor-react";
            if (id.includes("chart.js") || id.includes("react-chartjs-2")) return "vendor-charts";
            if (id.includes("html2canvas") || id.includes("jspdf")) return "vendor-pdf";
            if (id.includes("lucide-react")) return "vendor-icons";
          },
        },
      },
    },
  };
});
