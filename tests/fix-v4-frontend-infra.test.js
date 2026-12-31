import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (typeof globalThis.localStorage === "undefined") {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => readFileSync(join(root, ...parts), "utf8");

const offline = await import("../src/utils/offlineDb.js");
const { getApiConfig, setApiUrl, sendApiRequest } = await import("../src/api.js");
const { walletFlag } = await import("../src/utils/currencyPresentation.js");

const ALL_STORES = ["meta", "auth", "wallets", "transactions", "syncQueue", "settings", "snapshots", "crypto"];
async function resetOffline() {
  offline.clearOfflineCrypto();
  for (const store of ALL_STORES) await offline.clearStoreEntries(store);
  offline.clearOfflineCrypto();
}

// --- 5A: Node 24 consistency -------------------------------------------------

test("Node 24 is consistent across engines, .nvmrc, CI and html2canvas-pro", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.engines.node, ">=24.0.0");
  assert.equal(read(".nvmrc").trim(), "24");
  assert.match(read(".github", "workflows", "deploy.yml"), /node-version:\s*24/);
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(lock.packages[""].engines.node, ">=24.0.0");
  assert.equal(
    lock.packages["node_modules/html2canvas-pro"].engines.node,
    ">=24.0.0",
    "html2canvas-pro 2.5.2 requires Node >=24, which is why 22 was incompatible",
  );
});

// --- 5H: dynamic currency presentation ---------------------------------------

test("no hardcoded currency flag map remains; presentation is dynamic", () => {
  for (const file of [["src", "components", "WalletCard.jsx"], ["src", "components", "TransactionEntryForm.jsx"]]) {
    const src = read(...file);
    assert.doesNotMatch(src, /CURRENCY_FLAGS/);
    assert.doesNotMatch(src, /SAR:\s*"/, "no hardcoded currency map");
  }
  // Unknown/new currency: renders its code, never breaks.
  assert.equal(walletFlag("XYZ"), "XYZ");
  assert.equal(walletFlag(""), "¤");
  // Backend-configured metadata wins without any source edit.
  assert.equal(walletFlag("XYZ", { flag: "🏳️", symbol: "X" }), "🏳️");
  assert.equal(walletFlag("XYZ", { symbol: "X$" }), "X$");
});

// --- 6F: API config, no silent fallback --------------------------------------

test("API config reports its source and never falls back silently", async () => {
  globalThis.localStorage.clear();
  assert.deepEqual(getApiConfig(), { url: "", source: "none", valid: false, appsScript: false });
  await assert.rejects(() => sendApiRequest("getInitialData", ["casey"]), /not configured/);

  const endpoint = "https://script.google.com/macros/s/V4_DEMO/exec";
  setApiUrl(endpoint);
  assert.deepEqual(getApiConfig(), { url: endpoint, source: "localStorage", valid: true, appsScript: true });

  // An invalid stored value fails closed naming its source; it is not
  // silently replaced by another endpoint.
  globalThis.localStorage.setItem("hisab_api_url", "http://evil.test/exec");
  assert.equal(getApiConfig().valid, false);
  await assert.rejects(() => sendApiRequest("getInitialData", ["casey"]), /localStorage 'hisab_api_url' is invalid/);
  globalThis.localStorage.clear();
});

// --- 6H: no Cash/Bank fallback ------------------------------------------------

test("no automatic Cash/Bank account fallback in owned files", () => {
  const files = [
    ["src", "App.jsx"],
    ["src", "components", "WalletCard.jsx"],
    ["src", "pages", "TransactionsView.jsx"],
    ["src", "utils", "transactionBalance.js"],
    ["src", "utils", "offlineTransactions.js"],
  ];
  for (const file of files) {
    const src = read(...file);
    assert.doesNotMatch(src, /\|\|\s*"(Cash|Bank)"/, `${file.join("/")} invents an account`);
    assert.doesNotMatch(src, /cashBalance|bankBalance/, `${file.join("/")} has legacy cash/bank balances`);
  }
});

// --- 5B/5E: logout preserves unsynced work, PIN-gated per user ----------------

test("logout preserves unsynced queue; only explicit discard deletes it", async () => {
  await resetOffline();
  await offline.storeOfflineCredential("casey", "pin12345");
  await offline.enqueueSyncOp("addTransaction", { amount: 10, username: "casey" }, { id: "keep-1", actor: "casey" });
  assert.deepEqual(await offline.countUnsyncedSyncOps("casey"), { pending: 1, failed: 0, total: 1 });

  // Default + forced logout: preserved.
  await offline.clearUserOfflineData("casey");
  assert.equal((await offline.getPendingSyncOps("casey")).length, 1);

  // Clean-logout session clearing must not orphan preserved work.
  await offline.clearUserOfflineData("casey", { clearSessionData: true });
  assert.equal((await offline.getPendingSyncOps("casey")).length, 1);
  assert.equal(await offline.validateOfflineCredential("casey", "pin12345"), true);

  // Explicit discard: deleted, credential/session cleared.
  await offline.clearUserOfflineData("casey", { discardQueue: true });
  assert.equal((await offline.getPendingSyncOps("casey")).length, 0);
  assert.equal(await offline.validateOfflineCredential("casey", "pin12345"), false);
});

test("preserved queue is PIN-gated and invisible to another user", async () => {
  await resetOffline();
  await offline.storeOfflineCredential("casey", "pin12345");
  await offline.enqueueSyncOp("addTransaction", { amount: 77, username: "casey" }, { id: "sealed-1", actor: "casey" });
  await offline.clearUserOfflineData("casey"); // keep-encrypted logout

  // After logout, device key alone cannot read it.
  offline.clearOfflineCrypto();
  await offline.ensureOfflineCryptoKey();
  assert.equal((await offline.getPendingSyncOps("casey")).length, 0);
  assert.equal(offline.isOfflinePinKeyLoaded("casey"), false);

  // Another user logging in cannot see/count/replay it, and their logout
  // (even explicit discard) cannot delete it.
  await offline.storeOfflineCredential("other", "pin99999");
  assert.equal((await offline.getPendingSyncOps("other")).length, 0);
  assert.equal((await offline.countUnsyncedSyncOps("other")).total, 0);
  await offline.clearUserOfflineData("other", { discardQueue: true });

  // Owner returns with their PIN: work is back, exactly once.
  offline.clearOfflineCrypto();
  await offline.initializeOfflineCrypto("casey", "pin12345");
  assert.equal(offline.isOfflinePinKeyLoaded("casey"), true);
  const pending = await offline.getPendingSyncOps("casey");
  assert.deepEqual(pending.map((e) => e.id), ["sealed-1"]);
  assert.equal((await offline.countUnsyncedSyncOps("casey")).total, 1);
});

test("credential refresh keeps the same per-user key; PIN change re-wraps it", async () => {
  await resetOffline();
  await offline.storeOfflineCredential("casey", "pin12345");
  await offline.enqueueSyncOp("addTransaction", { amount: 5, username: "casey" }, { id: "stable-1", actor: "casey" });

  // Next online login refreshes the credential: queue stays readable.
  await offline.storeOfflineCredential("casey", "pin12345");
  offline.clearOfflineCrypto();
  await offline.initializeOfflineCrypto("casey", "pin12345");
  assert.deepEqual((await offline.getPendingSyncOps("casey")).map((e) => e.id), ["stable-1"]);

  // PIN change re-wraps the same key: new PIN reads it, old PIN does not.
  assert.equal(await offline.rewrapOfflineCredential("casey", "pin12345", "newpin678"), true);
  offline.clearOfflineCrypto();
  await offline.initializeOfflineCrypto("casey", "pin12345");
  assert.equal((await offline.getPendingSyncOps("casey")).length, 0);
  offline.clearOfflineCrypto();
  await offline.initializeOfflineCrypto("casey", "newpin678");
  assert.deepEqual((await offline.getPendingSyncOps("casey")).map((e) => e.id), ["stable-1"]);
  assert.equal(await offline.rewrapOfflineCredential("casey", "wrong-old", "whatever1"), false);
});

test("legacy device-key queue migrates to the owner's PIN key on login", async () => {
  await resetOffline();
  await offline.ensureOfflineCryptoKey();
  // Written by an older build: device-key encrypted, actor-tagged.
  await offline.enqueueSyncOp("addTransaction", { amount: 3, username: "casey" }, { id: "legacy-1", actor: "casey" });
  await offline.enqueueSyncOp("addTransaction", { amount: 4, username: "other" }, { id: "legacy-2", actor: "other" });

  await offline.storeOfflineCredential("casey", "pin12345");
  await offline.migrateOfflineStoresToDeviceKey("casey");

  // Casey's entry is now PIN-gated; other's entry was not re-keyed/deleted.
  offline.clearOfflineCrypto();
  await offline.ensureOfflineCryptoKey();
  const deviceReadable = await offline.getPendingSyncOps();
  assert.deepEqual(deviceReadable.map((e) => e.id), ["legacy-2"]);
  await offline.initializeOfflineCrypto("casey", "pin12345");
  assert.deepEqual((await offline.getPendingSyncOps("casey")).map((e) => e.id), ["legacy-1"]);
});

test("logout dialog offers sync / keep encrypted / discard with count", () => {
  const app = read("src", "App.jsx");
  assert.match(app, /countUnsyncedSyncOps/);
  assert.match(app, /এখনই সিঙ্ক করে লগআউট/);
  assert.match(app, /ডিভাইসে এনক্রিপ্ট করে রেখে লগআউট/);
  assert.match(app, /পরিবর্তন মুছে ফেলে লগআউট/);
  assert.match(app, /discardQueue: true/);
  // Forced logout paths preserve by default (no discard flag).
  assert.doesNotMatch(app, /forceLogout\(\{ discardQueue/);
});
