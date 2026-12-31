"use strict";

// Load/performance simulation against the in-memory Apps Script mock.
//
// IMPORTANT: this measures local algorithmic cost only. The mock sheet is a
// JS array, so these numbers say NOTHING about real Google Sheets API
// latency, Apps Script quotas/execution limits, LockService contention, or
// network transfer time. Treat any super-linear growth seen here as a lower
// bound on the real-world cost, not an estimate of it.
//
// Timings are logged as `LOAD {...}` JSON lines so a run can be compared
// across machines/commits. Assertions are correctness + generous ceilings
// (no tight timing asserts: CI machines vary), keeping runtime < ~2 min.

const test = require("node:test");
const assert = require("node:assert");
const {
  seedV2LegacyContext, registerWallet, addAccountRow, addUser, walletSheet,
} = require("./v2-fixture.js");

const metrics = [];
function record(name, ms, extra = {}) {
  const row = { name, ms: Math.round(ms * 10) / 10, ...extra };
  metrics.push(row);
  console.log("LOAD " + JSON.stringify(row));
  return row;
}
function timed(name, fn, extra = {}) {
  const t0 = process.hrtime.bigint();
  const out = fn();
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  record(name, ms, extra);
  return { out, ms };
}
const mb = (n) => Math.round((n / 1048576) * 10) / 10;
function mem(name) {
  const m = process.memoryUsage();
  record(name, 0, { rssMB: mb(m.rss), heapUsedMB: mb(m.heapUsed), heapTotalMB: mb(m.heapTotal) });
}

// Deterministic pseudo-random-ish amounts without a seeded RNG dependency.
function seedTransactions(ctx, walletId, from, count) {
  const sheet = walletSheet(ctx, walletId, "Transactions");
  let income = 0, expense = 0;
  for (let i = from; i < from + count; i++) {
    const isIncome = i % 2 === 0;
    const amount = isIncome ? 10 + (i % 7) : 1 + (i % 5);
    if (isIncome) income += amount; else expense += amount;
    const day = String((i % 28) + 1).padStart(2, "0");
    sheet.appendRow([
      "load-" + i, "2026-01-" + day, isIncome ? "Income" : "Expense", "BDT",
      i % 3 === 0 ? "Bank" : "Cash", isIncome ? "Salary" : "Food", "",
      "load seed " + i, amount, "", "admin", "01-Jan-2026 00:00",
    ]);
  }
  ctx.cacheClear_("txns");
  return { income, expense };
}

test("LOAD: 5000 txns — getInitialData / report / balance scaling", () => {
  const ctx = seedV2LegacyContext(); // W001 Cash 1000 Bank 5000, W002 0/0
  mem("memory:start");
  let seeded = 0, income = 0, expense = 0;

  for (const target of [1000, 2500, 5000]) {
    const seed = timed(`seed to ${target} txns`, () =>
      seedTransactions(ctx, "W001", seeded, target - seeded), { txns: target });
    income += seed.out.income; expense += seed.out.expense; seeded = target;

    // Cold read paths: clear the txn cache before each measurement.
    ctx.cacheClear_("txns");
    const initial = timed(`getInitialData cold @${target}`, () => ctx.getInitialData("admin"), { txns: target });
    assert.equal(initial.out.status, "SUCCESS");
    assert.equal(initial.out.transactions.length, target);
    const payloadBytes = Buffer.byteLength(JSON.stringify(initial.out));
    record(`getInitialData payload @${target}`, 0, { bytes: payloadBytes, kb: Math.round(payloadBytes / 102.4) / 10 });

    ctx.cacheClear_("txns");
    const warm = timed(`getInitialData warm @${target}`, () => ctx.getInitialData("admin"), { txns: target });
    assert.equal(warm.out.transactions.length, target);

    ctx.cacheClear_("txns");
    const report = timed(`getReport monthly cold @${target}`, () =>
      ctx.getReport("admin", "W001", "monthly", "2026-01"), { txns: target });
    assert.equal(report.out.status, "SUCCESS", report.out.message);
    assert.equal(report.out.transactionCount, target);
    assert.equal(report.out.totalIncome, income);
    assert.equal(report.out.totalExpense, expense);

    ctx.cacheClear_("txns");
    const bal = timed(`getAccountBalance_ Cash+Bank cold @${target}`, () =>
      ctx.getAccountBalance_("W001", "Cash") + ctx.getAccountBalance_("W001", "Bank"), { txns: target });
    assert.equal(bal.out, 6000 + income - expense);

    // Repeated balance calls (the pattern addTransaction uses per write).
    const reps = 50;
    timed(`getAccountBalance_ x${reps} @${target}`, () => {
      for (let i = 0; i < reps; i++) ctx.getAccountBalance_("W001", "Bank");
    }, { txns: target, perCallMs: null });
  }
  mem("memory:after-5000-reads");
});

test("LOAD: add 500 transactions on top of 5000 (write path growth)", () => {
  const ctx = seedV2LegacyContext();
  seedTransactions(ctx, "W001", 0, 5000);
  const before = ctx.getAccountBalance_("W001", "Bank");

  const chunkMs = [];
  const total = timed("addTransaction x500 @5000 existing", () => {
    for (let chunk = 0; chunk < 5; chunk++) {
      const t0 = process.hrtime.bigint();
      for (let i = 0; i < 100; i++) {
        const n = chunk * 100 + i;
        const res = ctx.addTransaction({
          user: "admin", type: "Income", walletId: "W001", account: "Bank",
          amount: 1, date: "2026-02-01", sourceCategory: "Salary",
          description: "load add " + n, clientId: "load-add-" + n,
        });
        assert.equal(res.status, "SUCCESS", res.message);
      }
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      chunkMs.push(Math.round(ms));
      record(`addTransaction chunk ${chunk + 1}/5 (100 txns, ledger ${5000 + chunk * 100}->${5100 + chunk * 100})`, ms);
    }
  });
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), before + 500);
  assert.equal(walletSheet(ctx, "W001", "Transactions")._rows().length, 1 + 5500);
  record("addTransaction summary", total.ms, {
    perTxnMs: Math.round((total.ms / 500) * 100) / 100,
    firstChunkMs: chunkMs[0], lastChunkMs: chunkMs[chunkMs.length - 1],
    growthRatio: Math.round((chunkMs[chunkMs.length - 1] / Math.max(chunkMs[0], 0.01)) * 100) / 100,
  });
  mem("memory:after-500-adds");
});

test("LOAD: backup export size/time with 5500 txns", () => {
  const ctx = seedV2LegacyContext();
  seedTransactions(ctx, "W001", 0, 5500);
  ctx.cacheClear_("txns");
  const exp = timed("getBackupData cold @5500 txns", () => ctx.getBackupData("admin"));
  assert.equal(exp.out.status, "SUCCESS", exp.out.message);
  assert.equal(exp.out.preview.transactions, 5500);
  const ser = timed("backup JSON.stringify", () => JSON.stringify(exp.out));
  const bytes = Buffer.byteLength(ser.out);
  record("backup size", 0, { bytes, kb: Math.round(bytes / 102.4) / 10, mb: mb(bytes) });
  const parse = timed("backup JSON.parse", () => JSON.parse(ser.out));
  assert.equal(parse.out.transactions.length, 5500);
  mem("memory:after-backup");
});

test("LOAD: 20 wallets x 50 users access checks", () => {
  const ctx = seedV2LegacyContext(); // W001, W002 already
  const walletIds = ["W001", "W002"];
  timed("register 18 more wallets (20 total)", () => {
    for (let i = 3; i <= 20; i++) {
      const id = "W" + String(i).padStart(3, "0");
      registerWallet(ctx, { walletId: id, name: "Wallet " + i, currency: "BDT", status: "Active" });
      addAccountRow(ctx, id, ["Cash", id, "AT-CASH", "Cash", "BDT", 100, "Active", "t", "t"]);
      seedTransactions(ctx, id, 0, 100); // 100 txns per extra wallet
      walletIds.push(id);
    }
  });
  // 50 users, each granted a rotating subset of 5 wallets.
  timed("create 50 users (5-wallet access each)", () => {
    for (let u = 0; u < 50; u++) {
      const access = Array.from({ length: 5 }, (_, k) => walletIds[(u + k) % 20]);
      addUser(ctx, "loaduser" + u, "User", access,
        JSON.stringify(["VIEW_DASHBOARD", "VIEW_TRANSACTIONS", "VIEW_REPORTS", "ADD_INCOME", "ADD_EXPENSE"]));
    }
  });
  ctx.cacheClear_("user"); ctx.cacheClear_("wallets"); ctx.cacheClear_("walletAccess");

  const checks = timed("authorize_ 50 users x 20 wallets (1000 checks)", () => {
    let allowed = 0, denied = 0;
    for (let u = 0; u < 50; u++) {
      for (const wid of walletIds) {
        const err = ctx.authorize_("loaduser" + u, "VIEW_TRANSACTIONS", [wid]);
        if (err) denied++; else allowed++;
      }
    }
    return { allowed, denied };
  });
  assert.equal(checks.out.allowed, 250);
  assert.equal(checks.out.denied, 750);
  record("authorize_ per-check", checks.ms / 1000, { checks: 1000 });

  const lists = timed("getWallets x50 users", () => {
    for (let u = 0; u < 50; u++) {
      assert.equal(ctx.getWallets("loaduser" + u).length, 5);
    }
  });
  record("getWallets per-user", lists.ms / 50, { users: 50 });

  const adminInitial = timed("getInitialData admin (20 wallets, 1800 txns)", () => ctx.getInitialData("admin"));
  assert.equal(adminInitial.out.status, "SUCCESS");
  assert.equal(adminInitial.out.wallets.length, 20);
  assert.equal(adminInitial.out.transactions.length, 1800);
  record("admin initial payload", 0, { kb: Math.round(Buffer.byteLength(JSON.stringify(adminInitial.out)) / 102.4) / 10 });

  const userInitial = timed("getInitialData user x10 (5 wallets each)", () => {
    for (let u = 0; u < 10; u++) {
      const r = ctx.getInitialData("loaduser" + u);
      assert.equal(r.status, "SUCCESS");
      assert.equal(r.wallets.length, 5);
    }
  });
  record("user getInitialData per-call", userInitial.ms / 10, { calls: 10 });
  mem("memory:after-20w-50u");
});

test("LOAD: offline sync 200 ops (5 batches of 40, the SYNC_BATCH_MAX_OPS cap)", () => {
  const ctx = seedV2LegacyContext();
  seedTransactions(ctx, "W001", 0, 5000);
  const before = ctx.getAccountBalance_("W001", "Cash");

  // A single 200-op batch must be refused by the cap, not silently truncated.
  const oversized = Array.from({ length: 200 }, (_, i) => ({
    id: "big-" + i, action: "addTransaction",
    params: [{ type: "Income", walletId: "W001", account: "Cash", amount: 1, date: "2026-02-02", requestId: "load-sync-big-" + i }],
  }));
  const refused = ctx.syncBatchAction(oversized, "admin");
  assert.equal(refused.status, "ERROR");
  record("syncBatch 200-op single batch refused (cap=40)", 0, { code: refused.code || null });

  const batchMs = [];
  const total = timed("syncBatch 200 ops as 5x40 @5000 existing", () => {
    for (let b = 0; b < 5; b++) {
      const ops = Array.from({ length: 40 }, (_, i) => {
        const n = b * 40 + i;
        return {
          id: "op-" + n, action: "addTransaction",
          params: [{ type: "Income", walletId: "W001", account: "Cash", amount: 1, date: "2026-02-02", description: "offline " + n, requestId: "load-sync-" + n }],
        };
      });
      const t0 = process.hrtime.bigint();
      const res = ctx.syncBatchAction(ops, "admin");
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      batchMs.push(Math.round(ms));
      assert.equal(res.status, "SUCCESS", res.message);
      assert.ok(res.results.every((r) => r.status === "SUCCESS"),
        JSON.stringify(res.results.filter((r) => r.status !== "SUCCESS")));
      record(`syncBatch batch ${b + 1}/5 (40 ops, ledger ${5000 + b * 40}->${5040 + b * 40})`, ms);
    }
  });
  assert.equal(ctx.getAccountBalance_("W001", "Cash"), before + 200);

  // Replay the same 200 ops: idempotency must hold at volume, no double-post.
  const replay = timed("syncBatch replay same 200 ops (idempotent)", () => {
    for (let b = 0; b < 5; b++) {
      const ops = Array.from({ length: 40 }, (_, i) => {
        const n = b * 40 + i;
        return {
          id: "op-" + n, action: "addTransaction",
          params: [{ type: "Income", walletId: "W001", account: "Cash", amount: 1, date: "2026-02-02", description: "offline " + n, requestId: "load-sync-" + n }],
        };
      });
      const res = ctx.syncBatchAction(ops, "admin");
      assert.equal(res.status, "SUCCESS", res.message);
    }
  });
  assert.equal(ctx.getAccountBalance_("W001", "Cash"), before + 200, "replay must not double-post");
  record("syncBatch summary", total.ms, {
    perOpMs: Math.round((total.ms / 200) * 100) / 100,
    firstBatchMs: batchMs[0], lastBatchMs: batchMs[batchMs.length - 1],
    replayMs: Math.round(replay.ms),
  });
  mem("memory:after-sync-200");
});
