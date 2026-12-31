import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (typeof globalThis.localStorage === "undefined") {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const offline = await import("../src/utils/offlineDb.js");
const { isNetworkOfflineError } = await import("../src/utils/syncEngine.js");

test("Safari 'Load failed' is an offline error for login fallback", () => {
  assert.equal(isNetworkOfflineError(new TypeError("Load failed")), true);
  const login = readFileSync(join(root, "src/pages/LoginScreen.jsx"), "utf8");
  assert.match(login, /isNetworkOfflineError\(err\)/);
});

test("offline login works twice across clean logout", async () => {
  offline.clearOfflineCrypto();
  for (const s of ["meta","auth","wallets","transactions","syncQueue","settings","snapshots","crypto"])
    await offline.clearStoreEntries(s);
  // Online login caches credential + session snapshot.
  await offline.storeOfflineCredential("rasel", "pin12345");
  await offline.storeOfflineSessionSnapshot("rasel", "pin12345",
    { username: "rasel", role: "ADMIN", permissions: [], walletAccess: [], fullName: "Rasel" });
  // First offline login, then clean logout (App finishLogout() = default options).
  assert.equal(await offline.validateOfflineCredential("rasel", "pin12345"), true);
  await offline.clearUserOfflineData("rasel");
  offline.clearOfflineCrypto();
  // Second offline login must still succeed.
  await offline.ensureOfflineCryptoKey();
  assert.equal(await offline.validateOfflineCredential("rasel", "pin12345"), true);
  const snap = await offline.loadOfflineSessionSnapshot("rasel", "pin12345");
  assert.equal(snap.username, "rasel");
  // App must not clear session data on clean logout anymore.
  const app = readFileSync(join(root, "src/App.jsx"), "utf8");
  assert.doesNotMatch(app, /finishLogout\(\{ clearSessionData: true \}\)/);
});
