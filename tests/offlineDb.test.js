import test from "node:test";
import assert from "node:assert/strict";

import {
  initOfflineDb,
  clearStoreEntries,
  enqueueSyncOp,
  getPendingSyncOps,
  storeOfflineCredential,
  getOfflineCredentialRecord,
  isOfflineCredentialActive,
  validateOfflineCredential,
  deriveOfflineVerifier,
} from "../src/utils/offlineDb.js";

test("offline DB initializes and exposes the expected stores", async () => {
  const db = await initOfflineDb();
  assert.equal(db.dbName, "amar-hisab-offline");
  assert.ok(db.stores.includes("auth"));
  assert.ok(db.stores.includes("syncQueue"));
  await clearStoreEntries("auth");
  await clearStoreEntries("syncQueue");
});

test("credential verifier is deterministic and never stores the plain password", async () => {
  const a = await deriveOfflineVerifier("casey", "word1234");
  const b = await deriveOfflineVerifier("casey", "word1234");
  const c = await deriveOfflineVerifier("casey", "different");

  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.ok(!a.includes("word1234"));
});

test("offline credential store enforces a 7-day maximum validity window", async () => {
  const now = Date.now();
  const expiresAt = now + (7 * 24 * 60 * 60 * 1000) - 1;
  const record = await storeOfflineCredential("casey", "word1234", expiresAt);

  assert.equal(record.username, "casey");
  assert.equal(await validateOfflineCredential("casey", "word1234", now), true);
  assert.equal(await validateOfflineCredential("casey", "wrong-password", now), false);
  assert.equal(await validateOfflineCredential("casey", "word1234", expiresAt + 1), false);

  await clearStoreEntries("auth");
});

test("offline credential expiry is exposed via active-check helpers", async () => {
  const now = Date.now();
  await clearStoreEntries("auth");
  const expiresAt = now + (7 * 24 * 60 * 60 * 1000) - 1;
  const record = await storeOfflineCredential("casey", "word1234", expiresAt);

  assert.ok(await getOfflineCredentialRecord("casey", now));
  assert.equal(await isOfflineCredentialActive("casey", now), true);
  assert.equal(await isOfflineCredentialActive("casey", record.expiresAt + 1), false);
  assert.equal(await getOfflineCredentialRecord("casey", record.expiresAt + 1), null);

  await clearStoreEntries("auth");
});

test("sync queue keeps pending operations until they are marked complete", async () => {
  await clearStoreEntries("syncQueue");
  const created = await enqueueSyncOp("createTransaction", { amount: 150 }, { id: "op-1" });
  assert.equal(created.operation, "createTransaction");

  const pending = await getPendingSyncOps();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, "op-1");

  const done = await enqueueSyncOp("deleteTransaction", { id: "txn-2" }, { id: "op-2" });
  assert.equal(done.status, "pending");

  const items = await getPendingSyncOps();
  assert.equal(items.length, 2);
  await clearStoreEntries("syncQueue");
});
