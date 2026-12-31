import test from "node:test";
import assert from "node:assert/strict";

import {
  clearQueuedMutations,
  queueOfflineMutation,
  getQueuedMutations,
  flushSyncQueue,
  isNetworkOfflineError,
  canReplayQueuedOperation,
} from "../src/utils/syncEngine.js";

test("network failures are recognized as offline-safe sync conditions", () => {
  assert.equal(isNetworkOfflineError({ message: "Failed to fetch", name: "TypeError" }), true);
  assert.equal(isNetworkOfflineError({ message: "user not found" }), false);
  assert.equal(isNetworkOfflineError(null), false);
});

test("queued mutations are stored and returned as pending work", async () => {
  await clearQueuedMutations();
  const first = await queueOfflineMutation("createTransaction", { amount: 120 }, { username: "casey" });
  const second = await queueOfflineMutation("updateTransaction", { id: 7, amount: 150 }, { username: "casey" });

  const queue = await getQueuedMutations();
  assert.equal(queue.length >= 2, true);
  assert.ok(queue.some((entry) => entry.id === first.id));
  assert.ok(queue.some((entry) => entry.id === second.id));
  assert.equal(queue.some((entry) => entry.payload.requestId === first.requestId), true);
  assert.equal(queue.some((entry) => entry.payload.clientId === second.clientId), true);
  assert.ok(queue.some((entry) => entry.conflictKey && entry.conflictKey.includes("createTransaction")));
  assert.ok(queue.some((entry) => entry.actor === "casey"));

  await clearQueuedMutations();
});
test("sync flush surfaces duplicate-request conflicts on delete as failed, not done", async () => {
  await clearQueuedMutations();
  const queued = await queueOfflineMutation("deleteTransaction", { id: "txn-9", walletId: "wallet-1" }, { username: "casey" });

  const result = await flushSyncQueue(async () => {
    throw Object.assign(new Error("This request ID was already used."), { code: "DUPLICATE_REQUEST" });
  });

  assert.equal(result.length, 1);
  assert.equal(result[0].status, "conflict");
  assert.equal(result[0].duplicate, true);
  assert.equal(result[0].conflict, true);
  // The delete was NOT applied: it stays visible as a failed entry instead of
  // being silently marked done.
  assert.equal((await getQueuedMutations()).length, 0);
  assert.equal(queued.payload.requestId, queued.requestId);

  await clearQueuedMutations();
});

test("generic queue operations beyond transactions keep their operation name and metadata", async () => {
  await clearQueuedMutations();
  const queued = await queueOfflineMutation("createSavingsPlan", { title: "Emergency", amount: 100 }, { username: "casey" });

  const queue = await getQueuedMutations();
  assert.equal(queue.some((entry) => entry.operation === "createSavingsPlan"), true);
  assert.equal(queue.some((entry) => entry.actor === "casey"), true);
  assert.equal(queued.payload.requestId, queued.requestId);

  await clearQueuedMutations();
});

test("sync flush replays pending mutations and clears them after a successful run", async () => {
  await clearQueuedMutations();
  await queueOfflineMutation("createTransaction", { amount: 75 }, { username: "casey" });
  await queueOfflineMutation("deleteTransaction", { id: 1 }, { username: "casey" });

  const result = await flushSyncQueue(async (operation, payload) => ({ operation, payload, synced: true, status: "SUCCESS" }));
  assert.equal(result.length, 2);
  assert.equal(result[0].status, "done");

  const remaining = await getQueuedMutations();
  assert.equal(remaining.length, 0);

  await clearQueuedMutations();
});

test("non-transaction writes also advertise the expected replay permissions", () => {
  const addLoan = canReplayQueuedOperation("addLoanRepayment", { username: "casey", permissions: ["LOAN_PAYMENT"] }, { username: "casey", loanId: "loan-1", amount: 25 });
  const blocked = canReplayQueuedOperation("createSavingsPlan", { username: "casey", permissions: [] }, { username: "casey", title: "Emergency" });

  assert.equal(addLoan, true);
  assert.equal(blocked, false);
});

test("queued replay re-checks the current user identity and permissions", () => {
  assert.equal(
    canReplayQueuedOperation("addTransaction", { username: "casey", permissions: ["MANAGE_TRANSACTIONS"] }, { username: "casey", amount: 11 }),
    true,
  );
  assert.equal(
    canReplayQueuedOperation("addTransaction", { username: "casey", permissions: [] }, { username: "casey", amount: 11 }),
    false,
  );
  assert.equal(
    canReplayQueuedOperation("addTransaction", { username: "casey", permissions: ["MANAGE_TRANSACTIONS"] }, { username: "other", amount: 11 }),
    false,
  );
  assert.equal(
    canReplayQueuedOperation("updateWallet", { username: "casey", permissions: ["EDIT_WALLET"] }, { username: "casey", walletId: "W-1", newName: "Updated" }),
    true,
  );
  assert.equal(
    canReplayQueuedOperation("deleteWallet", { username: "casey", permissions: [] }, { username: "casey", walletId: "W-1" }),
    false,
  );
});

// ---------------- batched drain ----------------

test("due mutations are replayed in one batch and one result is applied per entry", async () => {
  await clearQueuedMutations();
  await queueOfflineMutation("addTransaction", { amount: 10 }, { username: "batch-casey" });
  await queueOfflineMutation("addTransaction", { amount: 20 }, { username: "batch-casey" });

  const calls = [];
  const results = await flushSyncQueue(
    async () => {
      throw new Error("the per-operation fallback must not run");
    },
    {
      username: "batch-casey",
      runBatch: async (entries) => {
        calls.push(entries.map((entry) => entry.operation));
        return {
          status: "SUCCESS",
          results: entries.map((entry, index) => ({
            id: entry.id,
            status: "SUCCESS",
            result: { status: "SUCCESS", amount: index === 0 ? 10 : 20 },
          })),
        };
      },
    },
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].length, 2);
  assert.equal(results.length, 2);
  assert.deepEqual(results.map((item) => item.status), ["done", "done"]);
  assert.equal(results[0].result.amount, 10);
  assert.equal((await getQueuedMutations()).length, 0);

  await clearQueuedMutations();
});

test("a per-operation batch failure does not stop or lose the other operations", async () => {
  await clearQueuedMutations();
  await queueOfflineMutation("addTransaction", { amount: 1 }, { username: "batch-fail" });
  await queueOfflineMutation("addTransaction", { amount: 2 }, { username: "batch-fail" });

  const results = await flushSyncQueue(async () => {
    throw new Error("fallback must not run");
  }, {
    username: "batch-fail",
    runBatch: async (entries) => ({
      status: "SUCCESS",
      results: [
        { id: entries[0].id, status: "ERROR", code: "PERMISSION_DENIED", message: "no" },
        { id: entries[1].id, status: "SUCCESS", result: { status: "SUCCESS", amount: 2 } },
      ],
    }),
  });

  assert.deepEqual(results.map((item) => item.status), ["rejected", "done"]);
  assert.equal(results[0].code, "PERMISSION_DENIED");
  // Rejected work is kept for the user to see, but is no longer pending.
  assert.equal((await getQueuedMutations()).length, 0);

  await clearQueuedMutations();
});

test("a failed batch transport keeps every entry pending with a backoff deadline", async () => {
  await clearQueuedMutations();
  await queueOfflineMutation("addTransaction", { amount: 5 }, { username: "batch-net" });
  await queueOfflineMutation("addTransaction", { amount: 6 }, { username: "batch-net" });

  const results = await flushSyncQueue(async () => {
    throw new Error("fallback must not run");
  }, {
    username: "batch-net",
    runBatch: async () => {
      throw Object.assign(new TypeError("Failed to fetch"), { name: "TypeError" });
    },
  });

  assert.equal(results.every((item) => item.status === "retryable"), true);
  const queue = await getQueuedMutations();
  assert.equal(queue.length, 2);
  assert.equal(queue.every((entry) => entry.attempts === 1 && !!entry.nextAttemptAt), true);

  await clearQueuedMutations();
});

test("an unsupported batch falls back to the durable one-at-a-time path", async () => {
  await clearQueuedMutations();
  await queueOfflineMutation("addTransaction", { amount: 7 }, { username: "batch-old" });
  await queueOfflineMutation("updateTransaction", { id: "t-1", amount: 8 }, { username: "batch-old" });

  const replayed = [];
  const results = await flushSyncQueue(async (operation) => {
    replayed.push(operation);
    return { status: "SUCCESS" };
  }, {
    username: "batch-old",
    runBatch: async () => {
      throw Object.assign(new Error("Unknown action: syncBatch"), { code: "UNKNOWN_ACTION" });
    },
  });

  assert.deepEqual(replayed, ["addTransaction", "updateTransaction"]);
  assert.deepEqual(results.map((item) => item.status), ["done", "done"]);
  assert.equal((await getQueuedMutations()).length, 0);

  await clearQueuedMutations();
});

test("the batch is capped at 40 operations and keeps queue order", async () => {
  await clearQueuedMutations();
  for (let i = 0; i < 41; i += 1) {
    await queueOfflineMutation("addTransaction", { amount: i }, { username: "batch-large" });
  }

  const chunkSizes = [];
  let sequential = 0;
  const results = await flushSyncQueue(async () => {
    sequential += 1;
    return { status: "SUCCESS" };
  }, {
    username: "batch-large",
    runBatch: async (entries) => {
      chunkSizes.push(entries.length);
      return {
        status: "SUCCESS",
        results: entries.map((entry) => ({ id: entry.id, status: "SUCCESS", result: { status: "SUCCESS" } })),
      };
    },
  });

  assert.deepEqual(chunkSizes, [40]);
  assert.equal(sequential, 1);
  assert.equal(results.length, 41);
  assert.equal((await getQueuedMutations()).length, 0);

  await clearQueuedMutations();
});

test("an auth failure inside a batch leaves unfinished work pending", async () => {
  await clearQueuedMutations();
  await queueOfflineMutation("addTransaction", { amount: 1 }, { username: "batch-auth" });
  await queueOfflineMutation("addTransaction", { amount: 2 }, { username: "batch-auth" });

  const results = await flushSyncQueue(async () => {
    throw new Error("fallback must not run");
  }, {
    username: "batch-auth",
    runBatch: async (entries) => ({
      status: "SUCCESS",
      results: [
        { id: entries[0].id, status: "ERROR", code: "SESSION_EXPIRED", message: "expired" },
        { id: entries[1].id, status: "SUCCESS", result: { status: "SUCCESS" } },
      ],
    }),
  });

  assert.equal(results[0].status, "auth");
  // The second operation already ran on the server, so marking it done avoids
  // replaying committed work after the user signs in again.
  assert.equal(results[1].status, "done");
  const queue = await getQueuedMutations();
  assert.equal(queue.length, 1);
  assert.equal(queue[0].payload.amount, 1);

  await clearQueuedMutations();
});
