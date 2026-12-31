"use strict";

// Money + date rules that every financial path in the backend depends on.
// These are pure functions, so they need no sheet fakes - but they must be
// loaded through the harness so the test exercises the real .gs source.

const test = require("node:test");
const assert = require("node:assert");
const { loadBackend } = require("./load-backend.js");

const ctx = loadBackend();

test("accepts plain decimals and plain decimal strings", () => {
  assert.equal(ctx.isValidAmount_(1500), true);
  assert.equal(ctx.isValidAmount_("1500"), true);
  assert.equal(ctx.isValidAmount_("1500.5"), true);
  assert.equal(ctx.isValidAmount_("1500.50"), true);
  assert.equal(ctx.isValidAmount_(0.01), true);
  assert.equal(ctx.toCents_("12.5"), 12500);
  assert.equal(ctx.toCents_("12.50"), 12500);
});

test("rejects amounts that are not a plain base-10 number", () => {
  // Each of these was silently accepted by an earlier Number()-based check and
  // is the reason strict validation must run on the raw value.
  assert.equal(ctx.isValidAmount_("1e3"), false, "exponent literal");
  assert.equal(ctx.isValidAmount_("0x10"), false, "hex literal");
  assert.equal(ctx.isValidAmount_("0b101"), false, "binary literal");
  assert.equal(ctx.isValidAmount_("1,000"), false, "thousands separator");
  assert.equal(ctx.isValidAmount_("৳50"), false, "currency symbol");
  assert.equal(ctx.isValidAmount_(" 1 . 5 "), false, "spaced decimal");
  assert.equal(ctx.isValidAmount_("1."), false, "trailing dot");
  assert.equal(ctx.isValidAmount_(true), false, "boolean");
  assert.equal(ctx.isValidAmount_(false), false, "boolean");
  assert.equal(ctx.isValidAmount_([5]), false, "array");
  assert.equal(ctx.isValidAmount_({}), false, "object");
  assert.equal(ctx.isValidAmount_(null), false, "null");
  assert.equal(ctx.isValidAmount_(""), false, "empty string");
  assert.equal(ctx.isValidAmount_(undefined), false, "undefined");
});

test("rejects sub-milliunit values but keeps a large 2-decimal double exact", () => {
  assert.equal(ctx.isValidAmount_(1.0005), false, "sub-milliunit");
  assert.equal(ctx.isValidAmount_(0.0001), false, "sub-milliunit");
  // 3-decimal amounts are valid at the money layer; per-currency precision
  // (below) is what restricts BDT to 2 and JPY to 0.
  assert.equal(ctx.isValidAmount_(1.005), true, "3 decimals allowed generically");
  assert.equal(ctx.isValidAmount_(-5), false, "negative");
  assert.equal(ctx.isValidAmount_(0), false, "zero");
  // 0.1 + 0.2 is 0.30000000000000004; this must still read as 300 minor units, and a
  // valid large amount must not be rejected (or silently zeroed) by centsOf_.
  assert.equal(ctx.toCents_(0.1 + 0.2), 300);
  assert.equal(ctx.centsOf_(658693073.2), 658693073200);
  assert.equal(ctx.isValidAmount_(658693073.2), true);
});

test("amountOf_ / toCents_ round-trip; historical 2-decimal values unchanged", () => {
  assert.equal(ctx.amountOf_(12340), 12.34);
  assert.equal(ctx.toCents_(12.34), 12340);
  assert.equal(ctx.toCents_(ctx.amountOf_(12340)), 12340);
  assert.equal(ctx.moneyStr_(1234.5), "1234.50", "old 2-decimal text form preserved");
  assert.equal(ctx.moneyStr_("1.230", 3), "1.230");
  assert.equal(ctx.moneyStr_(100, 0), "100");
  assert.equal(ctx.moneyStr_(100.5, 0), null);
});

test("per-currency precision: KWD 3, BDT 2, JPY 0", () => {
  assert.equal(ctx.isValidAmount_("1.234", 3), true, "KWD fils");
  assert.equal(ctx.isValidAmount_("1.234", 2), false, "BDT rejects 3rd decimal");
  assert.equal(ctx.isValidAmount_("100", 0), true, "JPY whole yen");
  assert.equal(ctx.isValidAmount_("100.5", 0), false, "JPY rejects fraction");
  assert.equal(ctx.isValidAmount_(100.5, 0), false);
  assert.equal(ctx.isValidAmount_("10.50", 2), true);
  assert.equal(ctx.toCents_("1.234", 3), 1234);
  assert.ok(Number.isNaN(ctx.toCents_("1.234", 2)));
  assert.equal(ctx.openingAmountCents_("0.001", 3), 1);
  assert.ok(Number.isNaN(ctx.openingAmountCents_("0.001", 2)));
  // Rounding is never silent: excess precision is rejected, not rounded.
  assert.equal(ctx.isValidAmount_("1.005", 2), false);
  assert.equal(ctx.isValidAmount_("2.5", 0), false);
});

test("cross-precision arithmetic stays exact in minor units", () => {
  // KWD 1.234 + BDT-style 10.50 - JPY-style 100, all in one ledger scale.
  const total = ctx.sumAmounts_([1.234, 10.5, -100]);
  assert.equal(total, -88266);
  assert.equal(ctx.amountOf_(total), -88.266);
  assert.equal(ctx.sameAmount_("1.230", 1.23), true);
});

test("row readers reject malformed money strings instead of silently coercing them", () => {
  const wallet = ctx.walletFromRow_(["W1", "Wallet", "BDT", "Sheet", "Active", "2026-01-01", "2026-01-02", "1e3", "0x10"]);
  assert.equal(wallet.OpeningCash, 0);
  assert.equal(wallet.OpeningBank, 0);

  // V2 Loans.gs does not expose a standalone loanFromRow_ parser; it reads rows
  // internally. Assert the same malformed-money rejection via paymentFromRow_ plus
  // safeAmountNumber_/centsOf_ behavior (the actual money guards).
  const p = ctx.paymentFromRow_(["P1","L1","u","PAID","1234.56","BDT","W1","Cash","2026-01-20","note","u","2026-01-20","req-2"], 4);
  assert.equal(p.amount, 1234.56);
  // Invalid NON-BLANK stored amounts throw INVALID_STORED_AMOUNT, never zero.
  assert.throws(() => ctx.paymentFromRow_(["P2","L2","u","PAID","1,000","BDT","W1","Cash","2026-01-21","note","u","2026-01-21","req-3"], 5), /INVALID_STORED_AMOUNT/);
  assert.equal(ctx.safeAmountNumber_('1500.50'), 1500.5);
  assert.equal(ctx.safeAmountNumber_(''), 0);
  assert.throws(() => ctx.safeAmountNumber_('1e3'), /INVALID_STORED_AMOUNT/);
  assert.throws(() => ctx.safeAmountNumber_('0x10'), /INVALID_STORED_AMOUNT/);

  const payment = ctx.paymentFromRow_(["P1", "L1", "u", "PAID", "1234.56", "BDT", "W1", "Cash", "2026-01-20", "note", "u", "2026-01-20", "req-2"], 4);
  assert.equal(payment.amount, 1234.56);

  assert.throws(() => ctx.paymentFromRow_(["P2", "L2", "u", "PAID", "1e3", "BDT", "W1", "Cash", "2026-01-21", "note", "u", "2026-01-21", "req-3"], 5), /INVALID_STORED_AMOUNT/);
});

test("sameAmount_ compares in exact minor units, not with a float tolerance", () => {
  assert.equal(ctx.sameAmount_(10, "10.00"), true);
  assert.equal(ctx.sameAmount_(10, 10.01), false);
  assert.equal(ctx.sameAmount_("abc", "abc"), false, "invalid values never match");
});

test("sumAmounts_ accumulates in minor units so long ledgers do not drift", () => {
  // 0.1 + 0.2 === 0.30000000000000004 in floats; in minor units exactly 300.
  assert.equal(ctx.sumAmounts_([0.1, 0.2]), 300);
  // 333 one-cent rows must total 3.33 regardless of summation order.
  const pennies = new Array(333).fill(0.01);
  assert.equal(ctx.sumAmounts_(pennies), 3330);
  assert.equal(ctx.amountOf_(ctx.sumAmounts_(pennies)), 3.33);
  // A value the money rules reject throws, never silently contributes 0.
  assert.throws(() => ctx.sumAmounts_([1 / 3, 0.5]), /INVALID_STORED_AMOUNT/);
});

test("transaction dates must be real calendar dates in yyyy-MM-dd", () => {
  assert.equal(ctx.isValidTransactionDate_("2026-02-28"), true);
  assert.equal(ctx.isValidTransactionDate_("2024-02-29"), true, "leap year");
  assert.equal(ctx.isValidTransactionDate_("2026-02-30"), false, "Feb 30");
  assert.equal(ctx.isValidTransactionDate_("2026-13-01"), false, "month 13");
  assert.equal(ctx.isValidTransactionDate_("2026-00-10"), false, "month 0");
  assert.equal(ctx.isValidTransactionDate_("2026-1-1"), false, "not zero-padded");
  assert.equal(ctx.isValidTransactionDate_("01-01-2026"), false, "wrong order");
  assert.equal(ctx.isValidTransactionDate_(""), false);
  assert.equal(ctx.isValidTransactionDate_(null), false);
});

test("normDateStr_ normalizes Date cells and dd-mm-yyyy text to yyyy-MM-dd", () => {
  assert.equal(ctx.normDateStr_(new Date(2026, 8, 22)), "2026-09-22");
  assert.equal(ctx.normDateStr_("2026-09-22"), "2026-09-22");
  assert.equal(ctx.normDateStr_("22/09/2026"), "2026-09-22");
  assert.equal(ctx.normDateStr_("22-09-2026"), "2026-09-22");
  assert.equal(ctx.normDateStr_(""), "");
  assert.equal(ctx.normDateStr_(null), "");
});
