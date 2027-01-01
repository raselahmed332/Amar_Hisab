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
    assert.ok(src.includes("useCacheFirst"), file);
  }
  const hook = readFileSync(new URL("../src/hooks/useCacheFirst.js", import.meta.url), "utf8");
  assert.ok(hook.includes("hasCache"));
  const ui = readFileSync(new URL("../src/ui/index.jsx", import.meta.url), "utf8");
  assert.ok(ui.includes("আপডেট হচ্ছে…"));
});

// runCacheFirst is the shared core of useCacheFirst; these pin the three
// dashboards' differing semantics (parallel+guarded vs sequential+unguarded,
// settle-in-finally vs settle-in-handlers, error only without cache).
const { runCacheFirst } = await import("../src/hooks/useCacheFirst.js");

function harness(overrides = {}) {
  const events = [];
  const options = {
    resetError: null,
    setLoading: (v) => events.push(["loading", v]),
    setUpdating: (v) => events.push(["updating", v]),
    setError: (v) => events.push(["error", v]),
    loadCached: async () => "cached",
    hasCached: (cached) => Boolean(cached),
    applyCached: (cached) => events.push(["cached", cached]),
    loadFresh: async () => "fresh",
    applyFresh: (res, { hasCache }) => events.push(["fresh", res, hasCache]),
    onFreshError: (err, { hasCache, setError }) => {
      if (!hasCache) setError(String(err.message || err));
    },
    ...overrides,
  };
  return { events, options };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("parallel guarded: cache shows, updating on, fresh settles both off", async () => {
  const { events, options } = harness();
  runCacheFirst(options);
  await flush();
  assert.deepEqual(events, [
    ["loading", true], ["error", null],
    ["cached", "cached"], ["loading", false], ["updating", true],
    ["fresh", "fresh", true], ["loading", false], ["updating", false],
  ]);
});

test("parallel guarded: fresh failure without cache surfaces the error", async () => {
  const { events, options } = harness({
    loadCached: async () => null,
    loadFresh: async () => { throw new Error("boom"); },
  });
  runCacheFirst(options);
  await flush();
  assert.deepEqual(events, [
    ["loading", true], ["error", null],
    ["error", "boom"], ["loading", false], ["updating", false],
  ]);
});

test("parallel guarded: fresh failure with cache keeps stale data, no error", async () => {
  const { events, options } = harness({
    loadFresh: async () => { throw new Error("boom"); },
  });
  runCacheFirst(options);
  await flush();
  assert.equal(events.filter(([kind]) => kind === "error").length, 1); // only the reset
  assert.deepEqual(events.at(-2), ["loading", false]);
  assert.deepEqual(events.at(-1), ["updating", false]);
});

test("parallel guarded: cancel suppresses late cache and fresh handlers", async () => {
  let resolveCached; let resolveFresh;
  const { events, options } = harness({
    loadCached: () => new Promise((resolve) => { resolveCached = resolve; }),
    loadFresh: () => new Promise((resolve) => { resolveFresh = resolve; }),
  });
  const { cancel } = runCacheFirst(options);
  cancel();
  resolveCached("cached");
  resolveFresh("fresh");
  await flush();
  assert.deepEqual(events, [["loading", true], ["error", null]]);
});

test("settleInFinally: applyFresh throwing routes to onFreshError and settles", async () => {
  const { events, options } = harness({
    settleInFinally: true,
    loadCached: async () => null,
    loadFresh: async () => null,
    applyFresh: (res) => { void res.status; },
  });
  runCacheFirst(options);
  await flush();
  assert.ok(events.some(([kind, v]) => kind === "error" && String(v).includes("status")));
  assert.deepEqual(events.at(-2), ["loading", false]);
  assert.deepEqual(events.at(-1), ["updating", false]);
});

test("sequential unguarded: cache is awaited before the fetch starts", async () => {
  const order = [];
  const { events, options } = harness({
    sequential: true,
    guarded: false,
    settleInFinally: true,
    resetError: "",
    loadCached: async () => { order.push("cache"); return { status: "SUCCESS" }; },
    hasCached: (cached) => Boolean(cached && cached.status === "SUCCESS"),
    loadFresh: async () => { order.push("fresh"); return { status: "ERROR", message: "nope" }; },
    applyFresh: (response) => {
      if (response.status !== "SUCCESS") throw new Error(response.message);
    },
  });
  await runCacheFirst(options).promise;
  assert.deepEqual(order, ["cache", "fresh"]);
  // Error thrown by applyFresh is suppressed because cache was shown.
  assert.equal(events.filter(([kind]) => kind === "error").length, 1);
  assert.deepEqual(events.at(-1), ["updating", false]);
});

test("sequential unguarded: cache failure is swallowed, fresh still runs", async () => {
  const { events, options } = harness({
    sequential: true,
    guarded: false,
    settleInFinally: true,
    resetError: "",
    loadCached: async () => { throw new Error("cache down"); },
    loadFresh: async () => { throw new Error("fresh down"); },
  });
  await runCacheFirst(options).promise;
  assert.ok(events.some(([kind, v]) => kind === "error" && v === "fresh down"));
  assert.deepEqual(events.at(-2), ["loading", false]);
});
