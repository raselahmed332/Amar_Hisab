import test from "node:test";
import assert from "node:assert/strict";

import {
  clearQueuedMutations,
  queueOfflineMutation,
  getQueuedMutations,
  flushSyncQueue,
} from "../src/utils/syncEngine.js";
import { buildQueuedMutationParams } from "../src/utils/queuedMutationParams.js";
import { getSyncQueueSummary } from "../src/utils/offlineDb.js";

test("queued edit/delete mint fresh requestIds distinct from the transaction id", async () => {
  await clearQueuedMutations();
  const edit1 = await queueOfflineMutation(
    "updateTransaction",
    { id: "X1", clientId: "X1", walletId: "W001", amount: 150 },
    { username: "casey" },
  );
  assert.notEqual(edit1.requestId, "X1");
  assert.equal(edit1.payload.requestId, edit1.requestId);
  assert.equal(edit1.payload.clientId, edit1.requestId);

  const edit2 = await queueOfflineMutation(
    "updateTransaction",
    { id: "X1", walletId: "W001", amount: 160 },
    { username: "casey" },
  );
  assert.notEqual(edit2.requestId, "X1");
  assert.notEqual(edit2.requestId, edit1.requestId, "edit-then-edit must be distinct ops");

  const del = await queueOfflineMutation(
    "deleteTransaction",
    { id: "X1", walletId: "W001" },
    { username: "casey" },
  );
  assert.notEqual(del.requestId, "X1");
  assert.notEqual(del.requestId, edit1.requestId);
  assert.notEqual(del.requestId, edit2.requestId);

  // Identical repeated edit (double-click) dedupes to the same queued op.
  const again = await queueOfflineMutation(
    "updateTransaction",
    { id: "X1", clientId: "X1", walletId: "W001", amount: 150 },
    { username: "casey" },
  );
  assert.equal(again.deduped, true);
  assert.equal(again.requestId, edit1.requestId);
  await clearQueuedMutations();
});

test("DUPLICATE_REQUEST on a queued update is surfaced as failed, never done", async () => {
  await clearQueuedMutations();
  await queueOfflineMutation(
    "updateTransaction",
    { id: "X1", walletId: "W001", amount: 150 },
    { username: "casey" },
  );
  const results = await flushSyncQueue(async () => ({
    status: "ERROR", code: "DUPLICATE_REQUEST", message: "already used",
  }));
  assert.equal(results.length, 1);
  assert.equal(results[0].status, "conflict");
  assert.equal((await getQueuedMutations()).length, 0, "not pending");
  const summary = await getSyncQueueSummary("casey");
  assert.equal(summary.failed, 1, "kept as a visible failed entry");
  await clearQueuedMutations();
});

test("legacy queued delete carrying the record id gets a derived stable requestId", () => {
  const user = { username: "casey", role: "Admin", permissions: [], walletAccess: ["W001"] };
  const payload = { id: "X1", walletId: "W001", requestId: "X1", clientId: "X1", user: "casey" };
  const first = buildQueuedMutationParams("deleteTransaction", payload, "casey", user);
  const second = buildQueuedMutationParams("deleteTransaction", payload, "casey", user);
  assert.notEqual(first.params[3], "X1");
  assert.equal(first.params[3], second.params[3], "stable across replays");
  const different = buildQueuedMutationParams(
    "updateTransaction",
    { id: "X1", walletId: "W001", amount: 999, requestId: "X1", user: "casey" },
    "casey", user,
  );
  assert.notEqual(different.params[0].requestId, first.params[3]);
  assert.notEqual(different.params[0].clientId, "X1");
});
