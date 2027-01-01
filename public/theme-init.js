// Applied before first paint so the app never flashes the wrong theme.
// External file (not inline) so CSP script-src needs no 'unsafe-inline'.
(function () {
  try {
    var mode = localStorage.getItem("hisab_theme");
    if (mode !== "light" && mode !== "dark" && mode !== "system") {
      var legacy = localStorage.getItem("hisab_dark");
      mode = legacy === null ? "system" : (legacy === "true" ? "dark" : "light");
    }
    var dark =
      mode === "dark" ||
      (mode === "system" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    if (dark) document.documentElement.classList.add("dark");
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", dark ? "#0a2a21" : "#0b3a2c");
  } catch (e) {
    /* storage blocked - the app still renders, just with the default theme */
  }
  // Splash fallback: if the JS bundle ever fails to load, never leave the
  // splash covering the page. main.jsx normally dismisses it at ~2.5s.
  document.addEventListener("DOMContentLoaded", function () {
    setTimeout(function () {
      var splash = document.getElementById("ah-splash");
      if (splash) splash.remove();
    }, 4000);
  });
})();
