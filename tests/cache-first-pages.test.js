import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
if (typeof globalThis.localStorage === "undefined") {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}
localStorage.setItem("hisab_api_url", "https://example.test/exec");
let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new TypeError("Load failed"); };
const { api, setApiCacheUser } = await import("../src/api.js");
const offline = await import("../src/utils/offlineDb.js");

test("cached getters read encrypted cache without network", async () => {
  await offline.ensureOfflineCryptoKey();
  await offline.saveApiCache("rasel", "getLoans", ["rasel", "given", {}],
    { status: "SUCCESS", loans: [{ id: "L1" }] });
  await offline.saveApiCache("rasel", "getSavingsPlans", ["rasel", "ALL", { includeClosed: true }],
    { status: "SUCCESS", plans: [{ id: "S1" }] });
  await offline.saveApiCache("rasel", "getShopLedgers", [null],
    { status: "SUCCESS", shops: [{ ShopID: "SH1" }] });
  setApiCacheUser("rasel");
  assert.equal((await api.getLoansCached("rasel", "given", {})).loans[0].id, "L1");
  assert.equal((await api.getSavingsPlansCached("rasel", "ALL", { includeClosed: true })).plans[0].id, "S1");
  assert.equal((await api.getShopLedgersCached()).shops[0].ShopID, "SH1");
  assert.equal(await api.getLoansCached("rasel", "taken", {}), null);
  assert.equal(fetchCalls, 0);
});

test("loan/savings/shop pages are cache-first with updating indicator", () => {
  for (const [file, getter] of [
    ["src/pages/LoanDashboardView.jsx", "getLoansCached"],
    ["src/pages/SavingsDashboardView.jsx", "getSavingsPlansCached"],
    ["src/pages/ShopCreditLedgerDashboardView.jsx", "getShopLedgersCached"],
  ]) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.ok(src.includes(getter), file);
    assert.ok(src.includes("UpdatingIndicator"), file);
    assert.ok(src.includes("hasCache"), file);
  }
  const ui = readFileSync(new URL("../src/ui/index.jsx", import.meta.url), "utf8");
  assert.ok(ui.includes("আপডেট হচ্ছে…"));
});
