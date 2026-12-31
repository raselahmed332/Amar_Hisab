"use strict";

// The offline queue drains through syncBatch. These tests hit the handler
// directly, which is the part that decides what a batch is allowed to do and
// how each operation's result is reported. Session resolution and the script
// lock are the router's job and are covered by the existing router tests.

const test = require("node:test");
const assert = require("node:assert/strict");
const { seedV2LegacyContext, walletSheet } = require("./v2-fixture.js");

function setup(users) {
  const ctx = seedV2LegacyContext({ w1Bank: 5000 });
  if (users) {
    const sheet = ctx.getUsersSheet_();
    sheet._setRows([ctx.USER_HEADERS]);
    users.forEach((row) => sheet.appendRow(row));
    ctx.cacheClear_("user");
  }
  return ctx;
}

function walletRows(ctx) {
  return walletSheet(ctx, "W001", "Transactions")._rows();
}

test("a batch replays valid operations in order and reports one result each", () => {
  const ctx = setup();
  const res = ctx.syncBatchAction([
    {
      id: "op-1",
      action: "addTransaction",
      params: [{
        type: "Expense", walletId: "W001", account: "Cash", amount: 10,
        date: "2026-10-10", sourceCategory: "Food", requestId: "req-1",
      }],
    },
    {
      id: "op-2",
      action: "addTransaction",
      params: [{
        type: "Income", walletId: "W001", account: "Cash", amount: 25,
        date: "2026-10-10", sourceCategory: "Salary", requestId: "req-2",
      }],
    },
  ], "admin");

  assert.equal(res.status, "SUCCESS", res.message);
  assert.equal(res.results.map((item) => item.id).join(","), "op-1,op-2");
  assert.equal(res.results.map((item) => item.status).join(","), "SUCCESS,SUCCESS");
  const rows = walletRows(ctx);
  assert.equal(rows.at(-2)[8], 10);
  assert.equal(rows.at(-1)[8], 25);
});

test("the caller is bound from the session and a forged payload user is ignored", () => {
  const ctx = setup();
  const res = ctx.syncBatchAction([{
    id: "op-1",
    action: "addTransaction",
    params: [{
      user: "attacker", type: "Expense", walletId: "W001", account: "Cash",
      amount: 5, date: "2026-10-10", sourceCategory: "Food", requestId: "req-forged",
    }],
  }], "admin");

  assert.equal(res.results[0].status, "SUCCESS", res.results[0].message);
  assert.equal(walletRows(ctx).at(-1)[10], "admin");
});

test("retrying the same request id is idempotent and a changed payload is refused", () => {
  const ctx = setup();
  const before = walletRows(ctx).length;
  const op = {
    id: "op-1",
    action: "addTransaction",
    params: [{
      type: "Expense", walletId: "W001", account: "Cash", amount: 10,
        date: "2026-10-10", sourceCategory: "Food", requestId: "req-same",
    }],
  };

  const first = ctx.syncBatchAction([op], "admin");
  assert.equal(first.results[0].status, "SUCCESS");

  // An identical retry (the common case after a lost response) must not write
  // a second row. The handler reports SUCCESS for an already-applied request.
  const second = ctx.syncBatchAction([op], "admin");
  assert.equal(second.results[0].status, "SUCCESS");
  assert.equal(walletRows(ctx).length, before + 1);

  // Reusing the request id for a DIFFERENT payload is a client bug and must be
  // reported, never silently applied as a second transaction.
  const changed = {
    id: "op-2",
    action: "addTransaction",
    params: [{
      type: "Expense", walletId: "W001", account: "Cash", amount: 11,
        date: "2026-10-10", sourceCategory: "Food", requestId: "req-same",
    }],
  };
  const third = ctx.syncBatchAction([changed], "admin");
  assert.equal(third.results[0].status, "ERROR");
  assert.equal(third.results[0].code, "DUPLICATE_REQUEST");
  assert.equal(walletRows(ctx).length, before + 1);
});

test("one failing operation does not stop the rest of the batch", () => {
  const ctx = setup();
  const before = walletRows(ctx).length;
  const res = ctx.syncBatchAction([
    {
      id: "bad",
      action: "addTransaction",
      params: [{
        type: "Expense", walletId: "W001", account: "Nope", amount: 10,
        date: "2026-10-10", requestId: "req-bad",
      }],
    },
    {
      id: "good",
      action: "addTransaction",
      params: [{
        type: "Expense", walletId: "W001", account: "Cash", amount: 7,
        date: "2026-10-10", sourceCategory: "Food", requestId: "req-good",
      }],
    },
  ], "admin");

  assert.equal(res.results[0].id, "bad");
  assert.equal(res.results[0].status, "ERROR");
  assert.equal(res.results[0].code, "ACCOUNT_NOT_FOUND");
  assert.equal(res.results[1].status, "SUCCESS");
  assert.equal(walletRows(ctx).length, before + 1);
});

test("administrative and unknown actions are refused inside a batch", () => {
  const ctx = setup();
  const res = ctx.syncBatchAction([
    { id: "u1", action: "addUser", params: ["Name", "bob", "word1234", "USER", [], [], "admin"] },
    { id: "x1", action: "deleteEverything", params: [] },
    {
      id: "ok",
      action: "addTransaction",
      params: [{
        type: "Expense", walletId: "W001", account: "Cash", amount: 3,
        date: "2026-10-10", sourceCategory: "Food", requestId: "req-ok",
      }],
    },
  ], "admin");

  assert.equal(res.results[0].code, "UNKNOWN_ACTION");
  assert.equal(res.results[1].code, "UNKNOWN_ACTION");
  assert.equal(res.results[2].status, "SUCCESS");
});

test("invalid params, missing ids and duplicate ids are reported per operation", () => {
  const ctx = setup();
  const before = walletRows(ctx).length;
  const res = ctx.syncBatchAction([
    { action: "addTransaction", params: [{}] },
    { id: "p1", action: "addTransaction", params: ["not an object"] },
    {
      id: "dup",
      action: "addTransaction",
      params: [{
        type: "Expense", walletId: "W001", account: "Cash", amount: 1,
        date: "2026-10-10", sourceCategory: "Food", requestId: "req-dup",
      }],
    },
    {
      id: "dup",
      action: "addTransaction",
      params: [{
        type: "Expense", walletId: "W001", account: "Cash", amount: 2,
        date: "2026-10-10", sourceCategory: "Food", requestId: "req-dup-2",
      }],
    },
  ], "admin");

  assert.equal(res.results[0].status, "ERROR");
  assert.equal(res.results[0].code, "INVALID_PARAMS");
  assert.equal(res.results[1].status, "ERROR");
  assert.equal(res.results[1].code, "INVALID_PARAMS");
  assert.equal(res.results[2].status, "SUCCESS");
  assert.equal(res.results[3].status, "ERROR");
  assert.equal(res.results[3].code, "INVALID_PARAMS");
  assert.equal(walletRows(ctx).length, before + 1);
});

test("a user without the required permission cannot replay a batch operation", () => {
  const ctx = setup([
    ["admin", "Admin", "x", "Admin", "Active", "[]", "[]", "", "", "", "", "", 0],
    ["casey", "Casey", "x", "USER", "Active", "[]", "[\"W001\"]", "", "", "", "", "", 0],
  ]);
  const baseline = walletRows(ctx).length;
  const res = ctx.syncBatchAction([{
    id: "op-1",
    action: "addTransaction",
    params: [{
      type: "Income", walletId: "W001", account: "Cash", amount: 4,
        date: "2026-10-10", sourceCategory: "Salary", requestId: "req-casey",
    }],
  }], "casey");

  assert.equal(res.results[0].status, "ERROR");
  assert.equal(res.results[0].code, "PERMISSION_DENIED");
  assert.equal(walletRows(ctx).length, baseline);
});

test("an empty or oversized batch is refused before anything runs", () => {
  const ctx = setup();
  const baseline = walletRows(ctx).length;
  assert.equal(ctx.syncBatchAction([], "admin").code, "INVALID_PARAMS");
  assert.equal(ctx.syncBatchAction(null, "admin").code, "INVALID_PARAMS");

  const tooMany = Array.from({ length: 41 }, (_, i) => ({ id: "op-" + i, action: "addTransaction", params: [] }));
  assert.equal(ctx.syncBatchAction(tooMany, "admin").code, "INVALID_PARAMS");
  assert.equal(walletRows(ctx).length, baseline);
});

test("a batch without a caller is rejected", () => {
  const ctx = setup();
  const baseline = walletRows(ctx).length;
  const res = ctx.syncBatchAction([{ id: "op-1", action: "addTransaction", params: [] }], "");
  assert.equal(res.code, "AUTH_REQUIRED");
  assert.equal(walletRows(ctx).length, baseline);
});
