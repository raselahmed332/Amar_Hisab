"use strict";
// V4 backend regression tests: wallet-ID history scans, archived-wallet
// access, idempotency lock, provisioning adoption, backup archived restore.
const test = require("node:test");
const assert = require("node:assert");
const { seedV2LegacyContext, addUser, registerWallet, addAccountRow, walletSheet, appendWalletRows } = require("./v2-fixture.js");

function archivedWallet(ctx) {
  registerWallet(ctx, { walletId: "W003", name: "Old", currency: "BDT", status: "Archived" });
  addAccountRow(ctx, "W003", ["Cash", "W003", "AT-CASH", "Cash", "BDT", 10, "Active", "t", "t"]);
}

test("archived wallet access: Admin grants/revokes, Sub-Admin cannot even with access", () => {
  const ctx = seedV2LegacyContext();
  archivedWallet(ctx);
  addUser(ctx, "target", "User", ["W001"]);
  addUser(ctx, "sub", "Sub-Admin", ["W001", "W003"], JSON.stringify(["MANAGE_USER_PERMISSIONS"]));
  // Sub-Admin holding archived access still may not grant it onward.
  let res = ctx.updateUserWalletAccess("target", ["W001", "W003"], "sub");
  assert.equal(res.status, "ERROR", res.message);
  // Admin can grant and later revoke; access survives in store meanwhile.
  res = ctx.updateUserWalletAccess("target", ["W001", "W003"], "admin");
  assert.equal(res.status, "SUCCESS", res.message);
  assert.ok(ctx.getUserWalletAccess_(ctx.getUserRecord_("target")).includes("W003"));
  // Sub-Admin may not revoke the archived grant either.
  res = ctx.updateUserWalletAccess("target", ["W001"], "sub");
  assert.equal(res.status, "ERROR");
  res = ctx.updateUserWalletAccess("target", ["W001"], "admin");
  assert.equal(res.status, "SUCCESS", res.message);
  assert.ok(!ctx.getUserWalletAccess_(ctx.getUserRecord_("target")).includes("W003"));
  // Unknown wallet IDs are refused (direct API cannot invent access).
  res = ctx.updateUserWalletAccess("target", ["W999"], "admin");
  assert.equal(res.status, "ERROR");
});

test("user deletion blocked by savings/shop history and by uninspectable wallet", () => {
  const ctx = seedV2LegacyContext();
  addUser(ctx, "hist", "User", ["W001"]);
  const plan = new Array(ctx.SAVINGS_PLAN_HEADERS.length).fill("");
  plan[0] = "SP1"; plan[3] = "W001"; plan[8] = "hist"; plan[9] = "hist";
  appendWalletRows(ctx, "W001", "SavingsPlans", [plan]);
  let res = ctx.deleteUser("hist", "admin");
  assert.equal(res.status, "ERROR", "savings history must block deletion");
  assert.ok(ctx.getUserRecord_("hist"));

  const ctx2 = seedV2LegacyContext();
  addUser(ctx2, "hist2", "User", ["W001"]);
  // Registered wallet whose spreadsheet cannot be resolved: fail closed.
  ctx2.getWalletsSheet_().appendRow(["W009", "Ghost", "BDT", "", "", "", "Archived", "2.0", "admin", "t", "t", ""]);
  ctx2.cacheClear_("wallets");
  res = ctx2.deleteUser("hist2", "admin");
  assert.equal(res.status, "ERROR", "uninspectable wallet must block deletion");
  assert.equal(ctx2.currencyInUse_("BDT"), true);
});

test("addTransaction refuses to run unlocked and journals nothing on lock timeout", () => {
  const ctx = seedV2LegacyContext();
  ctx.LockService = { getScriptLock: () => ({ hasLock: () => false, tryLock: () => false, releaseLock: () => {} }) };
  const res = ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Cash", amount: 5, date: "2026-01-10", clientId: "lock-1" });
  assert.equal(res.status, "ERROR");
  assert.equal(res.code, "LOCK_TIMEOUT");
  assert.equal(walletSheet(ctx, "W001", "Transactions").getLastRow(), 1, "no row written");
  assert.equal(ctx.requestJournalRecord_("lock-1"), null, "requestId stays retryable");
});

test("provisioning retry adopts journaled spreadsheet when registry mapping missing", () => {
  const ctx = seedV2LegacyContext();
  const w = registerWallet(ctx, { walletId: "W003", name: "Half", currency: "BDT", status: "Failed" });
  addAccountRow(ctx, "W003", ["Cash", "W003", "AT-CASH", "Cash", "BDT", 0, "Active", "t", "t"]);
  // Simulate mapping loss: blank SpreadsheetID, journal holds the real ID.
  const rowIdx = ctx.findWalletRowIndex_("W003");
  ctx.getWalletsSheet_().getRange(rowIdx, 4, 1, 2).setValues([["", ""]]);
  ctx.cacheClear_("wallets");
  ctx.getProvisioningLogSheet_().appendRow(["WOP-1", "W003", "CREATE_WALLET", "SPREADSHEET_CREATED", "admin", "", w.spreadsheetId, w.spreadsheetId, "t", "t"]);
  const res = ctx.retryWalletProvisioning("W003", "admin", []);
  assert.equal(res.status, "SUCCESS", res.message);
  assert.equal(ctx.getWalletById_("W003").SpreadsheetID, w.spreadsheetId);
  assert.equal(ctx.getWalletById_("W003").Status, "Active");
});

test("admin backup/restore covers archived wallet + TransferLedger snapshot", () => {
  const ctx = seedV2LegacyContext();
  archivedWallet(ctx);
  appendWalletRows(ctx, "W003", "TransferLedger", [["T1", "r1", "W003", "W001", "Cash", "Cash", 5, "BDT", "T1_OUT", "T1_IN", "COMPLETED", "", "admin", "t", "t"]]);
  const backup = ctx.getBackupData("admin");
  assert.equal(backup.status, "SUCCESS", backup.message);
  assert.ok(backup.scopeWalletIds.includes("W003"), "archived in export scope");
  // Wipe archived transfer ledger, restore, expect it back; wallet stays Archived.
  const tl = walletSheet(ctx, "W003", "TransferLedger");
  tl.deleteRow(2);
  const res = ctx.importBackup(backup, "admin");
  assert.equal(res.status, "SUCCESS", res.message);
  assert.equal(ctx.getWalletById_("W003").Status, "Archived");
  assert.ok(walletSheet(ctx, "W003", "TransferLedger").getLastRow() >= 2, "TransferLedger restored");
});
