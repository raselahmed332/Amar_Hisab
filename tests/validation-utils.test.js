import test from "node:test";
import assert from "node:assert/strict";
import {
  AMOUNT_POSITIVE_MESSAGE,
  AMOUNT_REQUIRED_MESSAGE,
  AMOUNT_TOAST_MESSAGE,
  applyError,
  dateBeforeError,
  integerRangeError,
  isDateFieldValue,
  isMissingOrNonPositiveAmount,
  isPositiveDecimalText,
  positiveAmountError,
  requiredError,
  requiredTextError,
  setPositiveAmountError,
  setRequiredError,
} from "../src/utils/validation.js";

// The helpers must keep the exact messages and conditions the forms inlined,
// including where forms differed from each other.

test("required helpers keep falsy/trim semantics and applyError deletes", () => {
  assert.equal(requiredError("", "msg"), "msg");
  assert.equal(requiredError(0, "msg"), "msg");
  assert.equal(requiredError("x", "msg"), "");
  assert.equal(requiredTextError("   ", "msg"), "msg");
  assert.equal(requiredTextError(" x ", "msg"), "");
  const errors = { wallet: "old", other: "keep" };
  setRequiredError(errors, "wallet", "W1", "Wallet নির্বাচন করুন।");
  assert.deepEqual(errors, { other: "keep" });
  setRequiredError(errors, "wallet", "", "Wallet নির্বাচন করুন।");
  assert.equal(errors.wallet, "Wallet নির্বাচন করুন।");
  applyError(errors, "wallet", "");
  assert.equal("wallet" in errors, false);
});

test("positiveAmountError: required, then finite/positive, then max", () => {
  assert.equal(positiveAmountError(""), AMOUNT_REQUIRED_MESSAGE);
  assert.equal(positiveAmountError(0), AMOUNT_REQUIRED_MESSAGE);
  assert.equal(positiveAmountError("0"), AMOUNT_POSITIVE_MESSAGE);
  assert.equal(positiveAmountError("-1"), AMOUNT_POSITIVE_MESSAGE);
  assert.equal(positiveAmountError("abc"), AMOUNT_POSITIVE_MESSAGE);
  assert.equal(positiveAmountError("Infinity"), AMOUNT_POSITIVE_MESSAGE);
  assert.equal(positiveAmountError("10"), "");
  assert.equal(positiveAmountError("10", { max: 5, maxMessage: "too much" }), "too much");
  assert.equal(positiveAmountError("10", { max: undefined, maxMessage: "too much" }), "");
  assert.equal(
    positiveAmountError("", { required: "কিস্তির পরিমাণ লিখুন।", positive: "পরিমাণ ০-এর বেশি হতে হবে।" }),
    "কিস্তির পরিমাণ লিখুন।",
  );
  const errors = { amount: "old" };
  setPositiveAmountError(errors, "amount", "10");
  assert.deepEqual(errors, {});
});

test("integerRangeError keeps parseInt semantics and optional mode", () => {
  const rounds = { required: "রাউন্ড সংখ্যা লিখুন।", range: "range", min: 1, max: 1000 };
  assert.equal(integerRangeError("", rounds), "রাউন্ড সংখ্যা লিখুন।");
  assert.equal(integerRangeError("0", rounds), "range");
  assert.equal(integerRangeError("1001", rounds), "range");
  assert.equal(integerRangeError("3.9", rounds), "");
  assert.equal(integerRangeError("abc", rounds), "range");
  const dueDay = { range: "range", min: 1, max: 31 };
  assert.equal(integerRangeError("31", dueDay), "");
  assert.equal(integerRangeError("32", dueDay), "range");
});

test("dateBeforeError only fires for a present earlier date", () => {
  assert.equal(dateBeforeError("", "2027-01-02", "msg"), "");
  assert.equal(dateBeforeError("2027-01-01", "2027-01-02", "msg"), "msg");
  assert.equal(dateBeforeError("2027-01-02", "2027-01-02", "msg"), "");
  assert.equal(dateBeforeError("2027-01-03", undefined, "msg"), "");
});

test("toast amount check is the verbatim missing/non-positive test", () => {
  assert.equal(AMOUNT_TOAST_MESSAGE, "সঠিক পরিমাণ লিখুন!");
  assert.equal(isMissingOrNonPositiveAmount(""), true);
  assert.equal(isMissingOrNonPositiveAmount("0"), true);
  assert.equal(isMissingOrNonPositiveAmount("-2"), true);
  assert.equal(isMissingOrNonPositiveAmount("2"), false);
  // Historical quirk, preserved: Number("abc") <= 0 is false.
  assert.equal(isMissingOrNonPositiveAmount("abc"), false);
});

test("shop-ledger date/decimal predicates match the inline regexes", () => {
  assert.equal(isDateFieldValue("2027-01-01"), true);
  assert.equal(isDateFieldValue("2027-1-1"), false);
  assert.equal(isDateFieldValue(""), false);
  assert.equal(isPositiveDecimalText("1.234"), true);
  assert.equal(isPositiveDecimalText(" 1.2 "), true);
  assert.equal(isPositiveDecimalText("0"), false);
  assert.equal(isPositiveDecimalText("0.000"), false);
  assert.equal(isPositiveDecimalText("1.2345"), false);
  assert.equal(isPositiveDecimalText("-1"), false);
  assert.equal(isPositiveDecimalText(""), false);
});
