import { computeNextAttemptAt } from "./syncBackoff.js";
import {
  SQLITE_META_STORE,
  SQLITE_MIGRATION_KEY,
  SQLITE_OFFLINE_DB_NAME,
  openNativeSqliteDriver,
} from "./offlineSqliteDriver.js";

const DB_NAME = "amar-hisab-offline";
// v2 adds two stores without touching the v1 ones:
//   snapshots - the last server payload for a user, so the UI can be rebuilt
//               offline after an app restart
//   crypto    - the per-install AES-GCM key used to encrypt the other local
//               records. Web keeps a non-extractable CryptoKey; Android keeps
//               raw key bytes inside the SQLCipher-encrypted SQLite file.
// The upgrade handler only creates missing stores, so existing queued writes
// and credentials survive a v1 -> v2 upgrade.
const DB_VERSION = 2;
const STORE_NAMES = ["meta", "auth", "wallets", "transactions", "syncQueue", "settings", "snapshots", "crypto"];

const memoryStores = new Map();

function normalizeKey(key) {
  if (key === undefined || key === null) return "";
  return String(key);
}

function normalizeUsername(username) {
  if (typeof username !== "string") return "";
  return username.trim().replace(/[\u0000-\u001f\u007f]/g, "");
}

function listMemoryStore(storeName) {
  if (!memoryStores.has(storeName)) {
    memoryStores.set(storeName, new Map());
  }
  return memoryStores.get(storeName);
}

// Every storage backend below exposes the same small raw-record interface:
//   get(store, key)      -> { id, value } | undefined
//   getAll(store)        -> [{ id, value }]
//   put(store, record)   -> void
//   delete(store, key)   -> void
//   clear(store)         -> void
// Values are handed over exactly as stored; the encryption layer lives above
// this interface so the IndexedDB, memory and SQLite paths share one contract.
function createMemoryDriver() {
  return {
    type: "memory",
    async get(storeName, key) {
      return listMemoryStore(storeName).get(normalizeKey(key));
    },
    async put(storeName, record) {
      if (!record || typeof record !== "object") return;
      const id = normalizeKey(record.id ?? "");
      listMemoryStore(storeName).set(id, { id, value: record.value });
    },
    async getAll(storeName) {
      return Array.from(listMemoryStore(storeName).values());
    },
    async delete(storeName, key) {
      listMemoryStore(storeName).delete(normalizeKey(key));
    },
    async clear(storeName) {
      listMemoryStore(storeName).clear();
    },
    close() {},
  };
}

function openIndexedDb() {
  if (typeof indexedDB === "undefined") return null;

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      for (const storeName of STORE_NAMES) {
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName, { keyPath: "id" });
        }
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Failed to open IndexedDB."));
  });
}

function idbRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
  });
}

// Resolves only after both the requested operation and the transaction have
// completed. Resolving on the request alone could report a write as durable
// before the transaction actually committed.
function withIdbStore(db, storeName, mode, work) {
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = db.transaction(storeName, mode);
    } catch (error) {
      reject(error);
      return;
    }

    let workPromise;
    try {
      workPromise = Promise.resolve(work(tx.objectStore(storeName)));
    } catch (error) {
      try { tx.abort(); } catch { /* already finished */ }
      reject(error);
      return;
    }

    const transactionDone = new Promise((done, fail) => {
      tx.oncomplete = () => done();
      tx.onerror = () => fail(tx.error || new Error(`IndexedDB failure for ${storeName}`));
      tx.onabort = () => fail(tx.error || new Error(`IndexedDB transaction aborted for ${storeName}`));
    });

    Promise.all([workPromise, transactionDone]).then(
      ([value]) => resolve(value),
      reject,
    );
  });
}

function createIndexedDbDriver(db) {
  return {
    type: "indexeddb",
    async get(storeName, key) {
      return await withIdbStore(db, storeName, "readonly", (store) => idbRequest(store.get(normalizeKey(key))));
    },
    async put(storeName, record) {
      if (!record || typeof record !== "object") return;
      const id = normalizeKey(record.id ?? "");
      await withIdbStore(db, storeName, "readwrite", (store) => idbRequest(store.put({ id, value: record.value })));
    },
    async getAll(storeName) {
      return await withIdbStore(db, storeName, "readonly", (store) => idbRequest(store.getAll()));
    },
    async delete(storeName, key) {
      await withIdbStore(db, storeName, "readwrite", (store) => idbRequest(store.delete(normalizeKey(key))));
    },
    async clear(storeName) {
      await withIdbStore(db, storeName, "readwrite", (store) => idbRequest(store.clear()));
    },
    close() {
      try { db.close(); } catch { /* already closed */ }
    },
  };
}

// Only the Android shell switches to SQLite. The web/PWA build (and the Node
// test runner) keeps IndexedDB or the in-memory fallback.

let activeDriverPromise = null;

async function openBestDriver() {
  // V2 web-only: IndexedDB or in-memory fallback.
  if (typeof indexedDB !== "undefined") {
    try {
      return createIndexedDbDriver(await openIndexedDb());
    } catch {
      // Fall through to the in-memory driver.
    }
  }

  return createMemoryDriver();
}

async function getDatabase() {
  if (!activeDriverPromise) {
    activeDriverPromise = openBestDriver();
  }
  return await activeDriverPromise;
}

async function readFromStore(storeName, key) {
  const db = await getDatabase();
  const record = await db.get(storeName, normalizeKey(key));
  const raw = record ? record.value : undefined;
  return await maybeDecryptValue(storeName, raw);
}

async function writeValueToDriver(driver, storeName, key, value) {
  const encryptedValue = await maybeEncryptValue(storeName, value);
  await driver.put(storeName, { id: normalizeKey(key), value: encryptedValue });
  return value;
}

async function writeToStore(storeName, key, value) {
  const db = await getDatabase();
  return await writeValueToDriver(db, storeName, key, value);
}

async function listStoreValues(storeName) {
  const db = await getDatabase();
  const rows = await db.getAll(storeName);
  const decoded = [];
  for (const row of rows) {
    decoded.push(await maybeDecryptValue(storeName, row ? row.value : undefined));
  }
  return decoded;
}

// Same as listStoreValues, but also returns the record key so a migration can
// rewrite every surviving record in place. Unreadable (null) records are kept
// out of the result instead of being overwritten with a lossy value.
async function listStoreRecords(storeName) {
  const db = await getDatabase();
  const rows = await db.getAll(storeName);
  const records = [];
  for (const row of rows) {
    const id = normalizeKey(row && row.id != null ? row.id : "");
    const value = await maybeDecryptValue(storeName, row ? row.value : undefined);
    if (id && value !== undefined && value !== null) records.push({ id, value });
  }
  return records;
}

async function deleteFromStore(storeName, key) {
  const db = await getDatabase();
  await db.delete(storeName, normalizeKey(key));
  return true;
}

async function clearStore(storeName) {
  const db = await getDatabase();
  await db.clear(storeName);
  return true;
}

function createSyncId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `sync-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

const DEFAULT_PBKDF2_ITERATIONS = 220000;
const DEFAULT_PBKDF2_SALT = "amar-hisab-offline-v1";
const SENSITIVE_STORE_NAMES = new Set(["auth", "wallets", "transactions", "syncQueue", "settings", "meta", "snapshots"]);
const DEVICE_KEY_STORE = "crypto";
const DEVICE_KEY_ID = "device-key";

// Encryption keys are kept in memory only; a key is never written to disk in
// plain text. Two key layers exist:
//
//  - Device key: per-install, stored as a non-extractable CryptoKey in
//    IndexedDB (raw bytes inside the SQLCipher file on Android). It encrypts
//    the `auth`/`meta` stores — those must be readable before a PIN is known
//    so the wrapped per-user key can be found — plus any record written
//    before login. Anyone able to run this app's origin in the same browser
//    profile can use it, so device-key data is NOT PIN-protected.
//  - Per-user key: random AES-GCM key wrapped (PBKDF2-SHA256, 220k rounds)
//    with the user's PIN/password in their credential record. Once a user
//    has logged in, their financial stores (`syncQueue`, `snapshots`) are
//    written with this key, so preserved unsynced work cannot be read by
//    another user of the device or without that user's PIN. The key itself
//    is stable across logins (re-wrapped, never rotated silently), so data
//    written in an earlier session stays readable after the next login.
//    Legacy device-key records remain readable via the device key as a
//    decrypt fall-back and are migrated to the per-user key on login.
let deviceCipherKey = null;
let userCipherKey = null;
let userCipherUsername = "";
const PIN_PROTECTED_STORES = new Set(["syncQueue", "snapshots"]);

function allCipherKeys() {
  return [userCipherKey, deviceCipherKey].filter(Boolean);
}

function bytesToHex(bytes) {
  return Array.from(bytes).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex) {
  if (!hex) return new Uint8Array();
  const normalized = hex.startsWith("0x") ? hex.slice(2) : hex;
  const bytes = [];
  for (let index = 0; index < normalized.length; index += 2) {
    const pair = normalized.slice(index, index + 2);
    if (pair.length === 2) bytes.push(parseInt(pair, 16));
  }
  return new Uint8Array(bytes);
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary);
}

function base64ToBytes(base64) {
  if (!base64) return new Uint8Array();
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    out[index] = binary.charCodeAt(index);
  }
  return out;
}

function randomBytes(length) {
  if (typeof crypto === "undefined" || typeof crypto.getRandomValues !== "function") {
    // A predictable IV/key would break AES-GCM's guarantee. Fail closed
    // instead of silently falling back to Math.random().
    throw new Error("A cryptographically secure random source is unavailable.");
  }
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function randomHex(length) {
  return bytesToHex(randomBytes(length));
}

async function importKeyMaterial(password, saltBytes) {
  const passKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(String(password)),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: saltBytes,
      iterations: DEFAULT_PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    passKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function derivePasswordKey(username, password, saltHex = DEFAULT_PBKDF2_SALT, iterations = DEFAULT_PBKDF2_ITERATIONS) {
  const saltBytes = saltHex ? hexToBytes(saltHex) : new TextEncoder().encode(DEFAULT_PBKDF2_SALT);
  const passKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`${normalizeUsername(username)}:${String(password)}`),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: saltBytes,
      iterations,
      hash: "SHA-256",
    },
    passKey,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  );
}

async function encryptPayload(payload, key) {
  const plainText = typeof payload === "string" ? payload : JSON.stringify(payload);
  const iv = randomBytes(12);
  const encoded = new TextEncoder().encode(plainText);
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded);
  return {
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
  };
}

async function decryptPayload(payload, key) {
  if (!payload || !payload.iv || !payload.ciphertext) return null;
  const iv = base64ToBytes(payload.iv);
  const ciphertext = base64ToBytes(payload.ciphertext);
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  const text = new TextDecoder().decode(decrypted);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function initializeOfflineCrypto(username, password) {
  // Make the device key available first: it decrypts the credential record
  // that holds the PIN-wrapped per-user key.
  const deviceReady = await ensureOfflineCryptoKey();
  try {
    // Read the raw record, not the expiry-filtered helper: an expired offline
    // credential must not authorise a login, but its wrapped per-user key is
    // still needed to read preserved unsynced work after an online login.
    const record = await readStoreValue("auth", normalizeUsername(username));
    if (!record || !record.encryptedKey || !record.keyIv) return deviceReady;
    const runKey = await derivePasswordKey(username, password, record.salt, Number(record.iterations || DEFAULT_PBKDF2_ITERATIONS));
    // A wrong PIN / tampered record must not take down the whole offline
    // store: the per-user key simply stays unloaded and that user's
    // PIN-protected records stay unreadable (never deleted).
    try {
      const decryptedKey = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: base64ToBytes(record.keyIv) },
        runKey,
        base64ToBytes(record.encryptedKey),
      );
      userCipherKey = await crypto.subtle.importKey("raw", decryptedKey, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      userCipherUsername = normalizeUsername(username);
    } catch {
      userCipherKey = null;
      userCipherUsername = "";
    }
    return deviceReady;
  } catch {
    return deviceReady;
  }
}

// True when this user's PIN-wrapped key is loaded, i.e. their financial
// offline stores are PIN-gated for new writes. Exported for UI/docs honesty:
// never claim PIN protection when this is false.
export function isOfflinePinKeyLoaded(username = null) {
  if (!userCipherKey) return false;
  if (!username) return true;
  return userCipherUsername === normalizeUsername(username);
}

// Returns (and lazily creates) the device key used for local data at rest.
// IndexedDB can store a non-extractable CryptoKey directly, so the key never
// leaves the browser's crypto layer. SQLite cannot structured-clone a CryptoKey,
// so the raw 256-bit key is stored as base64 inside the SQLCipher-encrypted
// database instead; the whole file is already protected by SQLCipher.
export async function ensureOfflineCryptoKey() {
  if (deviceCipherKey) return true;
  try {
    const db = await getDatabase();
    if (db.type === "sqlite") {
      deviceCipherKey = await loadOrCreateSqliteCryptoKey(db);
      return true;
    }

    let key = await readFromStore(DEVICE_KEY_STORE, DEVICE_KEY_ID);
    if (!isCryptoKey(key)) {
      key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      await writeValueToDriver(db, DEVICE_KEY_STORE, DEVICE_KEY_ID, key);
    }
    deviceCipherKey = key;
    return true;
  } catch {
    return false;
  }
}

export function clearOfflineCrypto() {
  deviceCipherKey = null;
  userCipherKey = null;
  userCipherUsername = "";
}

// Fail closed: a sensitive record is NEVER written in plaintext. If no key
// is loaded yet we try to load/create the device key; if that fails the
// write is refused (throws) instead of persisting readable financial data.
// Callers that treat caching as best-effort already catch; queue writes
// surface the error so the user is not told a write was saved when it was not.
//
// Write-key choice: financial stores (syncQueue/snapshots) use the signed-in
// user's PIN-wrapped key when it is loaded; everything else (auth/meta, and
// pre-login writes) uses the device key. See the key-layer note above.
async function maybeEncryptValue(storeName, value) {
  if (value === undefined || value === null) return value;
  if (!SENSITIVE_STORE_NAMES.has(storeName)) return value;
  if (PIN_PROTECTED_STORES.has(storeName) && userCipherKey) {
    return await encryptPayload(value, userCipherKey);
  }
  if (!deviceCipherKey) {
    const ready = await ensureOfflineCryptoKey();
    if (!ready || !deviceCipherKey) {
      const error = new Error(
        "Offline encryption is unavailable, so this data was not saved on the device. Reconnect and try again.",
      );
      error.code = "OFFLINE_CRYPTO_UNAVAILABLE";
      throw error;
    }
  }
  return await encryptPayload(value, deviceCipherKey);
}

async function maybeDecryptValue(storeName, value) {
  if (!SENSITIVE_STORE_NAMES.has(storeName) || !value || typeof value !== "object" ||
      !Object.prototype.hasOwnProperty.call(value, "ciphertext")) {
    return value;
  }
  const keys = allCipherKeys();
  if (!keys.length) {
    // Encrypted data without a usable key must never be surfaced as a raw
    // ciphertext object (callers would mistake it for a record).
    return null;
  }
  for (const key of keys) {
    try {
      return await decryptPayload(value, key);
    } catch {
      // Wrong key (e.g. another user's PIN-protected record) or tampered
      // payload: try the next fall-back, then fail safely with null. The
      // record itself is left untouched so its owner can still read it.
    }
  }
  return null;
}

function isCryptoKey(value) {
  return !!value && typeof value === "object" && value.type === "secret" &&
    value.algorithm && value.algorithm.name === "AES-GCM";
}

function isCiphertextEnvelope(value) {
  return !!value && typeof value === "object" && typeof value.ciphertext === "string";
}

async function loadOrCreateSqliteCryptoKey(driver) {
  const record = await driver.get(DEVICE_KEY_STORE, DEVICE_KEY_ID);
  let bytes = null;
  if (record && typeof record.value === "string" && record.value) {
    try {
      const decoded = base64ToBytes(record.value);
      if (decoded.length === 32) bytes = decoded;
    } catch {
      bytes = null;
    }
  }
  if (!bytes) {
    bytes = randomBytes(32);
    await driver.put(DEVICE_KEY_STORE, { id: DEVICE_KEY_ID, value: bytesToBase64(bytes) });
  }
  return await crypto.subtle.importKey("raw", bytes, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

// One-time Android migration from the WebView IndexedDB database to the native
// encrypted SQLite database.
//
// Safety rules:
//  - every source record is decrypted before anything is written, so an
//    unreadable credential/key aborts the migration instead of copying a hole;
//  - values are re-encrypted with the new per-install SQLite key;
//  - every copied record is read back and decrypted before the marker is set;
//  - the IndexedDB copy is never deleted, so a failed migration cannot lose a
//    queued or unsynced write.
async function prepareSqliteStorage(sqlite, indexedDbOverride = null) {
  let switchedToSqliteKey = false;
  try {
    const marker = await sqlite.get(SQLITE_META_STORE, SQLITE_MIGRATION_KEY);
    if (marker && marker.value && marker.value.completedAt) return true;

    let idb = indexedDbOverride;
    if (!idb) {
      if (typeof indexedDB === "undefined") {
        // No source database exists at all (fresh install or a WebView without
        // IndexedDB), so there is nothing to copy.
        await sqlite.put(SQLITE_META_STORE, {
          id: SQLITE_MIGRATION_KEY,
          value: { completedAt: new Date().toISOString(), source: "none", counts: {} },
        });
        return true;
      }
      try {
        idb = createIndexedDbDriver(await openIndexedDb());
      } catch {
        // IndexedDB exists but could not be opened. Do not claim migration:
        // the caller falls back to IndexedDB and the copy retries later instead
        // of permanently marking a source database as empty.
        return false;
      }
    }

    try {
      const source = {};
      let total = 0;
      for (const storeName of STORE_NAMES) {
        if (storeName === DEVICE_KEY_STORE) continue;
        const rows = await idb.getAll(storeName);
        source[storeName] = rows;
        total += rows.length;
      }

      if (total === 0) {
        await sqlite.put(SQLITE_META_STORE, {
          id: SQLITE_MIGRATION_KEY,
          value: { completedAt: new Date().toISOString(), source: "none", counts: {} },
        });
        return true;
      }

      // Decrypt the old IndexedDB records with the old device key before the
      // SQLite key is created. Legacy plaintext records (written before a key
      // existed) pass through unchanged.
      const oldKeyRecord = await idb.get(DEVICE_KEY_STORE, DEVICE_KEY_ID);
      const oldKey = isCryptoKey(oldKeyRecord && oldKeyRecord.value) ? oldKeyRecord.value : null;
      const previousDeviceKey = deviceCipherKey;
      const previousUserKey = userCipherKey;
      const plaintext = {};
      try {
        deviceCipherKey = oldKey || null;
        userCipherKey = null;
        for (const storeName of STORE_NAMES) {
          if (storeName === DEVICE_KEY_STORE) continue;
          plaintext[storeName] = [];
          for (const row of source[storeName]) {
            const value = await maybeDecryptValue(storeName, row.value);
            if (value === null && isCiphertextEnvelope(row.value)) {
              throw new Error(`Cannot decrypt ${storeName} record ${row.id}.`);
            }
            plaintext[storeName].push({ id: normalizeKey(row.id), value });
          }
        }
      } finally {
        deviceCipherKey = previousDeviceKey;
        userCipherKey = previousUserKey;
      }

      // Re-encrypt with the new SQLite key. The key is stored in the same
      // SQLCipher-encrypted file, so the base64 text is not exposed at rest.
      deviceCipherKey = null;
      userCipherKey = null;
      const newKey = await loadOrCreateSqliteCryptoKey(sqlite);
      deviceCipherKey = newKey;
      switchedToSqliteKey = true;

      const written = {};
      for (const storeName of STORE_NAMES) {
        if (storeName === DEVICE_KEY_STORE) continue;
        written[storeName] = 0;
        for (const record of plaintext[storeName] || []) {
          await writeValueToDriver(sqlite, storeName, record.id, record.value);
          written[storeName] += 1;
        }
      }

      // Verify every copied record is readable before declaring success.
      for (const storeName of STORE_NAMES) {
        if (storeName === DEVICE_KEY_STORE) continue;
        const rows = await sqlite.getAll(storeName);
        if (rows.length < (written[storeName] || 0)) {
          throw new Error(`SQLite verification failed for ${storeName}.`);
        }
        for (const row of rows) {
          const value = await maybeDecryptValue(storeName, row.value);
          if (value === null && isCiphertextEnvelope(row.value)) {
            throw new Error(`SQLite verification could not read ${storeName} record ${row.id}.`);
          }
        }
      }

      await sqlite.put(SQLITE_META_STORE, {
        id: SQLITE_MIGRATION_KEY,
        value: { completedAt: new Date().toISOString(), source: "indexeddb", counts: written },
      });
      return true;
    } finally {
      if (idb) idb.close();
    }
  } catch {
    if (switchedToSqliteKey) { deviceCipherKey = null; userCipherKey = null; }
    return false;
  }
}

const OFFLINE_DB_NAME = DB_NAME;
const OFFLINE_DB_VERSION = DB_VERSION;

export async function initOfflineDb() {
  const driver = await getDatabase();
  return {
    dbName: DB_NAME,
    version: DB_VERSION,
    stores: STORE_NAMES,
    backend: driver.type,
  };
}

export async function upsertStoreValue(storeName, key, value) {
  if (!STORE_NAMES.includes(storeName)) {
    throw new Error(`Unsupported offline store: ${storeName}`);
  }
  return await writeToStore(storeName, key, value);
}

export async function readStoreValue(storeName, key) {
  if (!STORE_NAMES.includes(storeName)) {
    throw new Error(`Unsupported offline store: ${storeName}`);
  }
  return await readFromStore(storeName, key);
}

export async function listStoreEntries(storeName) {
  if (!STORE_NAMES.includes(storeName)) {
    throw new Error(`Unsupported offline store: ${storeName}`);
  }
  return await listStoreValues(storeName);
}

export async function clearStoreEntries(storeName) {
  if (!STORE_NAMES.includes(storeName)) {
    throw new Error(`Unsupported offline store: ${storeName}`);
  }
  return await clearStore(storeName);
}

// One-way, non-destructive re-encryption pass after a password-backed login:
// this user's legacy records (written with the device key by an older build)
// are read through the decrypt fall-back and written again with the current
// write key — their PIN-wrapped key for financial stores. Records belonging
// to another user, and records that cannot be decrypted, are left untouched
// (never deleted, never re-keyed to the wrong user), so their owner can
// still recover them at their next login.
export async function migrateOfflineStoresToDeviceKey(username = null) {
  const ready = await ensureOfflineCryptoKey();
  if (!ready) return false;
  const actor = username ? normalizeUsername(username) : userCipherUsername || null;

  const records = [];
  for (const storeName of SENSITIVE_STORE_NAMES) {
    if (storeName === "auth") continue; // credential records stay device-key readable
    try {
      const found = await listStoreRecords(storeName);
      found.forEach((record) => records.push({ storeName, ...record }));
    } catch {
      // A single unreadable store must not block the rest of the migration.
    }
  }

  for (const record of records) {
    if (actor && PIN_PROTECTED_STORES.has(record.storeName)) {
      const owner = recordOwner(record.storeName, record.value);
      // Known to belong to someone else: leave it exactly as it is.
      if (owner && owner !== actor) continue;
    }
    try {
      await writeToStore(record.storeName, record.id, record.value);
    } catch {
      return false;
    }
  }
  return true;
}

// Who a financial offline record belongs to, when it says so. Queue entries
// carry `actor` (or a payload username); snapshots/cache carry `username`.
function recordOwner(storeName, value) {
  if (!value || typeof value !== "object") return "";
  if (storeName === "syncQueue") {
    return String(
      value.actor || value.payload?.username || value.payload?.user ||
      value.payload?.adminUsername || value.metadata?.username || "",
    );
  }
  return String(value.username || "");
}

// Queue entries must replay in the order the user made them, because later
// writes can depend on earlier ones (create -> edit -> delete). Two writes in
// the same millisecond would otherwise tie and be reordered by their random
// UUID on the next read. This tiny monotonic clock makes createdAt strictly
// increasing; it is only used for ordering, never as a business timestamp.
let syncOrderFloor = 0;
let syncOrderReady = null;

async function primeSyncOrderFloor() {
  if (!syncOrderReady) {
    syncOrderReady = (async () => {
      try {
        const existing = await listStoreRecords("syncQueue");
        existing.forEach((record) => {
          const parsed = Date.parse(record?.value?.createdAt || "");
          if (Number.isFinite(parsed) && parsed > syncOrderFloor) syncOrderFloor = parsed;
        });
      } catch {
        // An unreadable queue must not prevent a new write from being queued.
      }
    })();
  }
  return syncOrderReady;
}

function nextSyncCreatedAt() {
  const next = Math.max(Date.now(), syncOrderFloor + 1);
  syncOrderFloor = next;
  return new Date(next).toISOString();
}

export async function enqueueSyncOp(operation, payload, metadata = {}) {
  const ready = await ensureOfflineCryptoKey();
  if (!ready) {
    const error = new Error(
      "Offline encryption is unavailable, so this change could not be queued safely. Reconnect and try again.",
    );
    error.code = "OFFLINE_CRYPTO_UNAVAILABLE";
    throw error;
  }
  await primeSyncOrderFloor();
  const now = nextSyncCreatedAt();
  const entry = {
    id: metadata.id || createSyncId(),
    operation,
    payload,
    status: "pending",
    createdAt: metadata.createdAt || now,
    updatedAt: metadata.updatedAt || now,
    attempts: 0,
    lastError: null,
    ...metadata,
  };
  await upsertStoreValue("syncQueue", entry.id, entry);
  return entry;
}

export async function getPendingSyncOps(username = null) {
  const entries = await listStoreEntries("syncQueue");
  const actor = username ? normalizeUsername(username) : null;
  return entries
    .filter((entry) => entry && entry.status === "pending")
    // Per-user isolation: another user's preserved work is never surfaced in
    // this user's UI. (PIN-protected entries of other users also decrypt to
    // null above; this covers legacy device-key entries that still carry an
    // actor.) Entries with no actor are legacy and stay visible/replayable.
    .filter((entry) => {
      if (!actor) return true;
      const owner = recordOwner("syncQueue", entry);
      return !owner || owner === actor;
    })
    // IndexedDB returns records in key order, which is random UUID order. The
    // mutation order the user actually performed is createdAt order; preserving
    // it keeps dependent writes (create before edit/delete) replayable.
    .sort((a, b) => {
      const at = String(a.createdAt || "");
      const bt = String(b.createdAt || "");
      if (at !== bt) return at < bt ? -1 : 1;
      return String(a.id).localeCompare(String(b.id));
    });
}

async function updateSyncOp(id, changes = {}) {
  const record = await readStoreValue("syncQueue", id);
  if (!record) return null;
  const updated = {
    ...record,
    ...changes,
    updatedAt: new Date().toISOString(),
  };
  await upsertStoreValue("syncQueue", id, updated);
  return updated;
}

export async function markSyncOpDone(id) {
  return await updateSyncOp(id, {
    status: "done",
    lastError: null,
    lastErrorCode: null,
    nextAttemptAt: null,
  });
}

// A rejected operation is kept (never deleted) but removed from the pending
// set so it cannot block the queue forever. Reconciliation can therefore still
// show the user that their local change was not accepted by the server.
export async function markSyncOpFailed(id, error, code = null) {
  const record = await readStoreValue("syncQueue", id);
  if (!record) return null;
  return await updateSyncOp(id, {
    status: "failed",
    attempts: (record.attempts || 0) + 1,
    lastError: error ? String(error.message || error) : "Rejected by the server.",
    lastErrorCode: code || null,
    nextAttemptAt: null,
  });
}

// Puts a retryable operation back in the pending state without changing its
// id, requestId or position, and records when it may be attempted again. The
// backoff delay is persisted, so closing the app does not reset it.
export async function markSyncOpRetry(id, error) {
  const record = await readStoreValue("syncQueue", id);
  if (!record) return null;
  const attempts = (record.attempts || 0) + 1;
  return await updateSyncOp(id, {
    status: "pending",
    attempts,
    lastError: error ? String(error.message || error) : "Network error.",
    nextAttemptAt: computeNextAttemptAt(attempts),
  });
}

// Manual retry: puts every failed operation of this user back in the pending
// set and clears its backoff so the next drain runs immediately. The records
// keep their last error until the server accepts them, so a repeated failure
// keeps the original explanation.
export async function retryFailedSyncOps(username = null) {
  const entries = await listStoreEntries("syncQueue");
  const actor = username ? String(username) : null;
  let retried = 0;
  for (const entry of entries) {
    if (!entry || entry.status !== "failed") continue;
    if (actor) {
      const entryActor = entry.actor || entry.payload?.username || entry.payload?.user || entry.payload?.adminUsername;
      if (String(entryActor || "") !== actor) continue;
    }
    await updateSyncOp(entry.id, {
      status: "pending",
      nextAttemptAt: null,
    });
    retried += 1;
  }
  return retried;
}

const COMPLETED_OP_RETENTION_MS = 24 * 60 * 60 * 1000;

// Snapshot of the queue for the UI: how many writes are waiting, how many are
// waiting on backoff, how many the server rejected, and the next scheduled
// attempt. Completed operations older than a day are pruned here so the store
// does not grow without bound; pending and failed operations are never pruned.
export async function getSyncQueueSummary(username = null, now = Date.now()) {
  const entries = await listStoreEntries("syncQueue");
  const actor = username ? String(username) : null;
  const summary = {
    pending: 0,
    due: 0,
    failed: 0,
    done: 0,
    lastError: "",
    nextAttemptAt: "",
    oldestPendingAt: "",
    failedItems: [],
  };

  for (const entry of entries) {
    if (!entry) continue;
    const entryActor = entry.actor || entry.payload?.username || entry.payload?.user || entry.payload?.adminUsername;
    const scoped = !actor || String(entryActor || "") === actor;

    if (entry.status === "pending" && scoped) {
      summary.pending += 1;
      const next = Date.parse(entry.nextAttemptAt || "");
      if (!Number.isFinite(next) || next <= now) {
        summary.due += 1;
      } else if (!summary.nextAttemptAt || next < Date.parse(summary.nextAttemptAt)) {
        summary.nextAttemptAt = new Date(next).toISOString();
      }
      if (!summary.oldestPendingAt || String(entry.createdAt || "") < summary.oldestPendingAt) {
        summary.oldestPendingAt = String(entry.createdAt || "");
      }
      if (entry.lastError) summary.lastError = String(entry.lastError);
    }

    if (entry.status === "failed" && scoped) {
      summary.failed += 1;
      if (entry.lastError) summary.lastError = String(entry.lastError);
      summary.failedItems.push({
        id: entry.id,
        operation: entry.operation,
        error: entry.lastError || "Rejected by the server.",
        code: entry.lastErrorCode || null,
        createdAt: entry.createdAt || "",
      });
    }

    if (entry.status === "done") {
      summary.done += 1;
      const finished = Date.parse(entry.updatedAt || entry.createdAt || "");
      if (Number.isFinite(finished) && finished < now - COMPLETED_OP_RETENTION_MS) {
        try {
          await deleteFromStore("syncQueue", entry.id);
        } catch {
          // Pruning is housekeeping; a failure must not break the summary.
        }
      }
    }
  }

  if (summary.nextAttemptAt && Date.parse(summary.nextAttemptAt) <= now) {
    summary.nextAttemptAt = "";
  }
  summary.failedItems = summary.failedItems.slice(0, 20);
  return summary;
}

export async function deriveOfflineVerifier(username, password, salt = DEFAULT_PBKDF2_SALT) {
  const safeUsername = normalizeUsername(username);
  const safePassword = typeof password === "string" ? password : String(password ?? "");
  const saltHex = typeof salt === "string" && salt.length > 0 ? salt : DEFAULT_PBKDF2_SALT;
  const derived = await derivePasswordKey(safeUsername, safePassword, saltHex, DEFAULT_PBKDF2_ITERATIONS);
  const raw = await crypto.subtle.exportKey("raw", derived);
  return bytesToHex(new Uint8Array(raw));
}

async function getOfflineCredentialKey(username, password, record = null) {
  const safeUsername = normalizeUsername(username);
  const snapshot = record || (await getOfflineCredentialRecord(safeUsername));
  if (!snapshot || !snapshot.username) return null;
  const key = await derivePasswordKey(safeUsername, password, snapshot.salt || DEFAULT_PBKDF2_SALT, Number(snapshot.iterations || DEFAULT_PBKDF2_ITERATIONS));
  if (!snapshot.encryptedKey || !snapshot.keyIv) return null;
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(snapshot.keyIv) },
    key,
    base64ToBytes(snapshot.encryptedKey),
  );
  return crypto.subtle.importKey("raw", decrypted, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

// Stores/refreshes the offline credential. The per-user data key is STABLE:
// if an existing credential can be unwrapped with this password, the same
// key bytes are re-wrapped under a fresh salt, so financial records written
// in earlier sessions (including preserved unsynced work) stay readable. A
// new key is generated only for a first credential or when the old one
// cannot be unwrapped with the supplied password (e.g. after an admin PIN
// reset — records sealed under the old key then stay unreadable, never
// deleted; see docs/OFFLINE_SYNC.md limitations).
export async function storeOfflineCredential(username, password, expiresAtMs = null) {
  const safeUsername = normalizeUsername(username);
  await ensureOfflineCryptoKey();
  const expiresAt = Number.isFinite(expiresAtMs) ? Number(expiresAtMs) : Date.now() + (7 * 24 * 60 * 60 * 1000);

  let appKeyBytes = null;
  try {
    const existing = await readStoreValue("auth", safeUsername);
    if (existing && existing.encryptedKey && existing.keyIv) {
      const oldRunKey = await derivePasswordKey(
        safeUsername, password, existing.salt,
        Number(existing.iterations || DEFAULT_PBKDF2_ITERATIONS),
      );
      const unwrapped = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: base64ToBytes(existing.keyIv) },
        oldRunKey,
        base64ToBytes(existing.encryptedKey),
      );
      if (unwrapped.byteLength === 32) appKeyBytes = new Uint8Array(unwrapped);
    }
  } catch {
    appKeyBytes = null;
  }
  if (!appKeyBytes) {
    const appKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    appKeyBytes = new Uint8Array(await crypto.subtle.exportKey("raw", appKey));
  }

  const salt = randomHex(16);
  const verifier = await deriveOfflineVerifier(safeUsername, password, salt);
  const keyMaterial = await derivePasswordKey(safeUsername, password, salt, DEFAULT_PBKDF2_ITERATIONS);
  const keyIv = randomBytes(12);
  const encryptedKey = await crypto.subtle.encrypt({ name: "AES-GCM", iv: keyIv }, keyMaterial, appKeyBytes);
  const record = {
    username: safeUsername,
    salt,
    iterations: DEFAULT_PBKDF2_ITERATIONS,
    verifier,
    keyIv: bytesToBase64(keyIv),
    encryptedKey: bytesToBase64(new Uint8Array(encryptedKey)),
    expiresAt,
    lastAuthenticatedAt: Date.now(),
    updatedAt: new Date().toISOString(),
  };

  await upsertStoreValue("auth", safeUsername, record);
  // The user just proved this password, so load their key for the session:
  // financial writes from here on are PIN-gated even on a first login.
  userCipherKey = await crypto.subtle.importKey(
    "raw", appKeyBytes, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
  userCipherUsername = safeUsername;
  return record;
}

// PIN change: re-wrap the SAME per-user data key under the new PIN so
// preserved unsynced work survives the change. Returns false (leaving the
// old credential untouched) when the old PIN cannot unwrap the key.
export async function rewrapOfflineCredential(username, oldPassword, newPassword, expiresAtMs = null) {
  const safeUsername = normalizeUsername(username);
  await ensureOfflineCryptoKey();
  const existing = await readStoreValue("auth", safeUsername).catch(() => null);
  if (!existing || !existing.encryptedKey || !existing.keyIv) return false;
  let appKeyBytes;
  try {
    const oldRunKey = await derivePasswordKey(
      safeUsername, oldPassword, existing.salt,
      Number(existing.iterations || DEFAULT_PBKDF2_ITERATIONS),
    );
    const unwrapped = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(existing.keyIv) },
      oldRunKey,
      base64ToBytes(existing.encryptedKey),
    );
    if (unwrapped.byteLength !== 32) return false;
    appKeyBytes = new Uint8Array(unwrapped);
  } catch {
    return false;
  }
  const expiresAt = Number.isFinite(expiresAtMs)
    ? Number(expiresAtMs)
    : Number(existing.expiresAt) || Date.now() + (7 * 24 * 60 * 60 * 1000);
  const salt = randomHex(16);
  const verifier = await deriveOfflineVerifier(safeUsername, newPassword, salt);
  const keyMaterial = await derivePasswordKey(safeUsername, newPassword, salt, DEFAULT_PBKDF2_ITERATIONS);
  const keyIv = randomBytes(12);
  const encryptedKey = await crypto.subtle.encrypt({ name: "AES-GCM", iv: keyIv }, keyMaterial, appKeyBytes);
  await upsertStoreValue("auth", safeUsername, {
    ...existing,
    username: safeUsername,
    salt,
    iterations: DEFAULT_PBKDF2_ITERATIONS,
    verifier,
    keyIv: bytesToBase64(keyIv),
    encryptedKey: bytesToBase64(new Uint8Array(encryptedKey)),
    expiresAt,
    updatedAt: new Date().toISOString(),
  });
  userCipherKey = await crypto.subtle.importKey(
    "raw", appKeyBytes, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
  userCipherUsername = safeUsername;
  return true;
}

export async function storeOfflineSessionSnapshot(username, password, snapshot = null, expiresAtMs = null) {
  const safeUsername = normalizeUsername(username);
  const record = await getOfflineCredentialRecord(safeUsername);
  if (!record) return null;
  const key = await getOfflineCredentialKey(safeUsername, password, record);
  if (!key || !snapshot) return null;
  const encrypted = await encryptPayload(snapshot, key);
  const expiresAt = Number.isFinite(expiresAtMs) ? Number(expiresAtMs) : Date.now() + (7 * 24 * 60 * 60 * 1000);
  const payload = {
    username: safeUsername,
    expiresAt,
    encrypted,
    updatedAt: new Date().toISOString(),
  };
  await upsertStoreValue("meta", `offline-session:${safeUsername}`, payload);
  return payload;
}

export async function loadOfflineSessionSnapshot(username, password, now = Date.now()) {
  const safeUsername = normalizeUsername(username);
  const record = await getOfflineCredentialRecord(safeUsername, now);
  if (!record) return null;
  const key = await getOfflineCredentialKey(safeUsername, password, record);
  if (!key) return null;
  const payload = await readStoreValue("meta", `offline-session:${safeUsername}`);
  if (!payload || !payload.encrypted) return null;
  try {
    const decrypted = await decryptPayload(payload.encrypted, key);
    if (!decrypted || decrypted.username !== safeUsername) return null;
    return decrypted;
  } catch {
    // A corrupted or re-keyed snapshot must fail closed, not crash login.
    return null;
  }
}

// Last server payload for this user. It is encrypted like the other local
// stores and is only ever written after a successful authenticated load, so it
// cannot contain wallets the user was not allowed to see.
export async function saveOfflineDataSnapshot(username, data) {
  const safeUsername = normalizeUsername(username);
  if (!safeUsername) return null;
  // Fail closed like saveApiCache: never persist a readable snapshot.
  const ready = await ensureOfflineCryptoKey();
  if (!ready) return null;
  const payload = {
    username: safeUsername,
    updatedAt: new Date().toISOString(),
    data: data || {},
  };
  await upsertStoreValue("snapshots", `data:${safeUsername}`, payload);
  return payload;
}

export async function loadOfflineDataSnapshot(username) {
  const safeUsername = normalizeUsername(username);
  if (!safeUsername) return null;
  const payload = await readStoreValue("snapshots", `data:${safeUsername}`);
  if (!payload || payload.username !== safeUsername || !payload.data) return null;
  return payload;
}

async function clearOfflineDataSnapshot(username) {
  const safeUsername = normalizeUsername(username);
  if (!safeUsername) return false;
  return await deleteFromStore("snapshots", `data:${safeUsername}`);
}

// ------------------------------------------------------------
// ENCRYPTED PER-REQUEST READ CACHE
// ------------------------------------------------------------
// The startup snapshot covers the dashboard. The modules below (reports, loan
// and savings details, shop ledgers, accounts, categories, currencies) are
// loaded on demand, so they need their own last-known-good response. Values are
// stored in the same encrypted `snapshots` store under a per-user, per-action,
// per-parameter key. A cache entry is only written after a SUCCESS response and
// only when a device key is available, so financial data is never persisted in
// plaintext.
const API_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function stableSerialize(value) {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableSerialize).join(",") + "]";
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return "{" + keys.map((key) => JSON.stringify(key) + ":" + stableSerialize(value[key])).join(",") + "}";
}

// A short, deterministic key. The full parameter string is also stored inside
// the encrypted value and compared on read, so a hash collision is a cache miss
// (never another endpoint's data).
function apiCacheHash(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function buildApiCacheKey(username, action, params) {
  return `api:${username}:${action}:${apiCacheHash(stableSerialize(params))}`;
}

export async function saveApiCache(username, action, params, data, now = Date.now()) {
  const safeUsername = normalizeUsername(username);
  if (!safeUsername || !action || !data || data.status === "ERROR") return null;
  // Fail closed: if the device key cannot be loaded, do not write readable
  // financial data to disk. The next successful online load can cache it.
  const ready = await ensureOfflineCryptoKey();
  if (!ready) return null;
  const payload = {
    username: safeUsername,
    action: String(action),
    paramsKey: stableSerialize(params),
    cachedAt: new Date(now).toISOString(),
    cachedAtMs: now,
    data,
  };
  await upsertStoreValue("snapshots", buildApiCacheKey(safeUsername, action, params), payload);
  return payload;
}

export async function loadApiCache(username, action, params, now = Date.now(), maxAgeMs = API_CACHE_MAX_AGE_MS) {
  const safeUsername = normalizeUsername(username);
  if (!safeUsername || !action) return null;
  const payload = await readStoreValue("snapshots", buildApiCacheKey(safeUsername, action, params));
  if (!payload || payload.username !== safeUsername || payload.action !== String(action)) return null;
  if (payload.paramsKey !== stableSerialize(params)) return null;
  const age = now - Number(payload.cachedAtMs || 0);
  if (!Number.isFinite(age) || age < 0 || age > maxAgeMs) return null;
  return payload;
}

export async function pruneApiCache(username = "", now = Date.now(), maxAgeMs = API_CACHE_MAX_AGE_MS) {
  const safeUsername = normalizeUsername(username);
  const prefix = safeUsername ? `api:${safeUsername}:` : "api:";
  let removed = 0;
  try {
    const records = await listStoreRecords("snapshots");
    for (const record of records) {
      if (!String(record.id).startsWith(prefix)) continue;
      const age = now - Number(record.value?.cachedAtMs || 0);
      if (!Number.isFinite(age) || age < 0 || age > maxAgeMs) {
        await deleteFromStore("snapshots", record.id);
        removed += 1;
      }
    }
  } catch {
    // Cache pruning is housekeeping; never block the app on it.
  }
  return removed;
}

export async function clearApiCache(username = "") {
  const safeUsername = normalizeUsername(username);
  const prefix = safeUsername ? `api:${safeUsername}:` : "api:";
  let removed = 0;
  try {
    const records = await listStoreRecords("snapshots");
    for (const record of records) {
      if (!String(record.id).startsWith(prefix)) continue;
      await deleteFromStore("snapshots", record.id);
      removed += 1;
    }
  } catch {
    // Best-effort cleanup.
  }
  return removed;
}

export async function getOfflineCredentialRecord(username, now = Date.now()) {
  const safeUsername = normalizeUsername(username);
  const record = await readStoreValue("auth", safeUsername);
  if (!record || !record.verifier || !record.expiresAt) return null;
  if (Number(record.expiresAt) < now) return null;
  return record;
}

export async function isOfflineCredentialActive(username, now = Date.now()) {
  return !!(await getOfflineCredentialRecord(username, now));
}

export async function validateOfflineCredential(username, password, now = Date.now()) {
  const safeUsername = normalizeUsername(username);
  const record = await getOfflineCredentialRecord(safeUsername, now);
  if (!record) return false;
  const expected = await deriveOfflineVerifier(safeUsername, password, record.salt || DEFAULT_PBKDF2_SALT);
  return record.verifier === expected;
}

export async function clearOfflineCredential(username) {
  const safeUsername = normalizeUsername(username);
  await deleteFromStore("meta", `offline-session:${safeUsername}`);
  return await deleteFromStore("auth", safeUsername);
}

// How much unsynced work this user has on the device: pending (not yet
// accepted by the server) + failed (rejected, kept for retry/review).
// Drives the logout warning; other users' entries are never counted.
export async function countUnsyncedSyncOps(username) {
  const safeUsername = normalizeUsername(username);
  if (!safeUsername) return { pending: 0, failed: 0, total: 0 };
  await ensureOfflineCryptoKey().catch(() => false);
  const summary = await getSyncQueueSummary(safeUsername).catch(() => null);
  if (!summary) return { pending: 0, failed: 0, total: 0 };
  return {
    pending: summary.pending || 0,
    failed: summary.failed || 0,
    total: (summary.pending || 0) + (summary.failed || 0),
  };
}

// Logout cleanup for one user. Unsynced financial work is NEVER silently
// deleted:
//
//  - Default (and forced logout): pending/failed queue entries, the offline
//    credential and the data snapshot are PRESERVED, encrypted, for this
//    user only. They become readable again at their next login (PIN-wrapped
//    key) and sync then; another user cannot see or replay them.
//  - { discardQueue: true }: only after the user explicitly chose to throw
//    the unsynced work away in the logout dialog. Their queue entries are
//    deleted; snapshot/cache/credential are cleared as on a normal logout.
//  - { clearSessionData: true } with no discard: snapshot/cache/credential
//    cleared (normal logout with nothing pending) — queue still preserved
//    if anything is somehow still there.
//
// Other users' data on a shared device is never touched.
export async function clearUserOfflineData(username, options = {}) {
  const safeUsername = normalizeUsername(username);
  if (!safeUsername) return false;
  const discardQueue = options.discardQueue === true;
  const clearSessionData = discardQueue || options.clearSessionData === true;
  // Queue entries are encrypted; make sure keys are loaded so this user's
  // entries can be identified. Entries we cannot decrypt (another user's
  // PIN-protected work) are never deleted here.
  await ensureOfflineCryptoKey().catch(() => false);
  if (discardQueue) {
    try {
      const entries = await listStoreRecords("syncQueue");
      for (const record of entries) {
        const entry = record.value || {};
        if (entry.status !== "pending" && entry.status !== "failed") continue;
        if (recordOwner("syncQueue", entry) === safeUsername) {
          await deleteFromStore("syncQueue", record.id);
        }
      }
    } catch {
      // Best-effort: continue clearing the rest.
    }
  }
  if (clearSessionData) {
    if (!discardQueue) {
      // Never orphan preserved work: if anything unsynced is still queued,
      // the credential (PIN-wrapped key) and snapshot must survive with it,
      // whatever the caller asked for.
      const unsynced = await countUnsyncedSyncOps(safeUsername).catch(() => ({ total: 0 }));
      if (unsynced.total > 0) return true;
    }
    await clearOfflineDataSnapshot(safeUsername).catch(() => false);
    await clearApiCache(safeUsername).catch(() => 0);
    await clearOfflineCredential(safeUsername).catch(() => false);
  }
  return true;
}

export const OFFLINE_SQLITE_DB_NAME = SQLITE_OFFLINE_DB_NAME;

// Test hook: exercises the one-time migration against injectable source and
// target drivers without requiring a WebView or an Android device.
export { prepareSqliteStorage as __prepareSqliteStorageForTests };

export { DB_NAME, DB_VERSION, STORE_NAMES };
