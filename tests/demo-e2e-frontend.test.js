// Demo-data end-to-end frontend check (no live backend, no real money).
//
// Scenario: demo user "demo" with SAR/BDT/JPY/KWD wallets queues income /
// expense / edit operations while offline, double-submits, logs out with
// unsynced work, returns, syncs against a fake server, and finally discards
// explicitly. Plus currency precision, wallet-switcher logic, entry
// validation and backend-action -> api.js wrapper parity.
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
const { queueOfflineMutation, flushSyncQueue, getQueuedMutations, canReplayQueuedOperation } =
  await import("../src/utils/syncEngine.js");
const { formatMoney, normalizeCurrencyMeta, amountInputProps } = await import("../src/utils/currency.js");
const { amountToCents, centsToAmount, moneyStep, moneyPlaceholder } = await import("../src/utils/money.js");
const { buildTransactionEntryPayload } = await import("../src/utils/transactionEntry.js");

const ALL_STORES = ["meta", "auth", "wallets", "transactions", "syncQueue", "settings", "snapshots", "crypto"];
async function resetOffline() {
  offline.clearOfflineCrypto();
  for (const store of ALL_STORES) await offline.clearStoreEntries(store);
  offline.clearOfflineCrypto();
  globalThis.localStorage.clear();
}

// Demo wallets, as the permitted list from the backend would look.
const DEMO_WALLETS = [
  { WalletID: "W-SAR", WalletName: "Saudi (demo)", Currency: "SAR" },
  { WalletID: "W-BDT", WalletName: "Bangladesh (demo)", Currency: "BDT" },
  { WalletID: "W-JPY", WalletName: "Japan (demo)", Currency: "JPY" },
  { WalletID: "W-KWD", WalletName: "Kuwait (demo)", Currency: "KWD" },
];

// --- Old UI shell (first uploaded zip) ---------------------------------------

test("demo: old UI dashboard lists all wallets, no switcher", () => {
  const app = read("src", "App.jsx");
  const dash = read("src", "pages", "DashboardView.jsx");
  assert.doesNotMatch(app, /WalletSwitcher|selectedWalletId/);
  assert.match(dash, /wallets\.map\(\(wallet, i\)/);
  assert.equal(DEMO_WALLETS.length, 4);
  for (const label of ["Home", "Txn", "Transfer", "Loan", "Savings", "Reports"]) {
    assert.match(app, new RegExp(`label="${label}"`), label);
  }
});

// --- Currency format / precision 0/2/3 ---------------------------------------

test("demo: currency formatting and parsing at 0/2/3 decimals", () => {
  assert.equal(formatMoney(123456, "JPY", { decimals: 0 }), "JPY 123,456");
  assert.equal(formatMoney(1234.5, "BDT", { decimals: 2 }), "BDT 1,234.50");
  assert.equal(formatMoney(1.2, "KWD", { decimals: 3 }), "KWD 1.200");
  assert.equal(formatMoney(0, "SAR"), "SAR 0.00");
  assert.equal(formatMoney(-50.25, "BDT", { decimals: 2 }), "BDT -50.25");

  // Milliunit parsing: exact per precision, excess precision rejected.
  assert.equal(amountToCents("500", 0), 500000);
  assert.equal(amountToCents("500.5", 0), null, "JPY must reject fractions");
  assert.equal(amountToCents("10.25", 2), 10250);
  assert.equal(amountToCents("10.255", 2), null, "BDT must reject 3dp");
  assert.equal(amountToCents("10.255", 3), 10255);
  assert.equal(amountToCents("1,000", 2), null);
  assert.equal(amountToCents("1e3", 2), null);
  assert.equal(amountToCents("abc", 2), null);
  assert.equal(centsToAmount(10255), 10.255);

  assert.equal(moneyStep(0), "1");
  assert.equal(moneyStep(2), "0.01");
  assert.equal(moneyStep(3), "0.001");
  assert.equal(moneyPlaceholder(0), "0");
  assert.equal(moneyPlaceholder(3), "0.000");
  assert.deepEqual(amountInputProps(""), { step: "any", placeholder: "0.00" });

  // Backend-configured metadata (incl. flag) passes through dynamically.
  const meta = normalizeCurrencyMeta({ code: "kwd", symbol: "د.ك", decimals: 3, flag: "🇰🇼", status: "Active" });
  assert.equal(meta.code, "KWD");
  assert.equal(meta.decimals, 3);
  assert.equal(meta.flag, "🇰🇼");
  // Invalid precision from a hand-edited row falls back to historical 2.
  assert.equal(normalizeCurrencyMeta({ code: "XXX", decimals: 7 }).decimals, 2);
});

// --- Entry validation / payload ----------------------------------------------

test("demo: income/expense entry payloads and validation guards", () => {
  const income = buildTransactionEntryPayload("income", {
    walletId: "W-SAR", currency: "SAR", account: "acc-bank", category: "Salary",
    whereVendor: "ignored", description: "Demo salary", amount: "5000",
    date: "2026-12-29", note: "", clientId: "demo-inc-1",
  });
  assert.equal(income.type, "Income");
  assert.equal("whereVendor" in income, false);
  assert.equal(income.clientId, "demo-inc-1");

  const expense = buildTransactionEntryPayload("expense", {
    walletId: "W-BDT", currency: "BDT", account: "acc-cash", category: "Food",
    whereVendor: "Demo bazaar", description: "Demo groceries", amount: "750.50",
    date: "2026-12-29", note: "demo", clientId: "demo-exp-1",
  });
  assert.equal(expense.type, "Expense");
  assert.equal(expense.whereVendor, "Demo bazaar");
  assert.throws(() => buildTransactionEntryPayload("transfer", {}), /Unknown transaction entry variant/);

  // Amount validity per wallet precision (what the backend will enforce).
  assert.notEqual(amountToCents(expense.amount, 2), null);
  assert.equal(amountToCents("750.505", 2), null);
  assert.equal(amountToCents("-5", 2), -5000, "parser allows sign; form/backend must reject <= 0");

  // Form-level guards present in source: wallet, account, category, amount > 0,
  // double-submit lock. (React form itself is not rendered in node tests.)
  const form = read("src", "components", "TransactionEntryForm.jsx");
  assert.match(form, /if \(!walletId\)/);
  assert.match(form, /if \(!account\)/);
  assert.match(form, /categoryNames\.includes\(category\)/);
  assert.match(form, /if \(isMissingOrNonPositiveAmount\(amount\)\) return toast\.error\(AMOUNT_TOAST_MESSAGE\)/);
  assert.match(form, /if \(submitting\) return;/);
});

// --- Offline queue: add, dedupe, preserve on logout, discard ----------------

test("demo: offline queue add + double-submit dedupe, distinct adds kept", async () => {
  await resetOffline();
  await offline.storeOfflineCredential("demo", "demo1234");

  const payload = {
    type: "Expense", walletId: "W-BDT", currency: "BDT", account: "acc-cash",
    sourceCategory: "Food", whereVendor: "Demo bazaar", description: "Demo groceries",
    amount: "750.50", date: "2026-12-29", note: "", clientId: "demo-exp-1", user: "demo",
  };
  const first = await queueOfflineMutation("addTransaction", payload, { username: "demo" });
  const again = await queueOfflineMutation("addTransaction", payload, { username: "demo" });
  assert.equal(again.deduped, true, "same clientId double-submit must dedupe");
  assert.equal((await getQueuedMutations("demo")).length, 1);
  assert.equal(first.clientId, "demo-exp-1");

  // A genuinely separate identical expense (new clientId) is NOT merged.
  await queueOfflineMutation("addTransaction", { ...payload, clientId: "demo-exp-2" }, { username: "demo" });
  assert.equal((await getQueuedMutations("demo")).length, 2);

  // Identical edit double-click dedupes even though requestIds are re-minted,
  // and the edit never reuses the record's own id as requestId.
  const edit = { id: "txn-9", walletId: "W-BDT", amount: "800", user: "demo" };
  const e1 = await queueOfflineMutation("updateTransaction", edit, { username: "demo" });
  const e2 = await queueOfflineMutation("updateTransaction", edit, { username: "demo" });
  assert.equal(e2.deduped, true);
  assert.notEqual(e1.requestId, "txn-9");
  assert.equal((await getQueuedMutations("demo")).length, 3);
  assert.deepEqual(await offline.countUnsyncedSyncOps("demo"), { pending: 3, failed: 0, total: 3 });
});

test("demo: logout preserves unsynced queue; explicit discard deletes it", async () => {
  await resetOffline();
  await offline.storeOfflineCredential("demo", "demo1234");
  await queueOfflineMutation("addTransaction",
    { type: "Income", walletId: "W-SAR", amount: "5000", clientId: "demo-inc-1", user: "demo" },
    { username: "demo" });

  // Default / forced logout: preserved, still counted for the owner.
  await offline.clearUserOfflineData("demo");
  assert.equal((await offline.countUnsyncedSyncOps("demo")).total, 1);

  // Another user cannot see or discard demo's preserved work.
  await offline.storeOfflineCredential("other", "other1234");
  assert.equal((await getQueuedMutations("other")).length, 0);
  await offline.clearUserOfflineData("other", { discardQueue: true });

  // Owner returns: work is back exactly once (other's discard did not touch
  // it; while "other" was logged in it was sealed/unreadable, count 0).
  offline.clearOfflineCrypto();
  await offline.initializeOfflineCrypto("demo", "demo1234");
  assert.equal((await offline.countUnsyncedSyncOps("demo")).total, 1);
  assert.equal((await getQueuedMutations("demo")).length, 1);

  // Explicit discard (user chose "মুছে ফেলে লগআউট"): gone.
  await offline.clearUserOfflineData("demo", { discardQueue: true });
  assert.equal((await offline.countUnsyncedSyncOps("demo")).total, 0);
  assert.equal((await getQueuedMutations("demo")).length, 0);
});

test("demo: sync flush against fake server; duplicate add = done, duplicate edit = failed", async () => {
  await resetOffline();
  await offline.storeOfflineCredential("demo", "demo1234");
  await queueOfflineMutation("addTransaction",
    { type: "Expense", walletId: "W-BDT", amount: "100", clientId: "demo-a", user: "demo" },
    { username: "demo" });
  await queueOfflineMutation("addTransaction",
    { type: "Expense", walletId: "W-BDT", amount: "200", clientId: "demo-b", user: "demo" },
    { username: "demo" });

  const seen = [];
  const results = await flushSyncQueue(async (operation, payload) => {
    seen.push(`${operation}:${payload.clientId}`);
    // Second op: server says it already landed (retry after timeout).
    if (payload.clientId === "demo-b") return { status: "ERROR", code: "DUPLICATE_REQUEST", message: "same request" };
    return { status: "SUCCESS" };
  }, { username: "demo", force: true });
  assert.deepEqual(seen, ["addTransaction:demo-a", "addTransaction:demo-b"]);
  assert.deepEqual(results.map((r) => r.status), ["done", "conflict"]);
  assert.equal((await offline.countUnsyncedSyncOps("demo")).total, 0, "both adds settled, queue drained");

  // Duplicate-rejected EDIT must stay visible as failed, never silently done.
  await queueOfflineMutation("updateTransaction",
    { id: "txn-1", walletId: "W-BDT", amount: "300", user: "demo" }, { username: "demo" });
  const editResults = await flushSyncQueue(
    async () => ({ status: "ERROR", code: "DUPLICATE_REQUEST", message: "same request" }),
    { username: "demo", force: true },
  );
  assert.equal(editResults[0].status, "conflict");
  assert.deepEqual(await offline.countUnsyncedSyncOps("demo"), { pending: 0, failed: 1, total: 1 });

  // Replay permission gate: unknown op and wrong actor are refused client-side.
  assert.equal(canReplayQueuedOperation("dropEverything", { username: "demo", role: "USER", permissions: [] }, {}), false);
  assert.equal(canReplayQueuedOperation("addTransaction",
    { username: "demo", role: "USER", permissions: ["ADD_EXPENSE"], walletAccess: ["W-BDT"] },
    { type: "Expense", walletId: "W-BDT", user: "someone-else" }), false);
  assert.equal(canReplayQueuedOperation("addTransaction",
    { username: "demo", role: "USER", permissions: ["ADD_EXPENSE"], walletAccess: ["W-BDT"] },
    { type: "Expense", walletId: "W-BDT", user: "demo" }), true);
});

// --- Backend action -> api.js wrapper parity ---------------------------------

test("demo: every backend router action has an api.js wrapper or documented exception", () => {
  const code = read("backend", "Code.gs");
  const block = code.match(/var ALLOWED_ACTIONS = \{([\s\S]*?)\n\};/);
  assert.ok(block, "ALLOWED_ACTIONS block found");
  const actions = [...block[1].matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
  const wrapped = new Set([...read("src", "api.js").matchAll(/callApi\("(\w+)"/g)].map((m) => m[1]));

  // Documented exceptions: superseded by getInitialData (returns wallets +
  // transactions in the bootstrap payload) and updateUser (handles role
  // change with CHANGE_USER_ROLE permission). No frontend code calls them.
  const EXCEPTIONS = ["getTransactions", "getWallets", "changeUserRole"];
  const missing = actions.filter((a) => !wrapped.has(a));
  assert.deepEqual(missing.sort(), [...EXCEPTIONS].sort(),
    `unwrapped backend actions changed: ${missing.join(", ")}`);
  const phantom = [...wrapped].filter((a) => !actions.includes(a));
  assert.deepEqual(phantom, [], `api.js wraps actions the backend does not expose: ${phantom.join(", ")}`);
  assert.equal(actions.length, 91);
  assert.equal(wrapped.size, 88);
});
