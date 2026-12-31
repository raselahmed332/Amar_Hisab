import test from "node:test";
import assert from "node:assert/strict";

import {
  initOfflineDb,
  ensureOfflineCryptoKey,
  clearOfflineCrypto,
  saveOfflineDataSnapshot,
  loadOfflineDataSnapshot,
  clearStoreEntries,
  upsertStoreValue,
  readStoreValue,
  listStoreEntries,
  migrateOfflineStoresToDeviceKey,
  storeOfflineCredential,
  validateOfflineCredential,
  enqueueSyncOp,
  getPendingSyncOps,
  markSyncOpFailed,
  markSyncOpRetry,
} from "../src/utils/offlineDb.js";

const ALL_STORES = ["meta", "auth", "wallets", "transactions", "syncQueue", "settings", "snapshots", "crypto"];

async function reset() {
  clearOfflineCrypto();
  for (const store of ALL_STORES) {
    await clearStoreEntries(store);
  }
  clearOfflineCrypto();
}

test("offline DB v2 adds snapshots and crypto stores without changing the v1 store names", async () => {
  const db = await initOfflineDb();
  assert.equal(db.version, 2);
  for (const store of ["meta", "auth", "wallets", "transactions", "syncQueue", "settings", "snapshots", "crypto"]) {
    assert.ok(db.stores.includes(store), `missing store ${store}`);
  }
  assert.ok(!db.stores.includes("users"));
});

test("the device key is a non-extractable AES-GCM CryptoKey, never a text secret", async () => {
  await reset();
  assert.equal(await ensureOfflineCryptoKey(), true);
  const key = await readStoreValue("crypto", "device-key");
  assert.equal(key.type, "secret");
  assert.equal(key.extractable, false);
  assert.equal(key.algorithm.name, "AES-GCM");
  assert.equal(typeof key, "object");
});

test("an offline data snapshot round-trips through AES-GCM and is unreadable without the key", async () => {
  await reset();
  assert.equal(await ensureOfflineCryptoKey(), true);
  const data = {
    transactions: [{ ID: "T1", Amount: 50.25, WalletID: "W1" }],
    wallets: [{ WalletID: "W1", WalletName: "Cash", Currency: "BDT" }],
  };

  await saveOfflineDataSnapshot("casey", data);
  const loaded = await loadOfflineDataSnapshot("casey");
  assert.deepEqual(loaded.data, data);
  assert.equal(loaded.username, "casey");

  clearOfflineCrypto();
  const rawReads = await listStoreEntries("snapshots");
  assert.equal(rawReads.length, 1);
  assert.equal(rawReads[0], null, "the encrypted payload must not leak as plaintext");
  assert.equal(await loadOfflineDataSnapshot("casey"), null);

  assert.equal(await ensureOfflineCryptoKey(), true);
  assert.deepEqual((await loadOfflineDataSnapshot("casey")).data, data);
});

test("a snapshot encrypted under a lost key fails closed instead of throwing", async () => {
  await reset();
  await ensureOfflineCryptoKey();
  await saveOfflineDataSnapshot("casey", { transactions: [{ ID: "T1" }] });

  // Rotate the install key: the old ciphertext is now undecryptable. The read
  // must return null rather than throwing or surfacing ciphertext.
  clearOfflineCrypto();
  await clearStoreEntries("crypto");
  await ensureOfflineCryptoKey();

  assert.equal(await loadOfflineDataSnapshot("casey"), null);
  assert.equal(await loadOfflineDataSnapshot("someone-else"), null);
});

test("legacy plaintext records are re-encrypted with the device key without changing their value", async () => {
  await reset();
  const legacy = { ID: "legacy-1", Amount: 12.5, WalletID: "W1" };
  // Written before a key exists, exactly like a v1 install.
  await upsertStoreValue("transactions", "legacy-1", legacy);
  await ensureOfflineCryptoKey();

  assert.equal(await migrateOfflineStoresToDeviceKey(), true);
  assert.deepEqual(await readStoreValue("transactions", "legacy-1"), legacy);

  clearOfflineCrypto();
  assert.deepEqual(await listStoreEntries("transactions"), [null]);
  assert.equal(await ensureOfflineCryptoKey(), true);
  assert.deepEqual(await readStoreValue("transactions", "legacy-1"), legacy);
});

test("migration keeps but never overwrites a record it cannot decrypt", async () => {
  await reset();
  await ensureOfflineCryptoKey();
  await upsertStoreValue("transactions", "broken", { ID: "broken" });

  // Simulate a key that is no longer available: the record stays encrypted with
  // a key the current install can no longer reproduce.
  clearOfflineCrypto();
  await clearStoreEntries("crypto");
  await ensureOfflineCryptoKey();

  assert.equal(await readStoreValue("transactions", "broken"), null);
  assert.equal(await migrateOfflineStoresToDeviceKey(), true);
  assert.equal(await readStoreValue("transactions", "broken"), null);
  const rows = await listStoreEntries("transactions");
  assert.equal(rows.length, 1, "the unreadable record must not be deleted");
  assert.equal(rows[0], null);
});

test("the offline credential is encrypted at rest and never stores the plain password", async () => {
  await reset();
  await ensureOfflineCryptoKey();
  const expiresAt = Date.now() + (7 * 24 * 60 * 60 * 1000) - 1;

  await storeOfflineCredential("casey", "word1234", expiresAt);
  const record = await readStoreValue("auth", "casey");
  assert.equal(record.username, "casey");
  assert.ok(!JSON.stringify(record).includes("word1234"));
  assert.equal(await validateOfflineCredential("casey", "word1234"), true);
  assert.equal(await validateOfflineCredential("casey", "wrong"), false);

  clearOfflineCrypto();
  assert.equal(await validateOfflineCredential("casey", "word1234"), false);
  assert.deepEqual(await listStoreEntries("auth"), [null]);

  await ensureOfflineCryptoKey();
  assert.equal(await validateOfflineCredential("casey", "word1234"), true);
});

test("queue helpers preserve order and keep failed work distinct from retryable work", async () => {
  await reset();
  await enqueueSyncOp("addTransaction", { amount: 2 }, { id: "op-b", createdAt: "2026-01-02T00:00:00.000Z" });
  await enqueueSyncOp("addTransaction", { amount: 1 }, { id: "op-a", createdAt: "2026-01-01T00:00:00.000Z" });

  assert.deepEqual((await getPendingSyncOps()).map((entry) => entry.id), ["op-a", "op-b"]);

  await markSyncOpFailed("op-a", "Rejected.", "INVALID_AMOUNT");
  const failed = await readStoreValue("syncQueue", "op-a");
  assert.equal(failed.status, "failed");
  assert.equal(failed.attempts, 1);
  assert.equal(failed.lastError, "Rejected.");
  assert.deepEqual((await getPendingSyncOps()).map((entry) => entry.id), ["op-b"]);

  await markSyncOpRetry("op-b", new Error("offline"));
  const retry = await readStoreValue("syncQueue", "op-b");
  assert.equal(retry.status, "pending");
  assert.equal(retry.attempts, 1);
  assert.equal(retry.lastError, "offline");
  assert.deepEqual((await getPendingSyncOps()).map((entry) => entry.id), ["op-b"]);
});
