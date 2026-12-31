import test from "node:test";
import assert from "node:assert/strict";

import { buildTransactionEntryPayload } from "../src/utils/transactionEntry.js";

const values = {
  walletId: "w1",
  currency: "BDT",
  account: "cash",
  category: "Salary",
  whereVendor: "Market",
  description: "May salary",
  amount: "1000",
  date: "2026-05-01",
  note: "note",
  clientId: "c1",
};

test("income payload maps the category to sourceCategory and omits vendor", () => {
  const payload = buildTransactionEntryPayload("income", values);

  assert.deepEqual(payload, {
    type: "Income",
    walletId: "w1",
    currency: "BDT",
    account: "cash",
    sourceCategory: "Salary",
    description: "May salary",
    amount: "1000",
    date: "2026-05-01",
    note: "note",
    clientId: "c1",
  });
  assert.equal("whereVendor" in payload, false);
});

test("expense payload is the same transaction shape with its vendor", () => {
  const payload = buildTransactionEntryPayload("expense", {
    ...values,
    category: "Food",
    whereVendor: "Cafe",
  });

  assert.equal(payload.type, "Expense");
  assert.equal(payload.sourceCategory, "Food");
  assert.equal(payload.whereVendor, "Cafe");
  assert.equal(payload.account, "cash");
});

test("expense vendor defaults to an empty string", () => {
  const { whereVendor, ...noVendor } = values;
  void whereVendor;

  assert.equal(buildTransactionEntryPayload("expense", noVendor).whereVendor, "");
});

test("both variants carry the idempotency client id verbatim", () => {
  assert.equal(buildTransactionEntryPayload("income", values).clientId, "c1");
  assert.equal(buildTransactionEntryPayload("expense", values).clientId, "c1");
});

test("unknown variants are rejected instead of silently becoming income", () => {
  assert.throws(() => buildTransactionEntryPayload("transfer", values), /Unknown transaction entry variant/);
  assert.throws(() => buildTransactionEntryPayload(undefined, values), /Unknown transaction entry variant/);
});

test("categories come from the caller (DB) and are never replaced by hardcoded fallbacks", () => {
  const custom = buildTransactionEntryPayload("expense", {
    ...values,
    category: "Travel Advance",
  });
  assert.equal(custom.sourceCategory, "Travel Advance");
  assert.equal(buildTransactionEntryPayload("income", { ...values, category: "" }).sourceCategory, "");
});
