import test from "node:test";
import assert from "node:assert/strict";
import { isNetworkOfflineError, flushSyncQueue, clearQueuedMutations, getQueuedMutations, queueOfflineMutation } from "../src/utils/syncEngine.js";
import { runOrQueueOffline } from "../src/utils/offlineWrites.js";

const offlineSessionError = () => Object.assign(
  new Error("অফলাইন সেশনে সার্ভারের ডেটা পাওয়া যাবে না। অনলাইনে লগইন করুন।"),
  { code: "OFFLINE_SESSION", transport: true },
);

test("OFFLINE_SESSION counts as offline even when device is online", () => {
  assert.equal(isNetworkOfflineError(offlineSessionError()), true);
});

test("write in offline session queues instead of failing when internet returns", async () => {
  await clearQueuedMutations();
  const result = await runOrQueueOffline({
    operation: "addSavingsFlexDeposit",
    payload: { user: "rasel", planId: "P-1", amount: 10, requestId: "r-offline-session" },
    metadata: { username: "rasel" },
    online: true,
    execute: async () => { throw offlineSessionError(); },
  });
  assert.equal(result.status, "QUEUED");
  assert.equal((await getQueuedMutations()).length, 1);
  await clearQueuedMutations();
});

test("sync drain keeps queued entry pending (not failed) in offline session", async () => {
  await clearQueuedMutations();
  await queueOfflineMutation("addTransaction",
    { user: "rasel", walletId: "W001", type: "Expense", amount: 5, requestId: "r-drain" },
    { username: "rasel", walletId: "W001" });
  const results = await flushSyncQueue(
    async () => { throw offlineSessionError(); },
    { username: "rasel", force: true, runBatch: async () => { throw offlineSessionError(); } },
  );
  assert.equal(results[0].status, "retryable");
  const queue = await getQueuedMutations();
  assert.equal(queue.length, 1);
  assert.notEqual(queue[0].status, "failed");
  await clearQueuedMutations();
});
