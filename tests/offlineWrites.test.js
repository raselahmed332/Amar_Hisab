import test from "node:test";
import assert from "node:assert/strict";

import {
  runOrQueueOffline,
  isOfflineQueueableOperation,
  isOnlineOnlyOperation,
  OnlineOnlyError,
} from "../src/utils/offlineWrites.js";
import { clearQueuedMutations, getQueuedMutations } from "../src/utils/syncEngine.js";

async function reset() {
  await clearQueuedMutations();
}

test("only requestId-idempotent writes are marked queueable offline", () => {
  assert.equal(isOfflineQueueableOperation("recordSavingsGroupContribution"), true);
  assert.equal(isOfflineQueueableOperation("addSavingsFixedPayment"), true);
  assert.equal(isOfflineQueueableOperation("addSavingsFlexDeposit"), true);
  assert.equal(isOfflineQueueableOperation("addSavingsFlexWithdrawal"), true);
  assert.equal(isOfflineQueueableOperation("addLoanAddition"), true);
  assert.equal(isOfflineQueueableOperation("createShopLedger"), true);
  assert.equal(isOfflineQueueableOperation("deleteShopPayment"), true);

  // Not replay-safe; these must stay online-only.
  assert.equal(isOfflineQueueableOperation("recordSavingsGroupPayout"), false);
  assert.equal(isOfflineQueueableOperation("addSavingsGroupMember"), false);
  assert.equal(isOfflineQueueableOperation("setSavingsGroupRecipientOrder"), false);
  assert.equal(isOfflineQueueableOperation("closeSavingsFlexPlan"), false);
  assert.equal(isOfflineQueueableOperation("deleteSavingsFlexTransaction"), false);
  assert.equal(isOfflineQueueableOperation("updateLoanRepayment"), false);
  assert.equal(isOfflineQueueableOperation("deleteLoanAddition"), false);
  // Wallet and user creation are deliberately online-only.
  assert.equal(isOfflineQueueableOperation("addWallet"), false);
  assert.equal(isOfflineQueueableOperation("addUser"), false);
  assert.equal(isOnlineOnlyOperation("addWallet"), true);
  assert.equal(isOnlineOnlyOperation("addUser"), true);
  assert.equal(isOnlineOnlyOperation("addTransaction"), false);
});

test("wallet and user creation are refused offline and never queued", async () => {
  await reset();
  for (const operation of ["addWallet", "addUser"]) {
    await assert.rejects(
      () => runOrQueueOffline({
        operation,
        payload: { username: "casey", name: "Test Wallet", currency: "BDT" },
        metadata: { username: "casey" },
        online: false,
        execute: async () => ({ status: "SUCCESS" }),
      }),
      (error) => error instanceof OnlineOnlyError && error.code === "ONLINE_ONLY",
      `${operation} must not be accepted offline`,
    );
  }
  assert.equal((await getQueuedMutations()).length, 0);
});

test("a queueable write is stored when the device is offline", async () => {
  await reset();
  const result = await runOrQueueOffline({
    operation: "recordSavingsGroupContribution",
    payload: { user: "casey", planId: "P-1", amount: 50, requestId: "r-1" },
    metadata: { username: "casey" },
    online: false,
    execute: async () => {
      throw new Error("execute must not run offline");
    },
  });

  assert.equal(result.status, "QUEUED");
  assert.equal(result.queued, true);
  assert.equal(result.requestId, "r-1");

  const queue = await getQueuedMutations();
  assert.equal(queue.length, 1);
  assert.equal(queue[0].operation, "recordSavingsGroupContribution");
  assert.equal(queue[0].actor, "casey");
  await reset();
});

test("a non-idempotent write is refused offline and is not queued", async () => {
  await reset();
  await assert.rejects(
    () => runOrQueueOffline({
      operation: "recordSavingsGroupPayout",
      payload: { user: "casey", planId: "P-1", amount: 100 },
      metadata: { username: "casey" },
      online: false,
      execute: async () => ({ status: "SUCCESS" }),
    }),
    (error) => error instanceof OnlineOnlyError && error.code === "ONLINE_ONLY",
  );
  assert.equal((await getQueuedMutations()).length, 0);
});

test("a transport failure queues the write, but an explicit rejection is returned", async () => {
  await reset();

  const queued = await runOrQueueOffline({
    operation: "addSavingsFlexDeposit",
    payload: { user: "casey", planId: "P-1", amount: 10, requestId: "r-2" },
    metadata: { username: "casey" },
    online: true,
    execute: async () => {
      throw Object.assign(new TypeError("Failed to fetch"), { name: "TypeError" });
    },
  });
  assert.equal(queued.status, "QUEUED");
  assert.equal((await getQueuedMutations()).length, 1);
  await reset();

  const rejection = { status: "ERROR", code: "PERMISSION_DENIED", message: "no" };
  const returned = await runOrQueueOffline({
    operation: "addSavingsFlexDeposit",
    payload: { user: "casey", planId: "P-1", amount: 10, requestId: "r-3" },
    metadata: { username: "casey" },
    online: true,
    execute: async () => rejection,
  });
  assert.deepEqual(returned, rejection);
  // The server rejected the request, so it must not be retried as a queued write.
  assert.equal((await getQueuedMutations()).length, 0);
});

test("a transport failure on an online-only write is refused instead of faked", async () => {
  await reset();
  await assert.rejects(
    () => runOrQueueOffline({
      operation: "closeSavingsFixedPlan",
      payload: { user: "casey", planId: "P-1" },
      metadata: { username: "casey" },
      online: true,
      execute: async () => {
        throw Object.assign(new TypeError("Failed to fetch"), { name: "TypeError" });
      },
    }),
    (error) => error instanceof OnlineOnlyError,
  );
  assert.equal((await getQueuedMutations()).length, 0);
});

test("an online success is returned unchanged and never queued", async () => {
  await reset();
  const live = { status: "SUCCESS", message: "saved", plan: { id: "P-1" } };
  const result = await runOrQueueOffline({
    operation: "addSavingsFixedPayment",
    payload: { user: "casey", planId: "P-1", requestId: "r-4" },
    metadata: { username: "casey" },
    online: true,
    execute: async () => live,
  });
  assert.equal(result, live);
  assert.equal((await getQueuedMutations()).length, 0);
});
