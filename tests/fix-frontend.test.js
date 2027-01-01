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

const { amountToCents, amountToCentsOrZero } = await import("../src/utils/money.js");
const { transactionBalanceDelta, transactionBalanceDeltaCents, calculateBalancesAfterTransactions } =
  await import("../src/utils/transactionBalance.js");
const {
  MIN_PIN_LENGTH,
  normalizePinInput,
  normalizeExistingPinInput,
  api,
} = await import("../src/api.js");
const { validatePinChange } = await import("../src/utils/pin.js");
const { encryptBackup, decryptBackup, isEncryptedBackup } =
  await import("../src/utils/backupCrypto.js");
const offline = await import("../src/utils/offlineDb.js");
const { SETTINGS_PAGE_PERMISSIONS } = await import("../src/utils/permissions.js");

test("amountToCents is strict like the backend (invalid counts as 0)", () => {
  assert.equal(amountToCents("1,000"), null);
  assert.equal(amountToCents("1e3"), null);
  assert.equal(amountToCents("1.0005"), null);
  assert.equal(amountToCents("1.005", 2), null, "BDT precision rejects 3rd decimal");
  assert.equal(amountToCents("1.005", 3), 1005, "KWD precision accepts it");
  assert.equal(amountToCents(1.0005), null);
  assert.equal(amountToCents("abc"), null);
  assert.equal(amountToCents(NaN), null);
  assert.equal(amountToCents("10.50"), 10500);
  assert.equal(amountToCents(0.29), 290);
  assert.equal(amountToCents("-2.5"), -2500);
  assert.equal(amountToCentsOrZero("1,000"), 0);
});

test("balances accumulate in cents without float drift", () => {
  assert.equal(transactionBalanceDeltaCents({ Type: "Income", Amount: "0.10" }), 100);
  assert.equal(transactionBalanceDelta({ Type: "Expense", Amount: "1,000" }), 0);
  const txns = [
    { ID: "1", WalletID: "W1", Account: "A1", Type: "Income", Amount: "0.10", Date: "2026-01-01" },
    { ID: "2", WalletID: "W1", Account: "A1", Type: "Income", Amount: "0.20", Date: "2026-01-02" },
    { ID: "3", WalletID: "W1", Account: "A1", Type: "Income", Amount: "1,000", Date: "2026-01-03" },
  ];
  const balances = calculateBalancesAfterTransactions(
    txns, [{ WalletID: "W1" }], [{ WalletID: "W1", AccountID: "A1", OpeningBalance: "0" }],
  );
  assert.equal(balances.get(txns[1]), 0.3);
  assert.equal(balances.get(txns[2]), 0.3, "invalid amount must not move the balance");
});

test("new PIN minimum is 6, existing PINs still accepted", () => {
  assert.equal(MIN_PIN_LENGTH, 6);
  assert.equal(normalizePinInput("12345"), null);
  assert.equal(normalizePinInput("123456"), "123456");
  assert.equal(normalizeExistingPinInput("1234"), "1234");
  const ok = validatePinChange({ currentPin: "1234", newPin: "newpin6", confirmPin: "newpin6" });
  assert.equal(ok.ok, true);
  assert.equal(ok.currentPin, "1234");
  const bad = validatePinChange({ currentPin: "1234", newPin: "12345", confirmPin: "12345" });
  assert.equal(bad.ok, false);
});

test("dead api wrappers removed, retryWalletProvisioning present", () => {
  assert.equal(api.getTransactions, undefined);
  assert.equal(api.getWallets, undefined);
  assert.equal(api.changeUserRole, undefined);
  assert.equal(typeof api.retryWalletProvisioning, "function");
  assert.equal(typeof api.updateSavingsPlan, "function");
  assert.equal(typeof api.deleteSavingsPlan, "function");
});

test("encrypted backup round-trips and rejects wrong passphrase", async () => {
  const backup = { version: "2.0-v2", model: "master+per-wallet", transactions: [{ ID: "SECRET-TXN-MARKER-12345", Amount: 5 }] };
  const envelope = await encryptBackup(backup, "correct horse battery");
  assert.equal(isEncryptedBackup(envelope), true);
  assert.ok(!JSON.stringify(envelope).includes("SECRET-TXN-MARKER"), "ciphertext must not leak plaintext");
  assert.deepEqual(await decryptBackup(envelope, "correct horse battery"), backup);
  await assert.rejects(() => decryptBackup(envelope, "wrong passphrase"));
  await assert.rejects(() => encryptBackup(backup, "short"));
  assert.equal(isEncryptedBackup(backup), false);
});

test("offline writes never persist sensitive plaintext; logout preserves unsynced work", async () => {
  for (const store of offline.STORE_NAMES) await offline.clearStoreEntries(store);
  offline.clearOfflineCrypto();
  // Even with no key loaded, enqueue/snapshot must encrypt (auto-load key),
  // never store readable records.
  await offline.enqueueSyncOp("addTransaction", { amount: 42, username: "casey" }, { id: "fix-op-1", actor: "casey" });
  await offline.saveOfflineDataSnapshot("casey", { transactions: [{ ID: "SECRET1" }] });
  await offline.saveApiCache("casey", "getReport", ["casey"], { status: "SUCCESS", secret: "SECRET2" });
  offline.clearOfflineCrypto();
  const queueRaw = await offline.listStoreEntries("syncQueue");
  const snapRaw = await offline.listStoreEntries("snapshots");
  assert.ok(queueRaw.every((v) => v === null), "queue must be unreadable without key");
  assert.ok(snapRaw.every((v) => v === null), "snapshots/cache must be unreadable without key");

  await offline.ensureOfflineCryptoKey();
  assert.equal((await offline.getPendingSyncOps()).length, 1);
  // V4: logout never silently deletes unsynced work — queue, snapshot and
  // cache are preserved encrypted for the owner. Only explicit discard
  // (clearUserOfflineData with discardQueue) deletes queued ops.
  await offline.clearUserOfflineData("casey");
  assert.equal((await offline.getPendingSyncOps()).length, 1, "logout preserves queued ops");
  assert.ok(await offline.loadOfflineDataSnapshot("casey"), "logout preserves snapshot with pending work");
  await offline.clearUserOfflineData("casey", { discardQueue: true });
  assert.equal((await offline.getPendingSyncOps()).length, 0, "explicit discard deletes queued ops");
  assert.equal(await offline.loadOfflineDataSnapshot("casey"), null, "discard clears snapshot");
  assert.equal(await offline.loadApiCache("casey", "getReport", ["casey"]), null, "discard clears api cache");
});

test("settings/accounts UI uses only real permissions and correct arg order", () => {
  const settings = read("src", "pages", "SettingsView.jsx");
  assert.doesNotMatch(settings, /VIEW_WALLET_LIST|ADD_TRANSACTION|EDIT_TRANSACTION/);
  assert.match(settings, /api\.getFinancialAccounts\(currentUser\.username, wid\)/);
  assert.match(settings, /can\('ADD_WALLET'\)/);
  assert.match(settings, /maxLength=\{60\}/);
  assert.match(settings, /No settings available for your role/);
  const dashboard = read("src", "pages", "DashboardView.jsx");
  assert.match(dashboard, /SETTINGS_PAGE_PERMISSIONS/);
  assert.ok(SETTINGS_PAGE_PERMISSIONS.includes("BACKUP_RESTORE"));
});

test("wallet page: retry provisioning, no force-activate, error state", () => {
  const wallets = read("src", "pages", "WalletManagementView.jsx");
  assert.match(wallets, /retryWalletProvisioning/);
  assert.match(wallets, /isProvisioning/);
  assert.match(wallets, /ErrorState/);
  const reports = read("src", "pages", "ReportsView.jsx");
  assert.match(reports, /reportError/);
  assert.match(reports, /footerNet/);
  assert.doesNotMatch(reports, /Math\.round\(\(Number\(t\.Amount\)/);
});

test("savings plan edit/delete UI and locked payout with requestId", () => {
  const savings = read("src", "pages", "SavingsDetailsView.jsx");
  assert.match(savings, /updateSavingsPlan/);
  assert.match(savings, /deleteSavingsPlan/);
  assert.match(savings, /amount: String\(round\.CollectedAmount\)/);
  const payoutSubmit = savings.indexOf('amount: String(round.CollectedAmount)');
  assert.ok(payoutSubmit > 0);
  assert.match(savings.slice(payoutSubmit, payoutSubmit + 500), /requestId: createClientId\(\)/);
});

test("CSP, service worker cleanup and deploy test gate are in place", () => {
  assert.match(read("index.html"), /Content-Security-Policy/);
  assert.match(read("index.html"), /connect-src 'self' https:/);
  const sw = read("public", "sw.js");
  assert.match(sw, /amar-hisab-shell-v5/);
  assert.match(read("src", "main.jsx"), /storage\.persist/);
  const deploy = read(".github", "workflows", "deploy.yml");
  assert.match(deploy, /npm test/);
  assert.match(deploy, /backend\/tests/);
});
