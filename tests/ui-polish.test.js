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
