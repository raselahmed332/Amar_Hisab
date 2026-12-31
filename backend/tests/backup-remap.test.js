"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { seedV2LegacyContext, createV2Context, seedAdminCurrencyTypes, registerWallet, addAccountRow, addUser } = require("./v2-fixture.js");

function makeBackup() {
  const ctx = seedV2LegacyContext({ w1Bank: 5000 });
  ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Bank", amount: 1234, date: "2026-01-05", description: "demo" });
  const backup = ctx.getBackupData("admin");
  assert.equal(backup.status, "SUCCESS", backup.message);
  return JSON.parse(JSON.stringify(backup));
}
function freshTarget(backup) {
  const fresh = createV2Context();
  seedAdminCurrencyTypes(fresh);
  for (const w of backup.wallets) {
    registerWallet(fresh, { walletId: w.WalletID, name: w.WalletName || w.Name, currency: w.Currency, status: w.Status, spreadsheetId: "NEW-" + w.WalletID });
  }
  addAccountRow(fresh, "W001", ["Cash", "W001", "AT-CASH", "Cash", backup.wallets[0].Currency, 1000, "Active", "t", "t"]);
  addAccountRow(fresh, "W001", ["Bank", "W001", "AT-BANK", "Bank", backup.wallets[0].Currency, 5000, "Active", "t", "t"]);
  return fresh;
}

test("TARGET_MISMATCH without remap opt-in", () => {
  const backup = makeBackup();
  const fresh = freshTarget(backup);
  const res = fresh.importBackup(backup, "admin");
  assert.equal(res.status, "ERROR");
  assert.equal(res.code, "TARGET_MISMATCH");
});

test("Admin remap restores into new spreadsheet IDs by WalletID", () => {
  const backup = makeBackup();
  const fresh = freshTarget(backup);
  backup.allowSpreadsheetRemap = true;
  const res = fresh.importBackup(backup, "admin");
  assert.equal(res.status, "SUCCESS", res.message);
  assert.ok(res.remappedWalletIds.includes("W001"));
  assert.equal(fresh.getWalletById_("W001").SpreadsheetID, "NEW-W001");
  assert.equal(fresh.getAccountBalance_("W001", "Bank"), 6234);
});

test("Admin remap + master restore keeps target SpreadsheetIDs", () => {
  const backup = makeBackup();
  const fresh = freshTarget(backup);
  backup.allowSpreadsheetRemap = true;
  backup.restoreMaster = true;
  const res = fresh.importBackup(backup, "admin");
  assert.equal(res.status, "SUCCESS", res.message);
  assert.equal(fresh.getWalletById_("W001").SpreadsheetID, "NEW-W001");
  assert.equal(fresh.getAccountBalance_("W001", "Bank"), 6234);
});

test("remap flag does not help non-Admin", () => {
  const backup = makeBackup();
  const fresh = freshTarget(backup);
  addUser(fresh, "sub", "Sub-Admin", backup.scopeWalletIds, JSON.stringify(["BACKUP_RESTORE"]));
  backup.allowSpreadsheetRemap = true;
  const res = fresh.importBackup(backup, "sub");
  assert.equal(res.status, "ERROR");
  assert.equal(res.code, "TARGET_MISMATCH");
});
