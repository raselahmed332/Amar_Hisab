"use strict";

// Regression tests for V2 audit fixes: durable transaction idempotency,
// recoverable wallet provisioning, complete Master + per-wallet backup/restore,
// DB-only dynamic categories, and cross-wallet history/currency checks.

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createV2Context,
  seedAdminCurrencyTypes,
  seedV2LegacyContext,
  registerWallet,
  addAccountRow,
  walletSheet,
  addUser,
} = require("./v2-fixture.js");

function txPayload(overrides = {}) {
  return Object.assign({
    type: "Income",
    walletId: "W001",
    currency: "BDT",
    account: "Cash",
    sourceCategory: "Salary",
    description: "Monthly income",
    amount: 100,
    date: "2026-03-01",
    user: "admin",
    clientId: "req-1",
  }, overrides);
}

test("durable RequestJournal idempotency: failed validation does not poison the request id", () => {
  const ctx = seedV2LegacyContext();
  const bad = ctx.addTransaction(txPayload({ amount: "not-a-number" }));
  assert.equal(bad.status, "ERROR");
  assert.equal(bad.code, "INVALID_AMOUNT");
  assert.equal(ctx.getRequestJournalSheet_().getLastRow(), 1);
  assert.equal(walletSheet(ctx, "W001", "Transactions").getLastRow(), 1);

  const ok = ctx.addTransaction(txPayload());
  assert.equal(ok.status, "SUCCESS");
  assert.equal(ctx.getRequestJournalSheet_().getLastRow(), 2);
  assert.equal(walletSheet(ctx, "W001", "Transactions").getLastRow(), 2);

  // Clear the script-cache hint: the durable Master journal must still prove replay.
  ctx.CacheService.getScriptCache().removeAll();
  const replay = ctx.addTransaction(txPayload());
  assert.equal(replay.status, "SUCCESS");
  assert.match(replay.message, /আগেই/);
  assert.equal(walletSheet(ctx, "W001", "Transactions").getLastRow(), 2);

  const changed = ctx.addTransaction(txPayload({ amount: 250 }));
  assert.equal(changed.status, "ERROR");
  assert.equal(changed.code, "DUPLICATE_REQUEST");
  assert.equal(walletSheet(ctx, "W001", "Transactions").getLastRow(), 2);
});

test("a failed wallet ledger write is never reported as success and remains safely retryable", () => {
  const ctx = seedV2LegacyContext();
  const sheet = walletSheet(ctx, "W001", "Transactions");
  const originalAppend = sheet.appendRow;
  let failNext = true;
  sheet.appendRow = function (row) {
    if (failNext) {
      failNext = false;
      throw new Error("simulated sheet write failure");
    }
    return originalAppend.call(this, row);
  };

  const failed = ctx.addTransaction(txPayload({ clientId: "req-write-fail" }));
  assert.equal(failed.status, "ERROR");
  assert.equal(failed.code, "WRITE_FAILED");
  assert.equal(ctx.getRequestJournalSheet_().getLastRow(), 1);
  assert.equal(sheet.getLastRow(), 1);

  const retry = ctx.addTransaction(txPayload({ clientId: "req-write-fail" }));
  assert.equal(retry.status, "SUCCESS");
  assert.equal(sheet.getLastRow(), 2);
  assert.equal(ctx.getRequestJournalSheet_().getLastRow(), 2);
});

test("same request id executed twice in the same lock scope writes exactly one ledger row", () => {
  const ctx = seedV2LegacyContext();
  const payload = txPayload({ clientId: "req-concurrent" });
  // doPost holds the router-level lock; addTransaction must not double-acquire it.
  ctx.LockService.getScriptLock = () => ({
    hasLock: () => true,
    tryLock: () => { throw new Error("must not re-acquire an already held lock"); },
    waitLock: () => { throw new Error("must not re-acquire an already held lock"); },
    releaseLock: () => { throw new Error("must not release the router's lock"); },
  });

  const first = ctx.addTransaction(payload);
  const second = ctx.addTransaction(payload);
  assert.equal(first.status, "SUCCESS");
  assert.equal(second.status, "SUCCESS");
  assert.equal(walletSheet(ctx, "W001", "Transactions").getLastRow(), 2);
  assert.equal(ctx.getRequestJournalSheet_().getLastRow(), 2);
});

test("recoverable wallet provisioning resumes a Failed wallet without duplicating accounts", () => {
  const ctx = createV2Context();
  seedAdminCurrencyTypes(ctx);
  const w = registerWallet(ctx, { walletId: "W003", status: "Failed", initialize: true });
  const ts = "01-Jan-2026 00:00";
  addAccountRow(ctx, "W003", ["FA-W003-1", "W003", "AT-CASH", "Reserve", "BDT", 50, "Active", ts, ts]);
  assert.equal(ctx.getWalletById_("W003").Status, "Failed");

  const denied = ctx.retryWalletProvisioning("W003", "mallu", []);
  assert.equal(denied.status, "ERROR");

  const recovered = ctx.retryWalletProvisioning("W003", "admin", [
    { name: "Reserve", accountTypeId: "AT-CASH", openingBalance: 50 },
    { name: "Secondary", accountTypeId: "AT-BANK", openingBalance: 25 },
  ]);
  assert.equal(recovered.status, "SUCCESS");
  assert.equal(ctx.getWalletById_("W003").Status, "Active");
  assert.equal(recovered.walletId, "W003");
  const rows = walletSheet(ctx, "W003", "Accounts")._rows();
  assert.equal(rows.length, 3); // header + 2 distinct accounts
  assert.deepEqual(rows.slice(1).map((r) => r[3]), ["Reserve", "Secondary"]);
  assert.equal(rows[2][5], 25);
  assert.ok(ctx.getProvisioningLogSheet_().getLastRow() >= 2);

  const again = ctx.retryWalletProvisioning("W003", "admin", []);
  assert.equal(again.status, "ERROR");
  assert.match(again.message, /already Active/);
});

test("wallet provisioning refuses to activate a Failed wallet with zero accounts", () => {
  const ctx = createV2Context();
  seedAdminCurrencyTypes(ctx);
  registerWallet(ctx, { walletId: "W004", status: "Failed", initialize: true });
  const failed = ctx.retryWalletProvisioning("W004", "admin", []);
  assert.equal(failed.status, "ERROR");
  assert.equal(failed.code, "WALLET_RECOVERY_REQUIRED");
  assert.equal(ctx.getWalletById_("W004").Status, "Failed");
});

test("categories are DB-driven with no hardcoded defaults, including an empty registry", () => {
  const ctx = seedV2LegacyContext();
  assert.equal(ctx.getCategories("admin").status, "SUCCESS");
  assert.equal(ctx.getCategories("admin").categories.length, 0);

  const added = ctx.addCategory("Travel Advance", "Expense", "admin");
  assert.equal(added.status, "SUCCESS");
  const categories = ctx.getCategories("admin").categories;
  assert.equal(categories.length, 1);
  assert.equal(categories[0].Name, "Travel Advance");
  assert.equal(categories[0].Type, "Expense");

  const tx = ctx.addTransaction(txPayload({
    type: "Expense",
    sourceCategory: "Travel Advance",
    amount: 20,
    account: "Cash",
    clientId: "req-category",
  }));
  assert.equal(tx.status, "SUCCESS");
  assert.equal(tx.transaction.SourceCategory, "Travel Advance");

  ctx.getCategoriesSheet_().clear();
  assert.equal(ctx.getCategories("admin").categories.length, 0);
});

test("full Admin backup captures Master + every wallet spreadsheet, including RequestJournal and archived wallets", () => {
  const ctx = seedV2LegacyContext();
  const w3 = registerWallet(ctx, { walletId: "W003", name: "Archive", currency: "BDT" });
  addAccountRow(ctx, "W003", ["Vault", "W003", "AT-CASH", "Vault", "BDT", 10, "Active", "01-Jan-2026 00:00", "01-Jan-2026 00:00"]);
  const tx = ctx.addTransaction(txPayload({ clientId: "journal-check", walletId: "W003", account: "Vault" }));
  assert.equal(tx.status, "SUCCESS");
  assert.equal(ctx.updateWallet("W003", null, "Archived", "admin").status, "SUCCESS");

  const backup = ctx.getBackupData("admin");
  assert.equal(backup.status, "SUCCESS");
  assert.equal(backup.version, "2.0-v2");
  assert.equal(backup.model, "master+per-wallet");
  assert.equal(backup.backupType, "complete-master-and-wallets");
  assert.equal(backup.missingWalletSpreadsheets.length, 0);
  assert.deepEqual(backup.scopeWalletIds.slice().sort(), ["W001", "W002", "W003"]);

  const masterSheets = backup.masterBackup.sheets;
  for (const name of ["Users", "WalletRegistry", "WalletAccess", "Currencies", "AccountTypes",
    "Categories", "AuditLog", "ProvisioningLog", "RequestJournal"]) {
    assert.ok(masterSheets[name], "master sheet missing: " + name);
  }
  assert.ok(masterSheets.RequestJournal.rows.some((r) => String(r[0]) === "journal-check"));

  for (const wid of ["W001", "W002", "W003"]) {
    const snap = backup.walletSpreadsheetSnapshots[wid];
    assert.equal(snap._spreadsheetId, ctx.getWalletById_(wid).SpreadsheetID);
    for (const name of ["Transactions", "Accounts", "Loans", "TransferLedger", "WalletSettings"]) {
      assert.ok(snap[name], `wallet ${wid} missing snapshot: ${name}`);
    }
  }
  assert.equal(backup.walletSpreadsheetSnapshots.W003.Transactions.rows.length, 1);
  assert.equal(backup.walletSpreadsheetSnapshots.W003.Transactions.rows[0][0], "journal-check");
  void w3;
});

test("V2 Admin restore covers archived wallet and restores Master + active wallet data with lockout protection", () => {
  const ctx = seedV2LegacyContext();
  registerWallet(ctx, { walletId: "W003", name: "Archive", currency: "BDT" });
  addAccountRow(ctx, "W003", ["Vault", "W003", "AT-CASH", "Vault", "BDT", 10, "Active", "01-Jan-2026 00:00", "01-Jan-2026 00:00"]);
  const tx = ctx.addTransaction(txPayload({ clientId: "keep-me", walletId: "W003", account: "Vault" }));
  assert.equal(tx.status, "SUCCESS");
  assert.equal(ctx.updateWallet("W003", null, "Archived", "admin").status, "SUCCESS");
  ctx.getCategoriesSheet_().appendRow(["cat-1", "Original", "Income", "Active", "01-Jan-2026 00:00"]);
  const backup = ctx.getBackupData("admin");

  // Mutate live data before restoring.
  walletSheet(ctx, "W003", "Transactions").clear();
  assert.equal(ctx.addCategory("Temporary", "Expense", "admin").status, "SUCCESS");
  assert.equal(ctx.getCategories("admin").categories.length, 2);

  // V4: Admin restore covers Archived wallets (complete backup/restore);
  // the wallet remains Archived and its cleared ledger is restored.
  const archived = ctx.importBackup({ ...backup, restoreMaster: true }, "admin");
  assert.equal(archived.status, "SUCCESS", archived.message);
  assert.equal(ctx.getWalletById_("W003").Status, "Archived");
  assert.ok(walletSheet(ctx, "W003", "Transactions").getLastRow() >= 2);
  // Master restore rewound categories; re-add the temporary one for below.
  assert.equal(ctx.addCategory("Temporary", "Expense", "admin").status, "SUCCESS");

  // Lockout guard: a master backup without the acting active Admin is refused.
  const lockout = JSON.parse(JSON.stringify(backup));
  lockout.restoreMaster = true;
  lockout.scopeWalletIds = ["W001", "W002"];
  lockout.transactions = lockout.transactions.filter((t) => ["W001", "W002"].includes(String(t.WalletID)));
  lockout.financialAccounts = lockout.financialAccounts.filter((a) => ["W001", "W002"].includes(String(a.WalletID)));
  lockout.masterBackup.sheets.Users.rows = lockout.masterBackup.sheets.Users.rows.filter(
    (r) => String(r[0]).toLowerCase() !== "admin",
  );
  const denied = ctx.importBackup(lockout, "admin");
  assert.equal(denied.status, "ERROR");
  assert.equal(denied.code, "MASTER_RESTORE_LOCKOUT");

  // Successful master + active-wallet restore rewinds the added category.
  const scoped = {
    ...backup,
    restoreMaster: true,
    scopeWalletIds: ["W001", "W002"],
    transactions: backup.transactions.filter((t) => ["W001", "W002"].includes(String(t.WalletID))),
    financialAccounts: backup.financialAccounts.filter((a) => ["W001", "W002"].includes(String(a.WalletID))),
  };
  const restored = ctx.importBackup(scoped, "admin");
  assert.equal(restored.status, "SUCCESS");
  assert.deepEqual(ctx.getCategories("admin").categories.map((c) => c.Name), ["Original"]);
  assert.equal(ctx.getRequestJournalSheet_()._rows().length, backup.masterBackup.sheets.RequestJournal.rows.length + 1);
});

test("cross-wallet history and currency-in-use checks scan every wallet spreadsheet", () => {
  const ctx = seedV2LegacyContext();
  addUser(ctx, "shared", "User", ["W001", "W002"], JSON.stringify(["ADD_INCOME"]));
  assert.equal(ctx.addTransaction(txPayload({ clientId: "w1-tx", walletId: "W001", account: "Cash", user: "shared" })).status, "SUCCESS");
  assert.equal(ctx.addTransaction(txPayload({ clientId: "w2-tx", walletId: "W002", account: "Cash", user: "shared" })).status, "SUCCESS");

  const history = ctx.userFinancialHistory_("shared");
  assert.equal(history.transactions, 2, "both wallet spreadsheets must be included in user financial history");
  assert.equal(ctx.deleteUser("shared", "admin").code, "VALIDATION_ERROR");

  assert.equal(ctx.addCurrency({ code: "USD", symbol: "$", decimals: 2, loanEnabled: true }, "admin").status, "SUCCESS");
  assert.equal(ctx.currencyInUse_("BDT"), true);
  assert.equal(ctx.currencyInUse_("USD"), false);
  assert.equal(ctx.addCurrency({ code: "EUR", symbol: "€", decimals: 2, loanEnabled: true }, "admin").status, "SUCCESS");
  registerWallet(ctx, { walletId: "W005", name: "Euro", currency: "EUR" });
  assert.equal(ctx.currencyInUse_("EUR"), true);
});
