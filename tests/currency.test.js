import test from "node:test";
import assert from "node:assert/strict";

// utils/currency.js imports api.js, which reads localStorage at module scope.
if (typeof globalThis.localStorage === "undefined") {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
}

const { formatMoney, currencyPrefix } = await import("../src/utils/currency.js");

test("formatMoney formats numbers without hardcoded business currency fallback", () => {
  assert.equal(formatMoney(1234.56, "BDT"), "BDT 1,234.56");
  assert.equal(formatMoney(0, "SAR"), "SAR 0.00");
});

test("formatMoney handles unknown or missing currency safely", () => {
  assert.equal(formatMoney(10, "XYZ"), "XYZ 10.00");
  assert.equal(formatMoney(10), "10.00");
  assert.equal(formatMoney(10, "BDT", { withSymbol: false }), "10.00");
});

test("currencyPrefix uses configured/unknown code prefix only (no static symbol map)", () => {
  assert.equal(currencyPrefix("BDT"), "BDT ");
  assert.equal(currencyPrefix("XYZ"), "XYZ ");
  assert.equal(currencyPrefix(""), "");
  assert.equal(`${currencyPrefix("BDT")}******`, "BDT ******");
});

test("formatMoney renders per-currency precision 0/2/3", () => {
  assert.equal(formatMoney(1234, "JPY", { decimals: 0 }), "JPY 1,234");
  assert.equal(formatMoney(1.234, "KWD", { decimals: 3 }), "KWD 1.234");
  assert.equal(formatMoney(1.2, "KWD", { decimals: 3 }), "KWD 1.200");
  assert.equal(formatMoney(10.5, "BDT", { decimals: 2 }), "BDT 10.50");
  // Unknown currency without configured precision keeps historical 2dp.
  assert.equal(formatMoney(10.5, "XYZ"), "XYZ 10.50");
});
