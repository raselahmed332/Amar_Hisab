import test from "node:test";
import assert from "node:assert/strict";

import {
  saveApiCache,
  loadApiCache,
  pruneApiCache,
  clearApiCache,
  clearStoreEntries,
  clearOfflineCrypto,
  ensureOfflineCryptoKey,
  listStoreEntries,
} from "../src/utils/offlineDb.js";

async function reset() {
  if (globalThis.localStorage && typeof globalThis.localStorage.clear === "function") {
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem("hisab_api_url", "https://example.test/exec");
  }
  clearOfflineCrypto();
  for (const store of ["snapshots", "crypto", "meta", "auth", "settings"]) {
    await clearStoreEntries(store);
  }
  clearOfflineCrypto();
}

test("a cached read round-trips and is encrypted at rest", async () => {
  await reset();
  assert.equal(await ensureOfflineCryptoKey(), true);

  const payload = {
    status: "SUCCESS",
    transactions: [{ ID: "T1", Amount: 42, Note: "private" }],
  };
  await saveApiCache("casey", "getTransactions", ["casey", { walletId: "W1" }], payload);

  const loaded = await loadApiCache("casey", "getTransactions", ["casey", { walletId: "W1" }]);
  assert.ok(loaded);
  assert.deepEqual(loaded.data, payload);
  assert.ok(loaded.cachedAt);

  // Without the install key the stored value must not appear as plaintext.
  clearOfflineCrypto();
  assert.deepEqual(await listStoreEntries("snapshots"), [null]);

  // And it becomes readable again once the device key is loaded.
  assert.equal(await ensureOfflineCryptoKey(), true);
  assert.deepEqual(
    (await loadApiCache("casey", "getTransactions", ["casey", { walletId: "W1" }])).data,
    payload,
  );
});

test("the cache is keyed by user, action and every parameter", async () => {
  await reset();
  await ensureOfflineCryptoKey();
  const payload = { status: "SUCCESS", total: 10 };
  await saveApiCache("casey", "getReport", ["casey", "W1", "monthly", "2026-10"], payload);

  assert.ok(await loadApiCache("casey", "getReport", ["casey", "W1", "monthly", "2026-10"]));
  assert.equal(await loadApiCache("casey", "getReport", ["casey", "W2", "monthly", "2026-10"]), null);
  assert.equal(await loadApiCache("casey", "getReport", ["casey", "W1", "yearly", "2026"]), null);
  assert.equal(await loadApiCache("other", "getReport", ["casey", "W1", "monthly", "2026-10"]), null);
  assert.equal(await loadApiCache("casey", "getLoans", ["casey", "W1", "monthly", "2026-10"]), null);
});

test("object parameters are keyed independently of key order", async () => {
  await reset();
  await ensureOfflineCryptoKey();
  await saveApiCache(
    "casey",
    "getLoans",
    ["casey", "given", { limit: 10, status: "active" }],
    { status: "SUCCESS", loans: [{ id: "L1" }] },
  );

  const loaded = await loadApiCache(
    "casey",
    "getLoans",
    ["casey", "given", { status: "active", limit: 10 }],
  );
  assert.ok(loaded);
  assert.equal(loaded.data.loans[0].id, "L1");
});

test("expired entries are not served and can be pruned", async () => {
  await reset();
  await ensureOfflineCryptoKey();
  const now = Date.now();
  await saveApiCache("casey", "getShopLedgers", [null], { status: "SUCCESS", shops: [] }, now);

  assert.ok(await loadApiCache("casey", "getShopLedgers", [null], now + 1000));
  assert.equal(
    await loadApiCache("casey", "getShopLedgers", [null], now + 8 * 24 * 60 * 60 * 1000),
    null,
  );

  const removed = await pruneApiCache("casey", now + 8 * 24 * 60 * 60 * 1000);
  assert.equal(removed, 1);
  assert.deepEqual(await listStoreEntries("snapshots"), []);
});

test("clearApiCache removes one user's entries without touching another user's", async () => {
  await reset();
  await ensureOfflineCryptoKey();
  await saveApiCache("casey", "getLoans", ["casey", "given", {}], { status: "SUCCESS", loans: [] });
  await saveApiCache("robin", "getLoans", ["robin", "given", {}], { status: "SUCCESS", loans: [] });

  assert.equal(await clearApiCache("casey"), 1);
  assert.equal(await loadApiCache("casey", "getLoans", ["casey", "given", {}]), null);
  assert.ok(await loadApiCache("robin", "getLoans", ["robin", "given", {}]));

  assert.equal(await clearApiCache(), 1);
  assert.deepEqual(await listStoreEntries("snapshots"), []);
});

test("an error response is never cached as last-known-good data", async () => {
  await reset();
  await ensureOfflineCryptoKey();
  const saved = await saveApiCache("casey", "getReport", ["casey", "W1", "monthly", "2026-10"], {
    status: "ERROR",
    code: "PERMISSION_DENIED",
    message: "no",
  });
  assert.equal(saved, null);
  assert.equal(await loadApiCache("casey", "getReport", ["casey", "W1", "monthly", "2026-10"]), null);
});

// ------------------------------------------------------------
// api.js integration: a live read is cached, a transport failure falls back,
// and an explicit backend rejection never does.
// ------------------------------------------------------------
function installBrowserStubs() {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
  // V2: api.js requires configured backend URL.
  globalThis.localStorage.setItem("hisab_api_url", "https://example.test/exec");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { onLine: true },
  });
}

installBrowserStubs();
const { api, setApiCacheUser } = await import("../src/api.js");

test("a successful read is replayed from the encrypted cache when the network fails", async () => {
  await reset();
  await ensureOfflineCryptoKey();
  setApiCacheUser("casey");

  const live = { status: "SUCCESS", totals: [{ label: "Income", amount: 100 }] };
  globalThis.fetch = async () => ({ ok: true, json: async () => live });

  const first = await api.getReport("casey", "W1", "monthly", "2026-10");
  assert.deepEqual(first, live);

  globalThis.fetch = async () => {
    throw new TypeError("Failed to fetch");
  };
  const offline = await api.getReport("casey", "W1", "monthly", "2026-10");
  assert.deepEqual(offline.totals, live.totals);
  assert.equal(offline.offline, true);
  assert.ok(offline.cachedAt);
});

test("an explicit HTTP rejection is not replaced by cached data", async () => {
  await reset();
  await ensureOfflineCryptoKey();
  setApiCacheUser("casey");
  await saveApiCache("casey", "getReport", ["casey", "W1", "monthly", "2026-10"], {
    status: "SUCCESS",
    totals: [{ label: "Income", amount: 100 }],
  });

  globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({}) });
  await assert.rejects(
    () => api.getReport("casey", "W1", "monthly", "2026-10"),
    /403/,
  );
});

test("a dead session is never answered from the cache", async () => {
  await reset();
  await ensureOfflineCryptoKey();
  setApiCacheUser("casey");
  await saveApiCache("casey", "getReport", ["casey", "W1", "monthly", "2026-10"], {
    status: "SUCCESS",
    totals: [{ label: "Income", amount: 100 }],
  });

  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ status: "ERROR", code: "SESSION_EXPIRED", message: "expired" }),
  });
  await assert.rejects(
    () => api.getReport("casey", "W1", "monthly", "2026-10"),
    (error) => error.code === "SESSION_EXPIRED",
  );
  assert.equal(globalThis.localStorage.getItem("hisab_token"), null);
});

test("session-derived reads use the signed-in user's cache namespace", async () => {
  await reset();
  await ensureOfflineCryptoKey();
  setApiCacheUser("casey");

  const live = { status: "SUCCESS", ledgers: [{ ShopID: "S1", Name: "Store" }] };
  globalThis.fetch = async () => ({ ok: true, json: async () => live });
  await api.getShopLedgers();

  // A different user on the same device must not see casey's cached ledger.
  setApiCacheUser("robin");
  globalThis.fetch = async () => {
    throw new TypeError("Failed to fetch");
  };
  await assert.rejects(() => api.getShopLedgers(), /Failed to fetch/);

  setApiCacheUser("casey");
  const offline = await api.getShopLedgers();
  assert.equal(offline.offline, true);
  assert.deepEqual(offline.ledgers, live.ledgers);
  setApiCacheUser("");
});
