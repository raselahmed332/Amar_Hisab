import test from "node:test";
import assert from "node:assert/strict";

import { STATUS_TONE, statusTone } from "../src/utils/loanStatus.js";

test("statusTone maps every loan status", () => {
  assert.equal(statusTone("active"), "info");
  assert.equal(statusTone("partial"), "warning");
  assert.equal(statusTone("paid"), "success");
  assert.equal(statusTone("overdue"), "danger");
});

test("statusTone falls back to neutral for unknown or missing status", () => {
  assert.equal(statusTone("cancelled"), "neutral");
  assert.equal(statusTone(undefined), "neutral");
  assert.equal(statusTone(null), "neutral");
  assert.equal(statusTone(""), "neutral");
});

test("STATUS_TONE covers exactly the four derived states", () => {
  assert.deepEqual(Object.keys(STATUS_TONE).sort(), ["active", "overdue", "paid", "partial"]);
});
