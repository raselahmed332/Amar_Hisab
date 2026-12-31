import test from "node:test";
import assert from "node:assert/strict";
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
localStorage.setItem("hisab_token", "offline-local-auth");
let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new TypeError("Load failed"); };
const { api, onAuthFailure, setApiCacheUser } = await import("../src/api.js");
const offline = await import("../src/utils/offlineDb.js");

test("offline session loan/savings do not auth-fail or hit server", async () => {
  await offline.ensureOfflineCryptoKey();
  await offline.saveApiCache("rasel", "getLoans", ["rasel", "given", {}],
    { status: "SUCCESS", loans: [{ id: "L1" }] });
  await offline.saveApiCache("rasel", "getSavingsPlans", ["rasel", "ALL", { includeClosed: true }],
    { status: "SUCCESS", plans: [{ id: "S1" }] });
  setApiCacheUser("rasel");
  let authFailures = 0;
  const off = onAuthFailure(() => authFailures++);
  const loans = await api.getLoans("rasel", "given", {});
  assert.equal(loans.loans[0].id, "L1");
  assert.equal(loans.offline, true);
  const plans = await api.getSavingsPlans("rasel", "ALL", { includeClosed: true });
  assert.equal(plans.plans[0].id, "S1");
  // Uncached action: offline error, not AUTH_REQUIRED, no logout notify.
  await assert.rejects(api.validateSession(), (e) => e.code === "OFFLINE_SESSION");
  off();
  assert.equal(authFailures, 0);
  assert.equal(fetchCalls, 0);
  assert.equal(localStorage.getItem("hisab_token"), "offline-local-auth");
});

test("offline session shop/report/settings cache, no auth-fail", async () => {
  await offline.saveApiCache("rasel", "getShopLedgers", [null], { status: "SUCCESS", shops: [{ id: "S1" }] });
  await offline.saveApiCache("rasel", "getReport", ["rasel", "W001", "monthly", "2026-12"], { status: "SUCCESS", netChange: 10 });
  await offline.saveApiCache("rasel", "getCurrencies", ["rasel"], { status: "SUCCESS", currencies: [{ code: "SAR" }] });
  await offline.saveApiCache("rasel", "getCategories", ["rasel"], { status: "SUCCESS", categories: [{ name: "Food" }] });
  setApiCacheUser("rasel");
  assert.equal((await api.getShopLedgers()).shops[0].id, "S1");
  assert.equal((await api.getReport("rasel", "W001", "monthly", "2026-12")).netChange, 10);
  assert.equal((await api.getCurrencies("rasel")).currencies[0].code, "SAR");
  assert.equal((await api.getCategories("rasel")).categories[0].name, "Food");
  assert.equal(fetchCalls, 0);
});
