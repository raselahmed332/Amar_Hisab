"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { seedV2LegacyContext, addUser, walletSheet } = require("./v2-fixture.js");

function makeShop(ctx, overrides = {}) {
  const created = ctx.createShopLedger({
    name: "Rafiq Store",
    address: "Dhaka",
    mobile: "",
    walletId: "W001",
    openingBalance: "100",
    requestId: "fix-shop-create",
    ...overrides,
  }, "admin");
  assert.equal(created.status, "SUCCESS", created.message);
  return created.shopId;
}

function addMarketWithPayment(ctx, shopId) {
  const market = ctx.addShopMarket(shopId, {
    date: "2026-01-10",
    products: [{ name: "Rice", quantity: "2", unit: "kg", total: "50" }],
    payment: {
      date: "2026-01-10",
      allocations: [{ accountId: "Cash", amount: "20" }],
      requestId: "fix-payment-1",
    },
    requestId: "fix-market-1",
  }, "admin");
  assert.equal(market.status, "SUCCESS", market.message);
  return market;
}

test("shop backup export round-trips through importBackup", () => {
  const ctx = seedV2LegacyContext();
  const shopId = makeShop(ctx);
  addMarketWithPayment(ctx, shopId);

  const backup = ctx.getBackupData("admin");
  assert.equal(backup.status, "SUCCESS");
  assert.equal(backup.complete, true, JSON.stringify(backup.exportErrors));
  assert.equal(backup.shopLedgers.length, 1);
  assert.equal(backup.shopLedgers[0].shopId, shopId);
  assert.equal(backup.shopLedgers[0].walletId, "W001");
  assert.ok(Array.isArray(backup.shopLedgers[0].row));
  assert.equal(backup.shopLedgers[0].row[0], shopId);
  assert.equal(backup.shopMarkets.length, 1);
  assert.equal(backup.shopPayments.length, 1);
  assert.equal(backup.preview.shopLedgers, 1);

  // Simulate loss/corruption, then restore the exact export.
  walletSheet(ctx, "W001", "ShopLedgers")._setRows([ctx.SHOP_LEDGER_HEADERS]);
  walletSheet(ctx, "W001", "ShopMarkets")._setRows([ctx.SHOP_MARKET_HEADERS]);
  walletSheet(ctx, "W001", "ShopPayments")._setRows([ctx.SHOP_PAYMENT_HEADERS]);
  assert.equal(ctx.getShopLedgers("admin").shops.length, 0);

  const restored = ctx.importBackup(JSON.parse(JSON.stringify(backup)), "admin");
  assert.equal(restored.status, "SUCCESS", restored.message);
  const shops = ctx.getShopLedgers("admin").shops;
  assert.equal(shops.length, 1);
  assert.equal(shops[0].ShopID, shopId);
  // opening 100 + market 50 - payment 20
  assert.equal(shops[0].OutstandingBalance, 130);
});

test("malformed (non-array) backup section is rejected, never silently wiped", () => {
  const ctx = seedV2LegacyContext();
  const shopId = makeShop(ctx);
  addMarketWithPayment(ctx, shopId);
  const backup = JSON.parse(JSON.stringify(ctx.getBackupData("admin")));
  backup.savingsFlexDeposits = "corrupt";
  const res = ctx.importBackup(backup, "admin");
  assert.equal(res.status, "ERROR");
  assert.equal(res.code, "INVALID_BACKUP");
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 130);
});

test("incomplete empty section from a permission-limited export cannot wipe live data", () => {
  const ctx = seedV2LegacyContext();
  const shopId = makeShop(ctx);
  addMarketWithPayment(ctx, shopId);
  const backup = JSON.parse(JSON.stringify(ctx.getBackupData("admin")));
  backup.savingsPlans = [];
  backup.sectionStatus.savings = { complete: false, reason: "exporter lacks savings view permission" };
  backup.complete = false;
  const res = ctx.importBackup(backup, "admin");
  assert.equal(res.status, "ERROR");
  assert.equal(res.code, "INCOMPLETE_BACKUP_SECTION");
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 130);
});

test("non-admin export strips spreadsheet IDs and scopes shop data to accessible wallets", () => {
  const ctx = seedV2LegacyContext();
  makeShop(ctx);
  const other = ctx.createShopLedger({
    name: "Other Shop", address: "Elsewhere", mobile: "", walletId: "W002",
    openingBalance: "5", requestId: "fix-shop-w002",
  }, "admin");
  assert.equal(other.status, "SUCCESS", other.message);
  addUser(ctx, "scoped", "User", ["W001"], JSON.stringify(["BACKUP_RESTORE"]));

  const backup = ctx.getBackupData("scoped");
  assert.equal(backup.status, "SUCCESS", backup.message);
  assert.deepEqual(JSON.parse(JSON.stringify(backup.scopeWalletIds)), ["W001"]);
  assert.equal(backup.shopLedgers.length, 1);
  assert.equal(backup.shopLedgers[0].walletId, "W001");
  const serialized = JSON.stringify({ m: backup.walletManifest, w: backup.wallets });
  assert.ok(!serialized.includes("SpreadsheetID"), serialized);
  assert.ok(!serialized.includes("DriveFileID"), serialized);
  assert.ok(!serialized.includes("FolderID"), serialized);
  assert.ok(!serialized.includes(ctx.getWalletById_("W001").SpreadsheetID), serialized);
});

test("bundled market+payment with the same requestId succeeds as one operation", () => {
  const ctx = seedV2LegacyContext();
  const shopId = makeShop(ctx);
  const market = ctx.addShopMarket(shopId, {
    date: "2026-01-10",
    products: [{ name: "Rice", quantity: "1", unit: "kg", total: "50" }],
    payment: {
      date: "2026-01-10",
      allocations: [{ accountId: "Cash", amount: "20" }],
      requestId: "fix-same-id",
    },
    requestId: "fix-same-id",
  }, "admin");
  assert.equal(market.status, "SUCCESS", market.message);
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 130);
  const ops = walletSheet(ctx, "W001", "ShopLedgerOperations")._rows().slice(1)
    .filter((r) => r[0] === "fix-same-id");
  assert.equal(ops.length, 1);
  assert.equal(ops[0][4], "COMPLETE");
});

test("bundled payment failure rolls the market back and the requestId can be retried", () => {
  const ctx = seedV2LegacyContext();
  const shopId = makeShop(ctx);
  const original = ctx.shopLedgerRecordPayment_;
  ctx.shopLedgerRecordPayment_ = () => ({ status: "ERROR", code: "BOOM", message: "payment failed" });
  const payload = {
    date: "2026-01-10",
    products: [{ name: "Rice", quantity: "1", unit: "kg", total: "50" }],
    payment: {
      date: "2026-01-10",
      allocations: [{ accountId: "Cash", amount: "20" }],
      requestId: "fix-rollback-pay",
    },
    requestId: "fix-rollback-market",
  };
  const failed = ctx.addShopMarket(shopId, payload, "admin");
  assert.equal(failed.status, "ERROR");
  // Market must not remain committed without its payment.
  assert.equal(ctx.getShopLedgers("admin").shops[0].TotalMarketPurchases, 0);
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 100);

  ctx.shopLedgerRecordPayment_ = original;
  const retried = ctx.addShopMarket(shopId, payload, "admin");
  assert.equal(retried.status, "SUCCESS", retried.message);
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 130);
});

test("shop chronology, opening-balance edit, inactive guards, duplicate names", () => {
  const ctx = seedV2LegacyContext();
  const shopId = makeShop(ctx, { openingBalance: "0" });
  const market = ctx.addShopMarket(shopId, {
    date: "2026-01-10",
    products: [{ name: "Rice", quantity: "1", unit: "kg", total: "50" }],
    requestId: "fix-chrono-market",
  }, "admin");
  assert.equal(market.status, "SUCCESS", market.message);

  // Payment dated before the market it would pay for.
  const early = ctx.addShopPayment(shopId, {
    date: "2026-01-05",
    allocations: [{ accountId: "Cash", amount: "10" }],
    requestId: "fix-chrono-early-pay",
  }, "admin");
  assert.equal(early.status, "ERROR");

  // Opening balance edit is applied, not silently ignored.
  const updated = ctx.updateShopLedger(shopId, {
    name: "Rafiq Store", address: "Dhaka", mobile: "", openingBalance: "30",
    requestId: "fix-opening-edit",
  }, "admin");
  assert.equal(updated.status, "SUCCESS", updated.message);
  assert.equal(ctx.getShopLedgers("admin").shops[0].OpeningBalance, 30);
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 80);

  // Duplicate name is rejected even against an Inactive shop.
  const closed = ctx.setShopLedgerStatus(shopId, { status: "Inactive", requestId: "fix-close" }, "admin");
  assert.equal(closed.status, "SUCCESS", closed.message);
  const dup = ctx.createShopLedger({
    name: "rafiq store", address: "Dhaka", mobile: "", walletId: "W001",
    openingBalance: "0", requestId: "fix-dup-inactive",
  }, "admin");
  assert.equal(dup.status, "ERROR");
  assert.equal(dup.code, "SHOP_EXISTS");

  // Market edit/delete blocked while the shop is inactive.
  const edit = ctx.updateShopMarket(market.marketId, {
    date: "2026-01-11",
    products: [{ name: "Rice", quantity: "1", unit: "kg", total: "60" }],
    requestId: "fix-edit-inactive",
  }, "admin");
  assert.equal(edit.status, "ERROR");
  assert.equal(edit.code, "SHOP_INACTIVE");
  const del = ctx.deleteShopMarket(market.marketId, { requestId: "fix-del-inactive" }, "admin");
  assert.equal(del.status, "ERROR");
  assert.equal(del.code, "SHOP_INACTIVE");
});

test("reports reject invalid periods and exclude foreign-currency rows", () => {
  const ctx = seedV2LegacyContext();
  const bad = ctx.getReport("admin", "W001", "monthly", "2026-13");
  assert.equal(bad.status, "ERROR");
  assert.equal(bad.code, "INVALID_PERIOD");
  const badCustom = ctx.getReport("admin", "W001", "custom", "2026-02-01:2026-01-01");
  assert.equal(badCustom.status, "ERROR");

  walletSheet(ctx, "W001", "Transactions").appendRow(
    ["fx1", "2026-01-05", "Income", "USD", "Cash", "Salary", "", "", 999, "", "admin", ""]);
  walletSheet(ctx, "W001", "Transactions").appendRow(
    ["fx2", "2026-01-06", "Income", "BDT", "Cash", "Salary", "", "", 100, "", "admin", ""]);
  const report = ctx.getReport("admin", "W001", "monthly", "2026-01");
  assert.equal(report.status, "SUCCESS", report.message);
  assert.equal(report.totalIncome, 100);
  assert.equal(report.foreignCurrencyExcluded, 1);
});

test("restore rejects duplicate/negative/incomplete-transfer transactions", () => {
  const ctx = seedV2LegacyContext();
  makeShop(ctx);
  const base = JSON.parse(JSON.stringify(ctx.getBackupData("admin")));

  const dup = JSON.parse(JSON.stringify(base));
  dup.transactions.push({ ...dup.transactions[0] });
  if (dup.transactions.length < 2) {
    dup.transactions.push(
      { ID: "t1", Date: "2026-01-01", Type: "Income", Currency: "BDT", Account: "Cash", Amount: 10, WalletID: "W001" },
      { ID: "t1", Date: "2026-01-02", Type: "Income", Currency: "BDT", Account: "Cash", Amount: 10, WalletID: "W001" });
  }
  assert.equal(ctx.importBackup(dup, "admin").status, "ERROR");

  const negative = JSON.parse(JSON.stringify(base));
  negative.transactions.push(
    { ID: "neg1", Date: "2026-01-01", Type: "Income", Currency: "BDT", Account: "Cash", Amount: -50, WalletID: "W001" });
  assert.equal(ctx.importBackup(negative, "admin").status, "ERROR");

  const halfTransfer = JSON.parse(JSON.stringify(base));
  halfTransfer.transactions.push(
    { ID: "tr1_OUT", Date: "2026-01-01", Type: "Transfer Out", Currency: "BDT", Account: "Cash", Amount: 50, WalletID: "W001" });
  const half = ctx.importBackup(halfTransfer, "admin");
  assert.equal(half.status, "ERROR");
  assert.match(half.message, /counterpart/);
});

test("restore rejects savings withdrawals exceeding deposits", () => {
  const ctx = seedV2LegacyContext();
  const backup = JSON.parse(JSON.stringify(ctx.getBackupData("admin")));
  const planRow = new Array(ctx.SAVINGS_PLAN_HEADERS.length).fill("");
  planRow[0] = "P1"; planRow[1] = "FLEXIBLE"; planRow[2] = "Flex"; planRow[3] = "W001";
  planRow[4] = "Cash"; planRow[5] = "BDT"; planRow[6] = "2026-01-01"; planRow[7] = "ACTIVE";
  backup.savingsPlans = [{ planId: "P1", walletId: "W001", row: planRow }];
  backup.savingsFlexDeposits = [["D1", "P1", 100, "2026-01-02", "W001", "Cash", "", "", "admin", "", ""]];
  backup.savingsFlexWithdrawals = [["W1", "P1", 100000, "2026-01-03", "W001", "Cash", "", "", "admin", "", ""]];
  const res = ctx.importBackup(backup, "admin");
  assert.equal(res.status, "ERROR");
  assert.match(res.message, /withdrawals exceed deposits/);
});
