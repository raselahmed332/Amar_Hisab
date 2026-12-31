"use strict";

// Dynamic currency decimal precision (0/2/3): KWD, JPY and BDT wallets,
// cross-precision transfers, and precision-change protection. Historical
// 2-decimal data must be numerically unchanged.

const test = require("node:test");
const assert = require("node:assert");
const {
  seedV2LegacyContext, addCurrency, registerWallet, addAccountRow,
} = require("./v2-fixture.js");

function seedKwdJpy(ctx) {
  addCurrency(ctx, "KWD", { symbol: "KD", decimals: 3 });
  addCurrency(ctx, "JPY", { symbol: "¥", decimals: 0 });
  registerWallet(ctx, { walletId: "WKWD", name: "Kuwait", currency: "KWD", status: "Active" });
  addAccountRow(ctx, "WKWD", ["Cash", "WKWD", "AT-CASH", "Cash", "KWD", 10, "Active", "t", "t"]);
  registerWallet(ctx, { walletId: "WJPY", name: "Japan", currency: "JPY", status: "Active" });
  addAccountRow(ctx, "WJPY", ["Cash", "WJPY", "AT-CASH", "Cash", "JPY", 1000, "Active", "t", "t"]);
  ctx.cacheClear_("wallets");
  ctx.cacheClear_("walletAccess");
}

test("currency list reports configured decimals 0/2/3", () => {
  const ctx = seedV2LegacyContext();
  seedKwdJpy(ctx);
  const list = ctx.getCurrencies("admin").currencies;
  const byCode = Object.fromEntries(list.map((c) => [c.code, c.decimals]));
  assert.equal(byCode.BDT, 2);
  assert.equal(byCode.KWD, 3);
  assert.equal(byCode.JPY, 0);
});

test("KWD wallet accepts 3-decimal income and balance stays exact", () => {
  const ctx = seedV2LegacyContext();
  seedKwdJpy(ctx);
  const res = ctx.addTransaction({
    user: "admin", type: "Income", walletId: "WKWD", account: "Cash",
    amount: "1.234", date: "2026-01-10", description: "fils", clientId: "kwd-1",
  });
  assert.equal(res.status, "SUCCESS", res.message);
  assert.equal(ctx.getAccountBalance_("WKWD", "Cash"), 11.234);
});

test("BDT wallet rejects 3rd decimal; JPY wallet rejects fractions (no rounding)", () => {
  const ctx = seedV2LegacyContext();
  seedKwdJpy(ctx);
  const bdt = ctx.addTransaction({
    user: "admin", type: "Income", walletId: "W001", account: "Cash",
    amount: "1.234", date: "2026-01-10", clientId: "bdt-3dp",
  });
  assert.equal(bdt.status, "ERROR");
  assert.equal(bdt.code, "INVALID_AMOUNT");
  assert.equal(ctx.getAccountBalance_("W001", "Cash"), 1000, "nothing written");

  const jpy = ctx.addTransaction({
    user: "admin", type: "Income", walletId: "WJPY", account: "Cash",
    amount: "100.5", date: "2026-01-10", clientId: "jpy-frac",
  });
  assert.equal(jpy.status, "ERROR");
  assert.equal(jpy.code, "INVALID_AMOUNT");

  const jpyOk = ctx.addTransaction({
    user: "admin", type: "Income", walletId: "WJPY", account: "Cash",
    amount: 500, date: "2026-01-10", clientId: "jpy-ok",
  });
  assert.equal(jpyOk.status, "SUCCESS", jpyOk.message);
  assert.equal(ctx.getAccountBalance_("WJPY", "Cash"), 1500);
});

test("cross-precision transfer KWD (3) -> JPY (0) validates each side", () => {
  const ctx = seedV2LegacyContext();
  seedKwdJpy(ctx);
  const bad = ctx.addTransaction({
    user: "admin", type: "Transfer", fromWalletId: "WKWD", toWalletId: "WJPY",
    fromAccount: "Cash", toAccount: "Cash", fromAmount: "1.234", toAmount: "500.5",
    date: "2026-01-10", clientId: "xprec-bad",
  });
  assert.equal(bad.status, "ERROR", "JPY side must reject .5");
  assert.equal(ctx.getAccountBalance_("WKWD", "Cash"), 10);

  const ok = ctx.addTransaction({
    user: "admin", type: "Transfer", fromWalletId: "WKWD", toWalletId: "WJPY",
    fromAccount: "Cash", toAccount: "Cash", fromAmount: "1.234", toAmount: 500,
    date: "2026-01-10", clientId: "xprec-ok",
  });
  assert.equal(ok.status, "SUCCESS", ok.message);
  assert.equal(ctx.getAccountBalance_("WKWD", "Cash"), 8.766);
  assert.equal(ctx.getAccountBalance_("WJPY", "Cash"), 1500);
});

test("precision change blocked while currency in use, allowed when unused", () => {
  const ctx = seedV2LegacyContext();
  seedKwdJpy(ctx);
  const blocked = ctx.updateCurrency("KWD", { decimals: 2 }, "admin");
  assert.equal(blocked.status, "ERROR");
  assert.equal(blocked.code, "CURRENCY_DECIMALS_IN_USE");
  assert.equal(ctx.findCurrency_("KWD").decimals, 3, "unchanged");

  addCurrency(ctx, "EUR", { symbol: "€", decimals: 2 });
  const allowed = ctx.updateCurrency("EUR", { decimals: 3 }, "admin");
  assert.equal(allowed.status, "SUCCESS", allowed.message);
  assert.equal(ctx.findCurrency_("EUR").decimals, 3);

  const invalid = ctx.updateCurrency("EUR", { decimals: 1 }, "admin");
  assert.equal(invalid.status, "ERROR");
  assert.equal(invalid.code, "INVALID_CURRENCY_DECIMALS");
});
