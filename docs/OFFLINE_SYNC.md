# Offline + Online Mode — Implementation Notes and Sync Contract

This document describes what the app actually does today, so the behaviour can be
audited without reading the whole source tree. It also lists what is still not
implemented, so nothing here is mistaken for a finished requirement.

Last verification (before these notes were written):

- `npm test` — 141 tests passing (`node --test`, no browser required).
- `node --test "backend/tests/**/*.test.js"` — 154 backend tests passing.
- `npm run build` — production build succeeds; `dist/sw.js` contains the injected
  asset list and `dist/index.html` uses `/finance-app/` icon/manifest URLs.
- `npx cap sync android` — the SQLite plugin is registered and the web assets are
  copied into the Android project.
- `android\gradlew.bat assembleDebug` — debug APK builds successfully and contains
  `lib/*/libsqlcipher.so`.

Nothing in this document has been validated against a live Google Apps Script
deployment or on a physical Android device/emulator. Those runs still require
credentials/hardware. The SQLite integration is compile-verified only.

## 1. Application shell (Web / PWA)

- The web build is served from `/finance-app/` on GitHub Pages. The service worker
  is registered from `import.meta.env.BASE_URL`, never from a hard-coded `/sw.js`.
- `public/sw.js` derives every URL from `self.registration.scope`, so the same file
  works under any subpath. It caches the shell on install and falls back to the
  cached `index.html` for navigation requests when offline.
- `vite.config.js` (`offlineAppShell`) replaces the `PRECACHE` placeholder in
  `dist/sw.js` with the complete list of that build's hashed assets (JS, CSS,
  fonts, icons, manifest, `index.html`). This is what makes the *first* offline
  reload work; caching only `index.html` previously left the app without JS.
- Requests to the Apps Script endpoint (`…/exec`) are never cached by the service
  worker. Financial reads use the encrypted application cache described in §5
  instead.
- The Capacitor/Android build uses a relative base and does not register a service
  worker; the assets already live inside the APK.
- Manifest icons are generated from `resources/icon.png` into
  `public/icons/icon-192.png` and `public/icons/icon-512.png`.
- A cache version bump (`CACHE_VERSION` in `public/sw.js`) is the supported way to
  force clients to pick up a new shell. Older `amar-hisab-shell-*` caches are
  deleted on activation.

## 2. Authentication and the offline credential

- Every app open and every reload starts at the login screen. A stored session
  token is a memory of a previous visit, not proof of identity, so it is cleared
  at boot and never used to restore a session automatically.
- Login is username/password only. There is no PIN or biometric login path.
- An online login stores an encrypted offline credential and a session snapshot.
  The credential is valid for at most **7 days** (`expiresAt` is capped in
  `offlineDb.js`); after that, the app requires an online login.
- Offline data uses two AES-GCM key layers (see §5a for the honest limits):
  a per-install **device key** (non-extractable `CryptoKey` in IndexedDB; raw
  bytes inside the SQLCipher file on Android) and a **per-user key** wrapped
  with the user's PIN/password (PBKDF2-SHA256, 220k rounds) in their
  credential record. The plain password and unwrapped keys are never written
  to disk.
- On reconnect the active session is revalidated with `validateSession`. A
  rejected/expired session signs the user out; a network failure keeps the current
  session and data intact. An offline-password session cannot be revalidated: if
  the server is reachable it is rejected, so the user must sign in online.
- Local permissions and wallet access are only the last server-approved snapshot.
  The backend remains authoritative on every replayed operation.

## 3. Local database

`src/utils/offlineDb.js` exposes one storage API. The backend underneath it is
selected at runtime:

| Runtime | Backend | Encryption |
| --- | --- | --- |
| Web / PWA | IndexedDB `amar-hisab-offline`, version 2 | AES-GCM envelope per sensitive value, key is a non-extractable `CryptoKey` |
| Android (Capacitor) | SQLite `amar_hisab_offline` via `@capacitor-community/sqlite` | SQLCipher AES-256 whole-database encryption **plus** the same AES-GCM envelope |
| Tests / no storage | In-memory driver | In-memory only (never persisted) |

- Stores: `meta`, `auth`, `wallets`, `transactions`, `syncQueue`, `settings`,
  `snapshots`, `crypto`.
- The v2 IndexedDB upgrade only adds `snapshots` and `crypto`; existing v1 stores,
  queued writes and credentials are left untouched.
- SQLite uses one table, `offline_kv(store, id, value)`, with a primary key on
  `(store, id)`. Values are JSON; sensitive stores are additionally encrypted.
- The SQLCipher passphrase is generated once per install and stored by the plugin
  in `EncryptedSharedPreferences` backed by the Android Keystore. It never enters
  JavaScript storage or the APK.
- `android:allowBackup="false"`, `fullBackupContent="false"` and
  `res/xml/data_extraction_rules.xml` exclude the database and preferences from
  cloud backup and device transfer.
- Pending and failed queue entries are **never** pruned. Only completed (`done`)
  entries older than 24 hours are removed by `getSyncQueueSummary`.
- A snapshot that cannot be decrypted (for example after a device key was lost)
  fails closed to "no cached data" instead of throwing or leaking ciphertext.

### Android migration from IndexedDB

The first Android launch after the SQLite change performs a one-time copy:

1. Open the existing IndexedDB database through its own driver.
2. Decrypt every source record with the old IndexedDB device key into memory. A
   record that cannot be decrypted aborts the whole migration; it is never copied
   as a hole or overwritten with `null`.
3. Generate/reuse the SQLite device key, write every record through the normal
   encryption path, and read every row back to verify it decrypts.
4. Only then write the marker `__meta__/indexeddb-to-sqlite-v1` with the source and
   per-store counts.
5. The IndexedDB database is **not deleted**. If anything fails, the app falls back
   to IndexedDB with its queue intact, and the migration retries on a later launch.

If migration keeps failing, the app continues on IndexedDB instead of silently
starting with an empty SQLite database.

## 4. Sync queue

Operations the queue can replay (per-operation path and batch path share one
request builder, `src/utils/queuedMutationParams.js`):

| Operation | Backend action | Queueable while offline? |
| --- | --- | --- |
| `addTransaction`, `updateTransaction`, `deleteTransaction` | same-named actions | Yes |
| `addWallet` | `addWallet` | No — online-only (creating a wallet/identity must reach the server now) |
| `updateWallet`, `deleteWallet` | same-named actions | Yes, handled by their existing forms |
| `addLoan`, `updateLoan`, `deleteLoan` | same-named actions | `addLoan` yes; update/delete online-only |
| `addLoanRepayment` | `addLoanRepayment` | Yes |
| `updateLoanRepayment`, `deleteLoanRepayment` | `updateLoanPayment`, `deleteLoanPayment` | No (online-only) |
| `addLoanAddition` | `addLoanAddition` | Yes |
| `editLoanAddition`, `deleteLoanAddition` | `editLoanAddition`, `deleteLoanAddition` | No (online-only) |
| `createSavingsPlan`, `updateSavingsPlan`, `deleteSavingsPlan` | same-named actions | `createSavingsPlan` yes; update/delete online-only |
| `recordSavingsGroupContribution` | `recordSavingsGroupContribution` | Yes |
| `recordSavingsGroupPayout` | `recordSavingsGroupPayout` | No (online-only) |
| `addSavingsGroupMember`, `updateSavingsGroupMember`, `removeSavingsGroupMember` | same-named actions | No (online-only) |
| `setSavingsGroupRecipientOrder` | `setSavingsGroupRecipientOrder` | No (online-only) |
| `generateSavingsFixedInstallments` | `generateSavingsFixedInstallments` | No (online-only) |
| `addSavingsFixedPayment` | `addSavingsFixedPayment` | Yes |
| `closeSavingsFixedPlan` | `closeSavingsFixedPlan` | No (online-only) |
| `addSavingsFlexDeposit`, `addSavingsFlexWithdrawal` | same-named actions | Yes |
| `closeSavingsFlexPlan`, `deleteSavingsFlexTransaction` | same-named actions | No (online-only) |
| `createShopLedger`, `updateShopLedger`, `setShopLedgerStatus` | same-named actions | Yes |
| `addShopMarket`, `updateShopMarket`, `deleteShopMarket` | same-named actions | Yes |
| `addShopPayment`, `updateShopPayment`, `deleteShopPayment` | same-named actions | Yes |

"Queueable" means the backend handler dedupes on `requestId`, so a duplicate
delivery cannot apply the financial change twice. Operations marked online-only
are refused while offline (or when the network drops mid-request) with a clear
message; their form stays open and the user's input is preserved. They are never
reported as successfully saved. User creation (`addUser`) is likewise online-only,
and a queue entry for `addWallet` written by an older build is still allowed to
drain so no previously captured work is lost.

The policy lives in `src/utils/offlineWrites.js`:
`runOrQueueOffline({ operation, payload, metadata, online, execute })` runs online,
falls back to the queue only for network/transport failures, and throws
`OnlineOnlyError` (`code: "ONLINE_ONLY"`) instead of queuing a non-idempotent
write. An explicit backend rejection (`status: "ERROR"`) is always returned to the
caller and never queued.

Ordering and safety:

- Entries are replayed in `createdAt` order, not in IndexedDB key (UUID) order, so
  a create always replays before an edit/delete of the same record. A monotonic
  floor prevents two writes in the same millisecond from reordering.
- Each entry stores `operation`, `payload`, `actor`, `walletId`, `payloadSignature`,
  `conflictKey`, `requestId`, `clientId`, `attempts`, `lastError`, `lastErrorCode`
  and `nextAttemptAt`.
- `requestId`/`clientId` are stable for the life of the operation. A repeated save
  with the same `clientId` is deduplicated in the queue, and the backend's
  duplicate-request handling is the second line of defence.
- A pending delete removes a queued add for the same record after a restart, so a
  user who creates and then deletes an offline row does not resurrect it.
- Replay re-checks the current user identity, permissions and wallet access before
  calling the API (`canReplayQueuedOperation`). An operation the current session
  may no longer perform is not silently executed.
- Shop writes are stored as `{ shopId | marketId | paymentId, data }` so replay can
  rebuild the backend's `[id, data, caller]` contract without guessing the record id
  from the data object.

### Batched replay

- `flushSyncQueue` sends consecutive batchable entries through the new `syncBatch`
  backend action, in chunks of at most **40** (`SYNC_BATCH_MAX_OPS`, matching the
  server cap).
- Non-batchable and mixed operations fall back to the durable one-at-a-time path,
  so queue order and dependency order are preserved.
- Each entry in the batch is handled independently. A per-operation error is
  recorded against that entry only; later operations still run. A transport failure
  keeps the whole chunk pending with a backoff deadline.
- If the deployment does not support `syncBatch` (unknown action / whole-batch
  rejection), the engine falls back to sequential replay instead of losing work.
- The batch request is built by the same `buildQueuedMutationParams` helper as the
  single-operation path, so the two cannot drift.
- The server binds the caller from the session for every operation; a forged
  `user` inside a queued payload is ignored. Admin/user-management, currency,
  category, account-type, audit and backup actions are not batchable.

Results and retry policy:

- `done` — server confirmed. The optimistic row is replaced by the server row and
  marked `SyncStatus: "Synced"` with `SyncedAt`/`ServerReceivedAt`.
- `rejected` — the server refused the operation. The entry is kept as `failed`
  with its error and code; it stays visible and can be retried manually.
- `retryable` — network/transient failure. The entry stays `pending`, `attempts`
  is incremented, and `nextAttemptAt` is persisted.
- `auth` — an authentication failure stops replay without discarding or
  reordering the queue.
- Backoff: 15 s, 30 s, 60 s, 120 s … capped at 5 minutes
  (`src/utils/syncBackoff.js`). Automatic drains skip entries until they are due;
  "Sync now" and the details dialog retry failures immediately (`force: true`).
- At most one drain runs at a time per app instance. A forced drain queues behind
  an in-flight drain instead of running the same queue in parallel.

## 5. Offline reads (encrypted response cache)

- Read calls marked `{ cache: true }` in `src/api.js` store their last **SUCCESS**
  response in the encrypted `snapshots` store, keyed by
  `api:<username>:<action>:<hash(params)>`.
- The payload is encrypted with the signed-in user's PIN-wrapped key (device
  key only for pre-login/legacy writes). If no key is available the write is
  skipped (fail closed): financial data is never written in plaintext.
- Entries expire after **7 days**, matching the offline-login window. Expired
  entries are not served and are pruned after login (`pruneApiCache`).
- A cache fallback is only used for connectivity/transport problems, timeouts and
  5xx responses. Explicit HTTP 4xx responses, backend `status: "ERROR"` replies and
  auth failures (`SESSION_EXPIRED`, `INVALID_SESSION`, `AUTH_REQUIRED`) are never
  replaced with cached data.
- A response served from cache is returned with `offline: true` and `cachedAt`, so
  the UI can tell the user the data is last-known-good and may be stale.
- Cached reads covered today: transactions, transfer pairs, wallets, reports,
  loans and loan details, person active loans, savings plans and details, shop
  ledgers/details/reports, account types, financial accounts, currencies,
  categories.
- Logout and startup clear the in-memory cache namespace (`setApiCacheUser("")`).
  A clean logout also clears that user's snapshot/cache/credential; when
  unsynced work is preserved (see §7a) they stay, PIN-encrypted and keyed by
  username, so another user cannot read them and the owner can still use them
  for an offline login within the 7-day window.

## 5a. Encryption design and its limits (read before claiming "PIN-protected")

- `auth` and `meta` stores are encrypted with the **device key**. They must be
  readable before a PIN is entered, because the credential record holds the
  PIN-wrapped per-user key. **Device-key data is not PIN-protected:** anyone
  who can run this app's origin in the same browser profile (unlocked device,
  same OS user) can use the non-extractable device key through the app, and
  can copy the wrapped key + verifier to brute-force a short PIN offline
  (PBKDF2 220k rounds slows this; a 6-digit PIN is still weak).
- `syncQueue` and `snapshots` (unsynced work, data snapshot, API cache) are
  written with the **signed-in user's PIN-wrapped key** once they have logged
  in. Another user of the same device cannot decrypt them, and they stay
  unreadable after logout until the owner logs in again. The per-user key is
  stable across logins (re-wrapped under a fresh salt, never silently
  rotated), and a PIN change re-wraps the same key under the new PIN.
- Legacy records written with the device key by older builds remain readable
  via the device key as a decrypt fall-back and are migrated to the owner's
  per-user key at their next login. Records belonging to another user are
  never re-keyed or deleted by someone else's login/logout.
- **Recovery limits:** if the PIN is forgotten and reset by an Admin, or the
  browser storage/device key is cleared, PIN-protected records sealed under
  the old key cannot be decrypted. They are kept, not deleted, but are
  effectively unrecoverable — sync before a PIN reset whenever possible.
  Clearing site data destroys the queue like any local database.
- What this does **not** protect against: malware/XSS in the app origin while
  logged in, an unlocked device during an active session, or a weak PIN
  attacked offline as above. It is per-user isolation + at-rest encryption,
  not a substitute for device lock / OS account separation.

## 6. Timestamps

The optimistic row keeps these concepts separate:

| Field | Meaning |
| --- | --- |
| `Date` | Business date (`yyyy-MM-dd`). This is what reports use and what the server still receives, unchanged. |
| `TransactionDateTime` | Business date plus local wall-clock entry time (`yyyy-MM-dd HH:mm`). |
| `CreatedLocallyAt` | ISO instant the row was saved on the device. |
| `TimezoneOffset` | Minutes east of UTC at creation (UTC+6 → `360`). |
| `Timestamp` | Existing server/row timestamp field, unchanged. |
| `SyncStatus` | `Pending`, `Synced`, `Failed`, `Rejected` or `Conflict`. |
| `SyncedAt` | ISO instant the client saw the server confirm the row. |
| `ServerReceivedAt` | Server-side receipt instant when supplied; otherwise the confirmation instant. |

Extra fields are client-side only. The Apps Script schema (`Security.gs`
`addTransaction: ["o!"]`) accepts additional keys, so the request shape does not
change.

## 7. Visible sync state

`src/components/SyncStatusBar.jsx` is mounted under the header and shows exactly
one of:

- Offline, with the number of changes waiting.
- Syncing.
- Pending, with the next scheduled retry time.
- Failed, with a details dialog listing each rejected operation and its error.
- A brief "everything synced" confirmation.

`TransactionCard` also shows a per-row sync badge and the entry/sync timestamps in
its detail section.

## 7a. Logout and unsynced work

- Logout **never silently deletes** pending/failed queue entries. With
  unsynced work present, the logout dialog shows the exact count and offers:
  **sync now** (then log out if the queue drained), **keep encrypted on this
  device** (entries + credential + snapshot preserved for the owner's next
  login, invisible/unreplayable to other users), or **discard explicitly**
  (second confirmation; only then are that user's entries deleted).
- Forced logout (session expiry/revocation, another tab, PIN change)
  preserves the queue the same way. A clean logout with nothing pending
  clears snapshot/cache/credential as before; the storage layer refuses to
  clear the credential while unsynced work exists, so preserved work can
  never be orphaned from its key.
- Browser refresh / app restart: the queue is durable in IndexedDB/SQLite and
  pending rows are re-applied on top of the snapshot at the owner's next
  login; automatic sync resumes when connectivity returns.

## 8. Backend contract

- Existing per-operation actions are unchanged. Each replay still sends the
  existing `{ action, params, token }` envelope.
- A new `syncBatch` action accepts `[{ action, params }, …]` (up to 40). It:
  - binds the caller from the session and ignores a payload-supplied user;
  - only allows an explicit allowlist of mutating actions (`SYNC_BATCH_ACTIONS`);
  - validates each operation with the same schema as the per-operation path;
  - runs each operation under the existing mutating lock / idempotency handling;
  - returns `{ status: "SUCCESS", results: [{ id, status: "SUCCESS", result } |
    { id, status: "ERROR", code, message }] }`.
- `backend/Security.gs` holds the shared `validateActionParams_` used by both the
  router and the batch path, and the `syncBatch: ["a", "sn"]` schema.
- The backend remains authoritative for identity, roles, permissions, wallet
  access, balances, validation and duplicate requests.
- PIN hashing on the backend is PBKDF2-HMAC-SHA256, 60,000 iterations,
  unique 32-byte random salt per PIN, stored as
  `pbkdf2-sha256:<iterations>:<salt-hex>:<hash-hex>` (`backend/Security.gs`),
  with the Script-Properties pepper in the password material. Legacy
  hmac-sha256 / sha256 / plaintext records verify once and rehash on login.
  Argon2id is not available in Apps Script. Offline keys are never derived
  from the raw PIN: the per-user random AES-GCM key is wrapped with
  PBKDF2-HMAC-SHA256 (220k rounds, per-record salt) client-side.

## 9. Not implemented (do not assume these exist)

- Argon2id password hashing (unavailable in Apps Script; PBKDF2-HMAC-SHA256
  60k is used server-side). Live Apps Script timing of 60k Utilities HMAC
  rounds still needs staging measurement.
- Offline-first write workflows for: user management, settings, categories,
  account-type administration, audit log and backup/restore. These remain
  server-dependent. Their reads may still use the cache where listed in §5.
- Physical Android device / emulator runtime testing of the SQLite path, SQLCipher
  key handling, and the one-time IndexedDB migration. The APK compiles and the
  migration is unit-tested with injectable drivers, but no device was connected in
  this environment.
- Live Apps Script, real browser IndexedDB/CryptoKey/service-worker reload testing.
- Any production deployment or push of these changes.

## 10. Rollback

The client changes are additive; the backend change is a single new action.

1. Redeploy the previous `dist/` (or previous release artifact). If the new
   `syncBatch` action must also be withdrawn, redeploy the previous Apps Script
   project; an older client never calls `syncBatch`, so leaving it deployed is
   harmless.
2. If a service worker must be removed, serve a `sw.js` that calls
   `self.registration.unregister()` or bump `CACHE_VERSION` and let activation
   clear old `amar-hisab-shell-*` caches.
3. The IndexedDB schema is version 2 and additive. A client running an older build
   will ignore the new stores; queued operations remain intact and are replayed by
   whichever build drains them.
4. Android rollback: an older APK keeps using IndexedDB, which the migration never
   deletes. Writes made in SQLite **after** migration are not copied back to
   IndexedDB, so drain the queue and export a backup before downgrading. Do **not**
   delete `amar-hisab-offline` or the SQLite database during a rollback.
5. Do not clear IndexedDB or SQLite as part of a rollback: pending writes are user
   data and are never discarded automatically.

## 11. Verification commands

```bash
npm test                                      # frontend: offline DB, SQLite driver/migration, queue, backoff, cache, shell
node --test "backend/tests/**/*.test.js"      # backend: handlers, schema, batch, idempotency
npm run build                                 # production web build + service-worker manifest injection
npx cap sync android                          # register native plugins and copy web assets
```

Build the debug APK on Windows (JDK 21 + Android SDK 35/36):

```powershell
$env:JAVA_HOME='C:\Program Files\Eclipse Adoptium\jdk-21.0.13.9-hotspot'
$env:ANDROID_HOME="$env:LOCALAPPDATA\Android\Sdk"
cd android
.\gradlew.bat assembleDebug
```

The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`. Verify
that SQLCipher was packaged:

```powershell
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip=[System.IO.Compression.ZipFile]::OpenRead((Resolve-Path 'app\build\outputs\apk\debug\app-debug.apk'))
$zip.Entries | Where-Object { $_.FullName -match 'libsqlcipher' } | Select-Object FullName
$zip.Dispose()
```

Inspect the built shell:

```powershell
Select-String -Path dist\sw.js -Pattern 'PRECACHE_RAW'
Select-String -Path dist\index.html -Pattern 'manifest|icons/'
```
