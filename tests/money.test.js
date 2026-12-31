import test from "node:test";
import assert from "node:assert/strict";
import { parseOpeningBalanceCents, amountToCents, centsToAmount, normalizeCurrencyDecimals, moneyStep } from "../src/utils/money.js";

test("parses zero and valid opening amounts into exact minor units", () => {
  assert.equal(parseOpeningBalanceCents(""), 0);
  assert.equal(parseOpeningBalanceCents("0"), 0);
  assert.equal(parseOpeningBalanceCents("125"), 125000);
  assert.equal(parseOpeningBalanceCents("125.5"), 125500);
  assert.equal(parseOpeningBalanceCents("125.50"), 125500);
});

test("rejects negative, non-numeric, excessive-precision and oversized openings", () => {
  for (const value of ["-1", "abc", "1e3", "0x10", "1,000", "1.0001", "1000000000"]) {
    assert.equal(parseOpeningBalanceCents(value), null, `expected ${value} to be invalid`);
  }
});

test("per-currency precision: KWD 3, BDT 2, JPY 0 (no silent rounding)", () => {
  assert.equal(amountToCents("1.234", 3), 1234);
  assert.equal(amountToCents("1.234", 2), null);
  assert.equal(amountToCents("1.005", 2), null, "rejected, not rounded to 1.00/1.01");
  assert.equal(amountToCents("100", 0), 100000);
  assert.equal(amountToCents("100.5", 0), null);
  assert.equal(amountToCents("10.50", 2), 10500);
  assert.equal(parseOpeningBalanceCents("0.001", 3), 1);
  assert.equal(parseOpeningBalanceCents("0.001", 2), null);
  assert.equal(centsToAmount(1234), 1.234);
  assert.equal(normalizeCurrencyDecimals(1), null);
  assert.equal(normalizeCurrencyDecimals("3"), 3);
  assert.equal(moneyStep(0), "1");
  assert.equal(moneyStep(3), "0.001");
});
