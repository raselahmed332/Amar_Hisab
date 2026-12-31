"use strict";
// Demo-data end-to-end core functional test (mock Apps Script harness).
// One realistic scenario, exact balances asserted after every step.
const test = require("node:test");
const assert = require("node:assert");
const { seedV2LegacyContext, addCurrency, addAccountType } = require("./v2-fixture.js");

const log = [];
function step(name, detail) { log.push(`PASS ${name} — ${detail}`); }
function ok(res, label) { assert.equal(res.status, "SUCCESS", `${label}: ${JSON.stringify(res)}`); return res; }
function err(res, label) { assert.equal(res.status, "ERROR", `${label} should fail: ${JSON.stringify(res)}`); return res; }

test("DEMO E2E CORE: auth, users, wallets, accounts, currencies, categories, txns, transfers, bank", () => {
  const ctx = seedV2LegacyContext(); // W001 BDT Cash 1000 Bank 5000; W002 BDT 0/0
  const bal = (w, a) => ctx.getAccountBalance_(w, a);

  // ---- Admin login + PIN change ----
  const adminRow = ctx.getUserRecord_("admin")._row;
  ctx.getUsersSheet_().getRange(adminRow, 3).setValue(ctx.hashPin_("admin123"));
  ctx.cacheClear_("user");
  ok(ctx.loginUser("admin", "admin123"), "admin login");
  err(ctx.loginUser("admin", "wrong123"), "admin wrong PIN");
  ok(ctx.updateUserProfile({ username: "admin", currentPin: "admin123", pin: "newadmin99" }), "PIN change");
  err(ctx.loginUser("admin", "admin123"), "old PIN after change");
  ok(ctx.loginUser("admin", "newadmin99"), "new PIN login");
  step("admin login/PIN change", "old PIN rejected, new PIN works");

  // ---- Currencies 0/2/3 + delete rules ----
  addCurrency(ctx, "JPY", { symbol: "¥", decimals: 0 });
  addCurrency(ctx, "KWD", { symbol: "KD", decimals: 3 });
  addCurrency(ctx, "SAR", { symbol: "﷼", decimals: 2 });
  addCurrency(ctx, "EUR", { symbol: "€", decimals: 2 });
  const dec = Object.fromEntries(ctx.getCurrencies("admin").currencies.map((c) => [c.code, c.decimals]));
  assert.deepEqual([dec.JPY, dec.BDT, dec.KWD, dec.SAR], [0, 2, 3, 2]);
  err(ctx.deleteCurrency("BDT", "admin"), "delete BDT in use");
  ok(ctx.deleteCurrency("EUR", "admin"), "delete unused EUR");
  step("currency create 0/2/3 + delete", "JPY0 BDT2 KWD3 SAR2; BDT delete blocked, EUR deleted");

  // ---- Wallet create with accounts + opening balances ----
  addAccountType(ctx, "Cash SAR", "CASH_SAR", ["SAR"]);
  const sarType = ctx.getAccountTypes("admin").accountTypes.find((t) => t.Code === "CASH_SAR").AccountTypeID;
  const demo = ok(ctx.addWallet("Demo BDT", "BDT", null, null, "admin", [
    { name: "Cash", accountTypeId: "AT-CASH", openingBalance: 2000 },
    { name: "Bank", accountTypeId: "AT-BANK", openingBalance: 8000 },
  ]), "create Demo BDT wallet");
  const W = demo.walletId;
  const accId = (wid, name) => (ctx.getFinancialAccounts("admin", wid).accounts || [])
    .find((a) => a.Name === name).AccountID;
  const cashId = accId(W, "Cash"), bankId = accId(W, "Bank");
  assert.equal(bal(W, cashId), 2000); assert.equal(bal(W, bankId), 8000);
  const saudi = ok(ctx.addWallet("Demo Saudi", "SAR", null, null, "admin", [
    { name: "Cash", accountTypeId: sarType, openingBalance: 500 },
  ]), "create Demo Saudi wallet");
  const WS = saudi.walletId;
  const saudiCashId = accId(WS, "Cash");
  assert.equal(bal(WS, saudiCashId), 500);
  step("wallet create", `${W} Cash 2000 Bank 8000 BDT; ${WS} Cash 500 SAR`);

  // ---- Users: create USER + SUB_ADMIN, edit ----
  ok(ctx.addUser("Rafi User", "rafi", "rafi1234", "User",
    ["ADD_INCOME", "ADD_EXPENSE", "VIEW_DASHBOARD"], [W], "admin"), "create USER rafi");
  ok(ctx.addUser("Sub Admin", "subadmin", "sub12345", "Sub-Admin",
    ["VIEW_DASHBOARD", "MANAGE_TRANSACTIONS"], [W, WS], "admin"), "create SUB_ADMIN");
  ok(ctx.loginUser("rafi", "rafi1234"), "rafi login");
  ok(ctx.updateUser("rafi", "Rafi Ahmed", "User", "admin"), "edit rafi name");
  assert.equal(ctx.getUserRecord_("rafi").FullName, "Rafi Ahmed");
  step("user create/edit", "rafi (User) + subadmin (Sub-Admin) created, rafi renamed");

  // ---- Categories ----
  ok(ctx.addCategory("Salary", "Income", "admin"), "category Salary");
  ok(ctx.addCategory("Food", "Expense", "admin"), "category Food");
  ok(ctx.addCategory("TempCat", "Expense", "admin"), "category TempCat");
  let cats = ctx.getCategories("admin").categories;
  const food = cats.find((c) => c.Name === "Food");
  const temp = cats.find((c) => c.Name === "TempCat");
  ok(ctx.updateCategory(food.ID || food.CategoryID || food.id, { name: "Groceries" }, "admin"), "edit category");
  ok(ctx.deleteCategory(temp.ID || temp.CategoryID || temp.id, "admin"), "delete category");
  cats = ctx.getCategories("admin").categories;
  assert.ok(cats.some((c) => c.Name === "Groceries"));
  assert.ok(!cats.some((c) => c.Name === "TempCat" && c.Status === "Active"));
  step("category create/edit/delete", "Salary, Food->Groceries, TempCat removed");

  // ---- Income / expense / duplicate retry / future / insufficient ----
  const inc = { user: "rafi", type: "Income", walletId: W, account: bankId, amount: 3000,
    date: "2026-01-10", sourceCategory: "Salary", description: "January salary", clientId: "demo-inc-1" };
  ok(ctx.addTransaction(inc), "income 3000");
  assert.equal(bal(W, bankId), 11000);
  ok(ctx.addTransaction(inc), "duplicate retry same clientId");
  assert.equal(bal(W, bankId), 11000, "retry must not double-credit");
  step("income + duplicate requestId retry", "Bank 8000->11000, retry no change");

  ok(ctx.addTransaction({ user: "rafi", type: "Expense", walletId: W, account: cashId, amount: 450.50,
    date: "2026-01-11", sourceCategory: "Groceries", description: "Bazar", clientId: "demo-exp-1" }), "expense 450.50");
  assert.equal(bal(W, cashId), 1549.50);
  err(ctx.addTransaction({ user: "admin", type: "Expense", walletId: W, account: cashId, amount: 99999,
    date: "2026-01-11", clientId: "demo-exp-big" }), "insufficient balance");
  assert.equal(bal(W, cashId), 1549.50);
  const fut = err(ctx.addTransaction({ user: "admin", type: "Income", walletId: W, account: cashId,
    amount: 100, date: "2099-01-01", clientId: "demo-future" }), "future date");
  assert.equal(fut.code, "FUTURE_DATE");
  assert.equal(bal(W, cashId), 1549.50);
  step("expense/insufficient/future", "Cash 2000->1549.50; 99999 refused; 2099 refused FUTURE_DATE");

  // ---- Txn edit + delete ----
  ok(ctx.updateTransaction({ id: "demo-exp-1", walletId: W, type: "Expense", amount: 400,
    date: "2026-01-11", account: cashId, sourceCategory: "Groceries" }, "admin"), "edit expense 450.50->400");
  assert.equal(bal(W, cashId), 1600);
  ok(ctx.addTransaction({ user: "admin", type: "Expense", walletId: W, account: cashId, amount: 100,
    date: "2026-01-12", clientId: "demo-exp-del" }), "expense to delete");
  assert.equal(bal(W, cashId), 1500);
  ok(ctx.deleteTransaction("demo-exp-del", W, "admin", "demo-del-1"), "delete txn");
  assert.equal(bal(W, cashId), 1600);
  step("txn edit/delete", "edit ->1600, add 100 ->1500, delete ->1600");

  // ---- Bank operation deposit/withdraw (Cash<->Bank) ----
  ok(ctx.addTransaction({ user: "admin", type: "Bank Operation", walletId: W,
    fromAccount: cashId, toAccount: bankId, amount: 600, date: "2026-01-13", clientId: "demo-bank-dep" }), "bank deposit");
  assert.equal(bal(W, cashId), 1000); assert.equal(bal(W, bankId), 11600);
  ok(ctx.addTransaction({ user: "admin", type: "Bank Operation", walletId: W,
    fromAccount: bankId, toAccount: cashId, amount: 200, date: "2026-01-14", clientId: "demo-bank-wd" }), "bank withdraw");
  assert.equal(bal(W, cashId), 1200); assert.equal(bal(W, bankId), 11400);
  step("bank operation", "deposit 600: Cash1000 Bank11600; withdraw 200: Cash1200 Bank11400");

  // ---- Account create/edit/deactivate ----
  const acc = ok(ctx.addFinancialAccount({ walletId: W, accountTypeId: "AT-CASH", name: "Pocket", openingBalance: 300 }, "admin"), "account create");
  assert.equal(bal(W, acc.accountId), 300);
  ok(ctx.updateFinancialAccount(acc.accountId, { walletId: W, name: "Pocket Money" }, "admin"), "account rename");
  ok(ctx.updateFinancialAccount(acc.accountId, { walletId: W, status: "Inactive" }, "admin"), "account deactivate");
  const accs = ctx.getFinancialAccounts("admin", W).accounts || ctx.getFinancialAccounts("admin", W).financialAccounts;
  assert.ok(accs.some((a) => a.Name === "Pocket Money" && a.Status === "Inactive"));
  step("account create/edit/deactivate", "Pocket 300 -> Pocket Money Inactive");

  // ---- Transfer same currency (W -> W002) + cross currency (W BDT -> WS SAR) ----
  ok(ctx.addTransaction({ user: "admin", type: "Transfer", fromWalletId: W, toWalletId: "W002",
    fromAccount: bankId, toAccount: "Bank", fromAmount: 1400, toAmount: 1400,
    date: "2026-01-15", clientId: "demo-tr-same" }), "same-currency transfer");
  assert.equal(bal(W, bankId), 10000); assert.equal(bal("W002", "Bank"), 1400);
  ok(ctx.addTransaction({ user: "admin", type: "Transfer", fromWalletId: W, toWalletId: WS,
    fromAccount: bankId, toAccount: saudiCashId, fromAmount: 3200, toAmount: 100,
    date: "2026-01-16", clientId: "demo-tr-cross" }), "cross-currency transfer");
  assert.equal(bal(W, bankId), 6800); assert.equal(bal(WS, saudiCashId), 600);
  step("transfer same+cross", "1400 BDT W->W002; 3200 BDT->100 SAR, Saudi Cash 500->600, Demo Bank 6800");

  // ---- Wallet access grant/revoke ----
  assert.ok(!ctx.getUserWalletAccess_(ctx.getUserRecord_("rafi")).includes(WS));
  ok(ctx.updateUserWalletAccess("rafi", [W, WS], "admin"), "grant rafi Saudi");
  assert.ok(ctx.getUserWalletAccess_(ctx.getUserRecord_("rafi")).includes(WS));
  ok(ctx.updateUserWalletAccess("rafi", [W], "admin"), "revoke rafi Saudi");
  assert.ok(!ctx.getUserWalletAccess_(ctx.getUserRecord_("rafi")).includes(WS));
  step("wallet access grant/revoke", "rafi granted then revoked Demo Saudi");

  // ---- Wallet archive/restore + archived access grant/revoke ----
  ok(ctx.updateWallet(WS, null, "Archived", "admin"), "archive Saudi");
  assert.equal(ctx.getWalletById_(WS).Status, "Archived");
  err(ctx.addTransaction({ user: "admin", type: "Income", walletId: WS, account: saudiCashId,
    amount: 10, date: "2026-01-17", clientId: "demo-archived-inc" }), "income into archived");
  ok(ctx.updateUserWalletAccess("rafi", [W, WS], "admin"), "grant archived access (Admin)");
  assert.ok(ctx.getUserWalletAccess_(ctx.getUserRecord_("rafi")).includes(WS));
  ok(ctx.updateUserWalletAccess("rafi", [W], "admin"), "revoke archived access (Admin)");
  assert.ok(!ctx.getUserWalletAccess_(ctx.getUserRecord_("rafi")).includes(WS));
  ok(ctx.updateWallet(WS, null, "Active", "admin"), "restore Saudi");
  assert.equal(ctx.getWalletById_(WS).Status, "Active");
  assert.equal(bal(WS, saudiCashId), 600, "balance preserved through archive/restore");
  step("wallet archive/restore + archived access", "archived read-only, Admin grant/revoke ok, restored Cash still 600 SAR");

  // ---- User delete: with history blocked, without allowed ----
  err(ctx.deleteUser("rafi", "admin"), "delete rafi with history");
  assert.ok(ctx.getUserRecord_("rafi"), "rafi still exists");
  ok(ctx.addUser("Temp User", "tempuser", "temp1234", "User", [], [], "admin"), "create tempuser");
  ok(ctx.deleteUser("tempuser", "admin"), "delete tempuser no history");
  assert.ok(!ctx.getUserRecord_("tempuser"));
  step("user delete", "rafi (has txns) blocked; tempuser (no history) deleted");

  // ---- Final exact balances ----
  assert.equal(bal(W, cashId), 1200);
  assert.equal(bal(W, bankId), 6800);
  assert.equal(bal("W002", "Bank"), 1400);
  assert.equal(bal(WS, saudiCashId), 600);
  log.push(`FINAL Demo BDT Cash 1200 Bank 6800 | W002 Bank 1400 | Demo Saudi Cash 600 SAR`);
  console.log("\n=== DEMO E2E CORE SUMMARY ===\n" + log.join("\n"));
});
