# Build, Test & Live-Integration Status Report

**Date:** 2026-12-29 Â· **Workspace:** `D:\Amar Hisab\Amar Hisab V2` Â· **Node:** v26.15.1 (`engines.node >= 22.12.0`)

## 1. Final verification (all PASS locally)

| Check | Command | Result |
|---|---|---|
| Static backend syntax / references / router / batch actions | `node ".../audit/check-refs.js"` | 20 `.gs` files, 517 functions, **0 syntax errors**, **0 duplicate declarations**, **92 router entries / 0 missing handlers**, **41 batch actions / 0 unmapped**; 5 benign static false positives (string literals/comments) |
| Full backend suite | `node --test --test-reporter=tap "backend/tests/**/*.test.js"` | **169 tests, 169 pass, 0 fail** (`backend-final.tap`) |
| Frontend undefined-identifier static guard | `node --test tests/frontendUndefinedRefs.test.js` | 75 `src` modules parsed, **0 undefined identifiers** (catches dropped imports that Vite/esbuild silently allow) |
| Full frontend + offline sync suite | `npm test` | **186 tests, 186 pass, 0 fail** |
| Production build | `npm run build` | **PASS** (`âœ“ built in 3.23s`; only chunk-size advisory warnings) |
| Hardcoded backend URL scan | ripgrep over `.gs/.js/.jsx/.yml` | **0** hardcoded `script.google.com/macros/s/AKfycb...` endpoints |
| Encoding integrity | Node Buffer check on edited files | **0** U+FFFD replacement chars, no accidental BOM/CRLF corruption |

## 2. Regression coverage added for every required fix
`backend/tests/v2-fixes-regression.test.js` (9 tests):
1. Durable `RequestJournal` idempotency: failed validation does not poison the request id; replay proven after script-cache clear; changed payload => `DUPLICATE_REQUEST`.
2. Failed wallet ledger write returns `WRITE_FAILED` (never fake success) and stays retryable.
3. Same request id twice in the same router-held lock scope writes exactly one row, no nested lock acquisition.
4. `retryWalletProvisioning` recovers a `Failed` wallet without duplicating existing accounts; ADMIN-only; logs to `ProvisioningLog`.
5. `retryWalletProvisioning` refuses to activate a `Failed` wallet with zero accounts (`WALLET_RECOVERY_REQUIRED`).
6. DB-only dynamic categories, including an empty category registry (no hardcoded defaults).
7. Full Admin backup captures 9 master sheets (incl. `RequestJournal`, `ProvisioningLog`), all wallet spreadsheet snapshots (Active + Archived), `missingWalletSpreadsheets`, and wallet manifest.
8. V2 restore denies archived/out-of-scope wallets, enforces `MASTER_RESTORE_LOCKOUT`, and restores master + active wallet data.
9. Cross-wallet `userFinancialHistory_` and `currencyInUse_` scan every wallet spreadsheet; user deletion blocked by multi-wallet financial history.

Additional migrated suites: `accounts-phase3`, `wallets-accounts`, `transactions-accounts`, `accounts`, `accounts-cache`, `audit-retention`, `loans-payment-idempotency`, `savings`, `shop-credit-ledger`, `sync-batch`. Frontend config/offline coverage: `tests/apiUrlConfig.test.js`, `tests/offlineTransactions.test.js`, `tests/transactionBalance.test.js`, `tests/transactionEntry.test.js`.

## 3. Live integration â€” **UNVERIFIED (no staging access / credentials)**

The following **were NOT executed** against real Google infrastructure and must not be claimed as verified:
- Master spreadsheet bootstrap (`setupDatabase`, `INITIAL_ADMIN_USERNAME`/`INITIAL_ADMIN_PIN`) and WalletRegistry provisioning on real Drive
- Real Apps Script `LockService` concurrency/quota behavior and `PropertiesService` configuration
- Real multi-spreadsheet transfer partial-failure recovery
- Real V2 backup export / preview-first restore against live master + wallet spreadsheets
- Real GitHub Pages deployment with `vars.VITE_API_URL` and live Apps Script `/exec` endpoint
- Live end-to-end manual UI verification across Admin / Sub-Admin / User roles, wallet switching, offline queue replay

**No live backend, spreadsheet, deployment, real transaction, or user financial data was modified or accessed.**

## 4. Safe staging / UAT plan (recommended before production)
1. Create a **new standalone Apps Script project** and a **brand-new Master spreadsheet**; set Script Properties (`MASTER_SPREADSHEET_ID`, `ROOT_FOLDER_ID`, `ARCHIVE_FOLDER_ID`, `INITIAL_ADMIN_USERNAME`, `INITIAL_ADMIN_PIN`); run `setupDatabase()` once and confirm `INITIAL_ADMIN_PIN` is cleared.
2. Paste all `backend/*.gs` files and deploy a Web App (new deployment). Set `VITE_API_URL` (or `vars.VITE_API_URL` on GitHub Pages) to the **new V2 `/exec` URL**. Never reuse a V1 URL or spreadsheet.
3. On a **test copy with no real financial data**: create 2 wallets with distinct currencies and explicit initial accounts; verify `Provisioning` -> `Active`, `ProvisioningLog`, and `retryWalletProvisioning` on a deliberately failed attempt.
4. Exercise: DB-only category/account selectors; income/expense with duplicate `requestId` and changed payload; Bank Operation between custom accounts; cross-wallet transfer with separate `toAmount` and simulated partial credit; loans, savings (GROUP/FIXED/FLEXIBLE), shop credit payment + edit/delete; reports; audit retention.
5. Export a full Admin V2 manifest, preview a restore file in UI, restore into a fresh staging Master + wallet set, and verify row counts, balances, `RequestJournal`, and rollback on a deliberately malformed manifest.
6. Verify role/wallet-access isolation (Admin, Sub-Admin, User) and offline queue replay with duplicate/conflict responses.
7. Only after staging/UAT signs off, schedule a controlled cutover with a full pre-migration backup of the old app.
