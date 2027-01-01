import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("segmented tabs green everywhere applicable", () => {
  const css = read("src/index.css");
  assert.match(css, /\.segment-item-active \{\s*background: var\(--ah-brand\);/);
  assert.match(read("src/pages/ReportsView.jsx"), /segment-shop segment-compact/);
  assert.match(read("src/pages/TransactionsView.jsx"), /options=\{\["All", "Income", "Expense", "Transfer"\]\}/);
  assert.match(read("src/pages/ShopLedgerDetailsView.jsx"), /segment-shop/);
  assert.match(read("src/pages/ShopCreditLedgerDashboardView.jsx"), /segment-shop/);
  assert.match(read("src/pages/UserProfileView.jsx"), /segment-shop/);
});

test("bottom nav active green pill bigger", () => {
  const app = read("src/App.jsx");
  assert.match(app, /width: active \? "2\.9rem"/);
  assert.match(app, /background: active \? "var\(--ah-brand\)"/);
  assert.match(app, /fontSize: active \? "20px"/);
});

test("empty states illustration + add-first buttons", () => {
  assert.match(read("src/index.css"), /\.empty-icon \{[^}]*width: 4\.5rem/);
  assert.match(read("src/pages/SavingsDashboardView.jsx"), /প্রথম সঞ্চয় যোগ করুন/);
  assert.match(read("src/pages/ShopCreditLedgerDashboardView.jsx"), /প্রথম দোকানের খাতা যোগ করুন/);
  assert.match(read("src/pages/WalletManagementView.jsx"), /প্রথম Wallet যোগ করুন/);
  assert.match(read("src/pages/ShopLedgerDetailsView.jsx"), /প্রথম বাজার যোগ করুন/);
  assert.match(read("src/pages/ShopLedgerDetailsView.jsx"), /প্রথম পেমেন্ট যোগ করুন/);
});

test("skeleton loading cards", () => {
  assert.match(read("src/ui/index.jsx"), /skeleton-card/);
  assert.match(read("src/index.css"), /ah-shimmer/);
});

test("splash screen chosen design, non-blocking dismissal", () => {
  const html = read("index.html");
  assert.match(html, /id="ah-splash"/);
  assert.match(html, /icons\/icon-512\.png/);
  assert.match(html, /মাই পার্সোনাল হিসাব/);
  assert.match(html, /YOUR MONEY, CLEARLY MANAGED/);
  assert.match(html, /খরচ • সাশ্রয় • ভবিষ্যৎ পরিকল্পনা/);
  assert.match(html, /Version 1\.0\.0/);
  const css = read("public/prepaint.css");
  assert.match(css, /#ah-splash \{[^}]*position: fixed/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /\.dark #ah-splash/); // dark theme variant
  assert.match(css, /#ah-splash \{[^}]*#f7fbf8/); // light theme default
  const main = read("src/main.jsx");
  assert.match(main, /ah-splash-hide/);
  assert.match(main, /2500/);
  assert.match(read("public/theme-init.js"), /Splash fallback/);
  // Regression: stale SW-cached prepaint.css + fresh HTML = unstyled splash.
  // Versioned URLs, inline critical layout, bumped cache, network-first shell.
  assert.match(html, /prepaint\.css\?v=4/);
  assert.match(html, /theme-init\.js\?v=4/);
  assert.match(html, /id="ah-splash" style="position:fixed;inset:0;z-index:9999;display:flex/);
  assert.match(html, /align-items:center;justify-content:center/);
  const sw = read("public/sw.js");
  assert.match(sw, /amar-hisab-shell-v5/);
  assert.match(sw, /prepaint\\.css/);
});
