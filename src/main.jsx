import React from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import "@fontsource/hind-siliguri/400.css";
import "@fontsource/hind-siliguri/500.css";
import "@fontsource/hind-siliguri/600.css";
import "@fontsource/hind-siliguri/700.css";
import { initTheme } from "./utils/theme.js";
import App from "./App.jsx";
import { ToastProvider } from "./components/Toast.jsx";
import { ConfirmProvider } from "./components/ConfirmDialog.jsx";

// Start theme sync before first paint to avoid a startup flash and to keep
// native/system form controls (date picker, number steppers, scrollbars) in
// the same scheme as the app.
initTheme();

// Vite can occasionally serve a stale optimized-dep/chunk after a redeploy
// while the tab is still open. React lazy() can't recover from that, so we do
// a single hard reload to fetch the fresh index + chunks. A sessionStorage
// guard prevents an infinite reload loop if the error is genuine.
window.addEventListener("vite:preloadError", () => {
  const KEY = "hisab_chunk_reload";
  if (!sessionStorage.getItem(KEY)) {
    sessionStorage.setItem(KEY, String(Date.now()));
    window.location.reload();
    return;
  }
  sessionStorage.removeItem(KEY);
});
// Clear the guard on a healthy load so a future real deploy can still recover.
setTimeout(() => {
  try { sessionStorage.removeItem("hisab_chunk_reload"); } catch { /* ignore */ }
}, 15_000);

// Register Service Worker for web deployment (non-blocking)
function isNative() { return false; }
// Ask the browser to keep IndexedDB (offline queue/snapshots) from being
// evicted under storage pressure. Best-effort: denial changes nothing else.
if (navigator.storage && typeof navigator.storage.persist === "function") {
  navigator.storage.persist().catch(() => {});
}

if ("serviceWorker" in navigator && !import.meta.env.DEV && !isNative()) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: "none" })
      .then((reg) => {
        // Force an update check on every page load so a deployed fix reaches
        // users without waiting for the browser's 24h SW recheck timer.
        reg.update().catch(() => {});

        // When a new SW takes control, reload once so the page picks up the
        // fresh HTML/JS instead of staying on the old cached shell.
        let refreshing = false;
        navigator.serviceWorker.addEventListener("controllerchange", () => {
          if (refreshing) return;
          refreshing = true;
          window.location.reload();
        });
      })
      .catch((err) => {
        console.warn("SW registration failed:", err);
      });
  });
}

// Dismiss the static splash (index.html) after ~2.5s from navigation
// start. The app renders underneath it, so offline/cache startup and
// login are never blocked; this only fades the overlay away.
(function dismissSplash() {
  const splash = document.getElementById("ah-splash");
  if (!splash) return;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const elapsed = performance.now();
  const wait = Math.max(0, (reduced ? 600 : 2500) - elapsed);
  setTimeout(() => {
    splash.classList.add("ah-splash-hide");
    setTimeout(() => splash.remove(), reduced ? 0 : 400);
  }, wait);
})();

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <ToastProvider>
      <ConfirmProvider>
        <App />
      </ConfirmProvider>
    </ToastProvider>
  </React.StrictMode>
);
