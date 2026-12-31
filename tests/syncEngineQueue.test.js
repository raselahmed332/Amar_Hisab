import test from "node:test";
import assert from "node:assert/strict";

import {
  clearQueuedMutations,
  queueOfflineMutation,
  getQueuedMutations,
  flushSyncQueue,
  canReplayQueuedOperation,
  getRequiredPermissionsForQueuedOperation,
} from "../src/utils/syncEngine.js";
import { readStoreValue, getSyncQueueSummary, retryFailedSyncOps } from "../src/utils/offlineDb.js";

test("a rejected operation is kept as failed and later operations still run", async () => {
  await clearQueuedMutations();
  const first = await queueOfflineMutation("addTransaction", { amount: 10, type: "Expense", walletId: "W1" }, { username: "casey" });
  await queueOfflineMutation("addTransaction", { amount: 20, type: "Expense", walletId: "W1" }, { username: "casey" });

  const result = await flushSyncQueue(async (operation, payload) => {
    if (payload.amount === 10) {
      return { status: "ERROR", code: "INVALID_AMOUNT", message: "Amount is invalid." };
    }
    return { status: "SUCCESS" };
  }, { username: "casey" });

  assert.deepEqual(result.map((item) => item.status), ["rejected", "done"]);
  const failed = await readStoreValue("syncQueue", first.id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.lastError, "Amount is invalid.");
  assert.equal(failed.lastErrorCode, "INVALID_AMOUNT");
  assert.deepEqual(await getQueuedMutations(), []);

  await clearQueuedMutations();
});

test("a retryable failure stays pending and preserves the original order", async () => {
  await clearQueuedMutations();
  const first = await queueOfflineMutation("addTransaction", { amount: 10, walletId: "W1" }, { username: "casey" });
  const second = await queueOfflineMutation("addTransaction", { amount: 20, walletId: "W1" }, { username: "casey" });

  const result = await flushSyncQueue(async () => {
    return { status: "ERROR", code: "NETWORK_ERROR", message: "offline" };
  }, { username: "casey" });

  assert.deepEqual(result.map((item) => item.status), ["retryable"]);
  const pending = await getQueuedMutations();
  assert.deepEqual(pending.map((item) => item.id), [first.id, second.id]);
  const retried = await readStoreValue("syncQueue", first.id);
  assert.equal(retried.status, "pending");
  assert.equal(retried.attempts, 1);

  const retriedRun = await flushSyncQueue(async () => ({ status: "SUCCESS" }), { username: "casey", force: true });
  assert.deepEqual(retriedRun.map((item) => item.status), ["done", "done"]);
  assert.deepEqual(await getQueuedMutations(), []);

  await clearQueuedMutations();
});

test("a retry waiting on backoff is skipped until forced", async () => {
  await clearQueuedMutations();
  const first = await queueOfflineMutation("addTransaction", { amount: 10, walletId: "W1" }, { username: "casey" });

  await flushSyncQueue(async () => ({ status: "ERROR", code: "NETWORK_ERROR", message: "offline" }), { username: "casey" });
  const waiting = await readStoreValue("syncQueue", first.id);
  assert.equal(waiting.status, "pending");
  assert.ok(Date.parse(waiting.nextAttemptAt) > Date.now(), "backoff timestamp must be in the future");

  let calls = 0;
  const skipped = await flushSyncQueue(async () => {
    calls += 1;
    return { status: "SUCCESS" };
  }, { username: "casey" });
  assert.deepEqual(skipped, []);
  assert.equal(calls, 0);

  const forced = await flushSyncQueue(async () => {
    calls += 1;
    return { status: "SUCCESS" };
  }, { username: "casey", force: true });
  assert.deepEqual(forced.map((item) => item.status), ["done"]);
  assert.equal(calls, 1);

  await clearQueuedMutations();
});

test("an auth failure does not discard or reorder the queue", async () => {
  await clearQueuedMutations();
  await queueOfflineMutation("addTransaction", { amount: 10, walletId: "W1" }, { username: "casey" });

  const result = await flushSyncQueue(async () => {
    return { status: "ERROR", code: "SESSION_EXPIRED", message: "expired" };
  }, { username: "casey" });

  assert.deepEqual(result.map((item) => item.status), ["auth"]);
  assert.equal((await getQueuedMutations()).length, 1);

  await clearQueuedMutations();
});

test("a success result is only persisted after the server confirms it", async () => {
  await clearQueuedMutations();
  await queueOfflineMutation("addWallet", { name: "Travel", currency: "BDT" }, { username: "casey" });

  const result = await flushSyncQueue(async () => {
    throw new TypeError("Failed to fetch");
  }, { username: "casey" });

  assert.deepEqual(result.map((item) => item.status), ["retryable"]);
  assert.equal((await getQueuedMutations()).length, 1);

  await clearQueuedMutations();
});

test("queue drains serialise concurrent flush requests", async () => {
  await clearQueuedMutations();
  for (let index = 0; index < 3; index += 1) {
    await queueOfflineMutation("addTransaction", { amount: index + 1, walletId: "W1" }, { username: "casey" });
  }
  let calls = 0;
  const runner = async () => {
    calls += 1;
    await Promise.resolve();
    return { status: "SUCCESS" };
  };

  const first = flushSyncQueue(runner, { username: "casey" });
  const second = flushSyncQueue(runner, { username: "casey" });
  assert.equal(first, second);

  const result = await first;
  assert.equal(calls, 3);
  assert.equal(result.length, 3);
  assert.deepEqual(await getQueuedMutations(), []);

  await clearQueuedMutations();
});

test("flush only replays the current user's queued operations", async () => {
  await clearQueuedMutations();
  await queueOfflineMutation("addTransaction", { amount: 10, walletId: "W1" }, { username: "casey" });
  await queueOfflineMutation("addTransaction", { amount: 20, walletId: "W1" }, { username: "bob" });

  const result = await flushSyncQueue(async () => ({ status: "SUCCESS" }), { username: "casey" });

  assert.equal(result.length, 1);
  const remaining = await getQueuedMutations();
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].actor, "bob");

  await clearQueuedMutations();
});

test("queue replay is ordered by createdAt rather than random record id", async () => {
  await clearQueuedMutations();
  await queueOfflineMutation("addTransaction", { amount: 3, walletId: "W1" }, {
    username: "casey",
    id: "op-c",
    createdAt: "2026-01-03T00:00:00.000Z",
  });
  await queueOfflineMutation("addTransaction", { amount: 1, walletId: "W1" }, {
    username: "casey",
    id: "op-a",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  await queueOfflineMutation("addTransaction", { amount: 2, walletId: "W1" }, {
    username: "casey",
    id: "op-b",
    createdAt: "2026-01-02T00:00:00.000Z",
  });

  const seen = [];
  await flushSyncQueue(async (operation, payload) => {
    seen.push(payload.amount);
    return { status: "SUCCESS" };
  }, { username: "casey" });

  assert.deepEqual(seen, [1, 2, 3]);

  await clearQueuedMutations();
});

test("a forced flush becomes the active drain so later callers join it", async () => {
  await clearQueuedMutations();
  await queueOfflineMutation("addTransaction", { amount: 1, walletId: "W1" }, { username: "casey" });

  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const runner = async () => {
    await gate;
    return { status: "SUCCESS" };
  };

  const first = flushSyncQueue(runner, { username: "casey" });
  const forced = flushSyncQueue(runner, { username: "casey", force: true });
  const third = flushSyncQueue(runner, { username: "casey" });

  // The forced drain must already be the shared slot, otherwise a third caller
  // would start a parallel drain while the forced one is running.
  assert.equal(third, forced);

  release();
  await Promise.all([first, forced, third]);

  await clearQueuedMutations();
});

test("a repeat save with the same clientId is deduplicated in the queue", async () => {
  await clearQueuedMutations();
  const first = await queueOfflineMutation("addTransaction", { amount: 10, clientId: "client-77", walletId: "W1" }, { username: "casey" });
  const second = await queueOfflineMutation("addTransaction", { amount: 10, clientId: "client-77", walletId: "W1" }, { username: "casey" });

  assert.equal(second.deduped, true);
  assert.equal(second.id, first.id);
  assert.equal((await getQueuedMutations()).length, 1);

  await clearQueuedMutations();
});

test("ADMIN replays with full role access even when an old snapshot has no permission list", () => {
  assert.equal(canReplayQueuedOperation(
    "addWallet",
    { username: "root", role: "Admin", permissions: [], walletAccess: [] },
    { username: "root", name: "Travel", currency: "BDT" },
  ), true);
  assert.equal(canReplayQueuedOperation(
    "addWallet",
    { username: "root", role: "USER", permissions: [], walletAccess: [] },
    { username: "root", name: "Travel", currency: "BDT" },
  ), false);
});

test("replay requires access to every wallet a transfer touches", () => {
  const user = {
    username: "casey",
    role: "USER",
    permissions: ["TRANSFER_MONEY"],
    walletAccess: ["W1"],
  };
  const payload = {
    username: "casey",
    type: "Transfer",
    fromWalletId: "W1",
    toWalletId: "W2",
    fromAmount: 10,
  };

  assert.equal(canReplayQueuedOperation("addTransaction", user, payload), false);
  assert.equal(canReplayQueuedOperation("addTransaction", { ...user, walletAccess: ["W1", "W2"] }, payload), true);
});

test("an explicitly empty wallet list cannot replay a wallet operation", () => {
  const user = { username: "casey", role: "USER", permissions: ["ADD_WALLET"], walletAccess: [] };
  assert.equal(canReplayQueuedOperation("addWallet", user, { username: "casey", walletId: "W1" }), false);
});

test("unknown or unmapped queued operations are rejected by default", () => {
  assert.equal(canReplayQueuedOperation("mysteryOperation", {
    username: "root",
    role: "Admin",
    permissions: [],
    walletAccess: ["W1"],
  }, { username: "root", walletId: "W1" }), false);
  assert.deepEqual(getRequiredPermissionsForQueuedOperation("mysteryOperation"), []);
});

test("transaction replay permissions match the transaction type", () => {
  const user = { username: "casey", role: "USER", permissions: ["ADD_INCOME"], walletAccess: ["W1"] };
  assert.equal(canReplayQueuedOperation("addTransaction", user, {
    username: "casey", type: "Income", walletId: "W1", amount: 1,
  }), true);
  assert.equal(canReplayQueuedOperation("addTransaction", user, {
    username: "casey", type: "Expense", walletId: "W1", amount: 1,
  }), false);
  assert.equal(canReplayQueuedOperation("addTransaction", { ...user, permissions: ["BANK_OPERATIONS"] }, {
    username: "casey", type: "Bank Operation", walletId: "W1", amount: 1,
  }), true);
});

test("the queue summary reports pending/rejected writes and manual retry re-queues them", async () => {
  await clearQueuedMutations();
  await queueOfflineMutation("addTransaction", { amount: 10, walletId: "W1" }, { username: "casey" });
  await queueOfflineMutation("addTransaction", { amount: 20, walletId: "W1" }, { username: "casey" });

  await flushSyncQueue(async (operation, payload) => {
    if (payload.amount === 20) {
      return { status: "ERROR", code: "AMOUNT_TOO_LARGE", message: "too big" };
    }
    return { status: "SUCCESS" };
  }, { username: "casey" });

  const summary = await getSyncQueueSummary("casey");
  assert.equal(summary.failed, 1);
  assert.equal(summary.pending, 0);
  assert.equal(summary.failedItems.length, 1);
  assert.equal(summary.failedItems[0].operation, "addTransaction");
  assert.equal(summary.failedItems[0].error, "too big");
  assert.equal(summary.failedItems[0].code, "AMOUNT_TOO_LARGE");

  const retried = await retryFailedSyncOps("casey");
  assert.equal(retried, 1);
  const after = await getSyncQueueSummary("casey");
  assert.equal(after.pending, 1);
  assert.equal(after.failed, 0);

  await clearQueuedMutations();
});

test("a failed write for another user is not counted or retried", async () => {
  await clearQueuedMutations();
  await queueOfflineMutation("addTransaction", { amount: 5, walletId: "W1" }, { username: "alex" });
  await flushSyncQueue(async () => ({ status: "ERROR", code: "VALIDATION_ERROR", message: "nope" }), { username: "alex" });

  const casey = await getSyncQueueSummary("casey");
  assert.equal(casey.failed, 0);
  assert.equal(await retryFailedSyncOps("casey"), 0);

  await clearQueuedMutations();
});
