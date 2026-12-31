"use strict";

// Regression tests for the 2026-12-29 audit fixes (wallets/transactions).

const test = require("node:test");
const assert = require("node:assert");
const {
  seedV2LegacyContext, addUser, addCurrency, registerWallet, addAccountRow, walletSheet,
} = require("./v2-fixture.js");

function income(ctx, overrides = {}) {
  return ctx.addTransaction(Object.assign({
    user: "admin", type: "Income", walletId: "W001", account: "Cash",
    amount: 100, date: "2026-01-10", description: "test", clientId: "inc-1",
  }, overrides));
}

test("re-adding an Inactive wallet is refused and never wipes its ledger", () => {
  const ctx = seedV2LegacyContext();
  assert.equal(income(ctx, { amount: 777 }).status, "SUCCESS");
  assert.equal(ctx.getAccountBalance_("W001", "Cash"), 1777);
  assert.equal(ctx.updateWallet("W001", null, "Inactive", "admin").status, "SUCCESS");

  const readd = ctx.addWallet("Main", "BDT", null, null, "admin", [
    { name: "Cash", accountTypeId: "AT-CASH", openingBalance: 1000 },
  ]);
  assert.equal(readd.status, "ERROR");
  ctx.cacheClear_("txns");
  assert.equal(ctx.getAccountBalance_("W001", "Cash"), 1777, "history must survive");
  assert.ok(walletSheet(ctx, "W001", "Transactions").getLastRow() >= 2);

  const retry = ctx.retryWalletProvisioning("W001", "admin", []);
  assert.equal(retry.status, "ERROR", "Inactive wallet must not be re-provisioned");
  ctx.cacheClear_("txns");
  assert.equal(ctx.getAccountBalance_("W001", "Cash"), 1777);
});

test("Provisioning wallet cannot be force-activated via updateWallet", () => {
  const ctx = seedV2LegacyContext();
  registerWallet(ctx, { walletId: "W003", name: "Half", currency: "BDT", status: "Provisioning" });
  const res = ctx.updateWallet("W003", null, "Active", "admin");
  assert.equal(res.status, "ERROR");
  assert.equal(res.code, "WALLET_RECOVERY_REQUIRED");
  assert.equal(ctx.getWalletById_("W003").Status, "Provisioning");
});

test("same-currency transfer with unequal sides is rejected (100 -> 999)", () => {
  const ctx = seedV2LegacyContext();
  const res = ctx.addTransaction({
    user: "admin", type: "Transfer", fromWalletId: "W001", toWalletId: "W002",
    fromAccount: "Bank", toAccount: "Bank", fromAmount: 100, toAmount: 999,
    date: "2026-01-10", clientId: "tr-unequal",
  });
  assert.equal(res.status, "ERROR");
  assert.equal(res.code, "AMOUNT_MISMATCH");
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 5000);
  assert.equal(ctx.getAccountBalance_("W002", "Bank"), 0);
});

test("cross-currency transfer requires explicit toAmount and writes TransferLedger", () => {
  const ctx = seedV2LegacyContext();
  addCurrency(ctx, "USD", { symbol: "$" });
  registerWallet(ctx, { walletId: "W003", name: "Dollar", currency: "USD", status: "Active" });
  addAccountRow(ctx, "W003", ["Cash", "W003", "AT-CASH", "Cash", "USD", 0, "Active", "t", "t"]);

  const missing = ctx.addTransaction({
    user: "admin", type: "Transfer", fromWalletId: "W001", toWalletId: "W003",
    fromAccount: "Bank", toAccount: "Cash", fromAmount: 100,
    date: "2026-01-10", clientId: "tr-x1",
  });
  assert.equal(missing.status, "ERROR");
  assert.equal(missing.code, "TO_AMOUNT_REQUIRED");

  const ok = ctx.addTransaction({
    user: "admin", type: "Transfer", fromWalletId: "W001", toWalletId: "W003",
    fromAccount: "Bank", toAccount: "Cash", fromAmount: 100, toAmount: 1,
    date: "2026-01-10", clientId: "tr-x2",
  });
  assert.equal(ok.status, "SUCCESS", ok.message);
  assert.ok(walletSheet(ctx, "W001", "TransferLedger").getLastRow() >= 2, "from ledger written");
  assert.ok(walletSheet(ctx, "W003", "TransferLedger").getLastRow() >= 2, "to ledger written");
  const intent = ctx.findTransferLedgerRecord_("W003", "tr-x2");
  assert.equal(Number(intent.Amount), 1);
  assert.equal(intent.Currency, "USD");
});

test("partial-transfer recovery refuses a changed credit, then completes idempotently", () => {
  const ctx = seedV2LegacyContext();
  addCurrency(ctx, "USD", { symbol: "$" });
  registerWallet(ctx, { walletId: "W003", name: "Dollar", currency: "USD", status: "Active" });
  addAccountRow(ctx, "W003", ["Cash", "W003", "AT-CASH", "Cash", "USD", 0, "Active", "t", "t"]);

  // Simulate: debit applied, credit pending, intent recorded (100 BDT -> 1 USD).
  walletSheet(ctx, "W001", "Transactions").appendRow(
    ["rec1_OUT", "2026-01-10", "Transfer Out", "BDT", "Bank", "Transfer", "Dollar", "Move", 100, "", "admin", new Date()]);
  ctx.upsertTransferLedger_("W003", {
    TransferID: "rec1", RequestID: "rec1", FromWalletID: "W001", ToWalletID: "W003",
    FromAccount: "Bank", ToAccount: "Cash", Amount: 1, Currency: "USD",
    FromTxnID: "rec1_OUT", ToTxnID: "rec1_IN", Status: "DEBIT_APPLIED_CREDIT_PENDING",
    LastError: "", CreatedBy: "admin", CreatedAt: "t", UpdatedAt: "t",
  });
  ctx.cacheClear_("txns");

  const changed = ctx.addTransaction({
    user: "admin", type: "Transfer", fromWalletId: "W001", toWalletId: "W003",
    fromAccount: "Bank", toAccount: "Cash", fromAmount: 100, toAmount: 110000,
    date: "2026-01-10", clientId: "rec1",
  });
  assert.equal(changed.status, "ERROR");
  assert.equal(ctx.getAccountBalance_("W003", "Cash"), 0, "changed amount must not be credited");

  const payload = {
    user: "admin", type: "Transfer", fromWalletId: "W001", toWalletId: "W003",
    fromAccount: "Bank", toAccount: "Cash", fromAmount: 100, toAmount: 1,
    date: "2026-01-10", clientId: "rec1",
  };
  assert.equal(ctx.addTransaction(payload).status, "SUCCESS");
  assert.equal(ctx.getAccountBalance_("W003", "Cash"), 1);
  assert.equal(ctx.addTransaction(payload).status, "SUCCESS", "retry after recovery is idempotent");
  ctx.cacheClear_("txns");
  assert.equal(ctx.getAccountBalance_("W003", "Cash"), 1, "no double credit");
});

test("deleting a transfer with an inaccessible counterpart deletes nothing", () => {
  const ctx = seedV2LegacyContext();
  const tr = ctx.addTransaction({
    user: "admin", type: "Transfer", fromWalletId: "W001", toWalletId: "W002",
    fromAccount: "Bank", toAccount: "Bank", fromAmount: 200, toAmount: 200,
    date: "2026-01-10", clientId: "tr1",
  });
  assert.equal(tr.status, "SUCCESS", tr.message);
  addUser(ctx, "mallu", "User", ["W001"], JSON.stringify(["MANAGE_TRANSACTIONS"]));

  const res = ctx.deleteTransaction("tr1_OUT", "W001", "mallu", "req-del-tr1");
  assert.equal(res.status, "ERROR");
  ctx.cacheClear_("txns");
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 4800);
  assert.equal(ctx.getAccountBalance_("W002", "Bank"), 200, "no money created");
});

test("savings/loan/shop effect rows cannot be edited or deleted directly", () => {
  const ctx = seedV2LegacyContext();
  walletSheet(ctx, "W001", "Transactions").appendRow(
    ["sav1", "2026-01-10", "Savings Deposit", "BDT", "Cash", "Savings", "", "deposit", 100, "", "admin", new Date()]);
  ctx.cacheClear_("txns");
  const del = ctx.deleteTransaction("sav1", "W001", "admin", "req-del-sav1");
  assert.equal(del.status, "ERROR");
  assert.equal(del.code, "SYSTEM_EFFECT_ROW");
  const upd = ctx.updateTransaction(
    { id: "sav1", walletId: "W001", type: "Income", amount: 100, date: "2026-01-10", account: "Cash", requestId: "req-upd-sav1" },
    "admin");
  assert.equal(upd.status, "ERROR");
  assert.equal(upd.code, "SYSTEM_EFFECT_ROW");
});

test("offline-style edit/delete with fresh requestIds sync after add", () => {
  const ctx = seedV2LegacyContext();
  assert.equal(income(ctx, { clientId: "X1" }).status, "SUCCESS");
  const edit = ctx.updateTransaction(
    { id: "X1", walletId: "W001", type: "Income", amount: 150, date: "2026-01-10", account: "Cash", requestId: "queued-edit-1" },
    "admin");
  assert.equal(edit.status, "SUCCESS", edit.message);
  const del = ctx.deleteTransaction("X1", "W001", "admin", "queued-delete-1");
  assert.equal(del.status, "SUCCESS", del.message);
});

test("delete-then-retry of an add is an error, not a false success", () => {
  const ctx = seedV2LegacyContext();
  assert.equal(income(ctx, { clientId: "del1" }).status, "SUCCESS");
  assert.equal(ctx.deleteTransaction("del1", "W001", "admin", "req-d1").status, "SUCCESS");
  const retry = income(ctx, { clientId: "del1" });
  assert.equal(retry.status, "ERROR");
  assert.equal(retry.code, "DUPLICATE_REQUEST");
  ctx.cacheClear_("txns");
  assert.equal(ctx.getAccountBalance_("W001", "Cash"), 1000);
});

test("future-dated transaction creation is rejected", () => {
  const ctx = seedV2LegacyContext();
  const res = income(ctx, { clientId: "future1", date: "2099-01-01", amount: 500 });
  assert.equal(res.status, "ERROR");
  assert.equal(res.code, "FUTURE_DATE");
});

test("editing spent income down cannot drive the account negative", () => {
  const ctx = seedV2LegacyContext();
  assert.equal(income(ctx, { clientId: "sp1", amount: 1000 }).status, "SUCCESS");
  const spend = ctx.addTransaction({
    user: "admin", type: "Expense", walletId: "W001", account: "Cash",
    amount: 2000, date: "2026-01-11", clientId: "sp2",
  });
  assert.equal(spend.status, "SUCCESS", spend.message);
  const edit = ctx.updateTransaction(
    { id: "sp1", walletId: "W001", type: "Income", amount: 100, date: "2026-01-10", account: "Cash", requestId: "req-sp1" },
    "admin");
  assert.equal(edit.status, "ERROR");
  ctx.cacheClear_("txns");
  assert.equal(ctx.getAccountBalance_("W001", "Cash"), 0);
});

test("grantable wallet permissions are honored, scoped to accessible wallets", () => {
  const ctx = seedV2LegacyContext();
  addUser(ctx, "sub", "Sub-Admin", ["W001", "W002"],
    JSON.stringify(["ADD_WALLET", "EDIT_WALLET", "MANAGE_WALLET_STATUS"]));
  addUser(ctx, "plain", "User", ["W001"], "[]");

  assert.equal(ctx.getAllWallets("sub").status, "SUCCESS");
  assert.equal(ctx.getAllWallets("plain").status, "ERROR");
  assert.equal(ctx.updateWallet("W001", "Main Renamed", null, "sub").status, "SUCCESS");
  const created = ctx.addWallet("Travel", "BDT", null, null, "sub", [
    { name: "Cash", accountTypeId: "AT-CASH", openingBalance: 10 },
  ]);
  assert.equal(created.status, "SUCCESS", created.message);
  assert.equal(ctx.deleteWallet("W002", "sub").status, "SUCCESS");
  assert.equal(ctx.getWalletById_("W002").Status, "Archived");
});

test("formula-like category names are stored as safe text", () => {
  const ctx = seedV2LegacyContext();
  const res = ctx.addCategory('=IMPORTXML("https://example.com","//a")', "Income", "admin");
  assert.equal(res.status, "SUCCESS", res.message);
  const sheet = ctx.getCategoriesSheet_();
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues();
  const stored = rows.map((r) => String(r[1])).find((n) => n.includes("IMPORTXML"));
  assert.ok(stored && stored.startsWith("'="), "stored name must be formula-safe: " + stored);
});

test("0/2/3-decimal currencies accepted; other precisions refused", () => {
  const ctx = seedV2LegacyContext();
  const kwd = ctx.addCurrency({ code: "KWD", symbol: "KD", decimals: 3, loanEnabled: true }, "admin");
  assert.equal(kwd.status, "SUCCESS", kwd.message);
  const jpy = ctx.addCurrency({ code: "JPY", symbol: "¥", decimals: 0, loanEnabled: true }, "admin");
  assert.equal(jpy.status, "SUCCESS", jpy.message);
  const one = ctx.addCurrency({ code: "XXX", symbol: "X", decimals: 1, loanEnabled: true }, "admin");
  assert.equal(one.status, "ERROR");
  assert.equal(one.code, "INVALID_CURRENCY_DECIMALS");
  const bad = ctx.addCurrency({ code: "EUR", symbol: "€", decimals: "2.5", loanEnabled: true }, "admin");
  assert.equal(bad.status, "ERROR");
  assert.equal(bad.code, "INVALID_CURRENCY_DECIMALS");
});
