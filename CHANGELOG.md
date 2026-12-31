## V6 Security & Financial Fixes (2026-12-31)
- CSP script unsafe-inline removed, XSS/API-URL hardening, PBKDF2 PIN 60k with migration, financial edge fixes (invalid stored amount, recipient order). Verified 265 frontend + 282 backend, build pass. See AUDIT_V6_SECURITY_FINANCIAL.md. Staging NOT done.

# Changelog - Amar Hisab V2

## V4 (complete audit & fix pass, 2026-12-30) — NOT deployed, staging NOT done
- Separate working copy of V3; V3 UI preserved. No GitHub push, no deployment, no live Sheets/Drive touched. Rasel approved keeping the safer rules: PIN minimum 6, future-dated movements rejected, group contributions current round only, payout exactly equals collected and goes to a member, legacy partial transfers refused for manual review.
- Node 24 everywhere: `engines >=24`, `.nvmrc` 24, CI node-version 24 (html2canvas-pro requires >=24).
- Offline logout no longer silently deletes unsynced data: pending queue is preserved encrypted per-user with warning/choices; forced logout preserves it; another user cannot see it.
- Currency precision is dynamic per currency (0/2/3 decimals, e.g. JPY/BDT/KWD), decimal-safe milliunit arithmetic, precision change blocked while in use, amount inputs use per-currency step/placeholder. Historical 2-decimal data unchanged.
- Archived wallets: Admin grant/revoke access in UI + backend (Admin-only, unknown IDs refused, save no longer strips unseen grants); archived wallet records are read-only via direct API (`WALLET_ARCHIVED`) while reads, restore/status, access changes and Admin backup-restore into archived still work.
- Hardcoded currency flags removed: flag/icon is configured currency metadata (Settings field + Currencies sheet `Flag` column, returned by backend, passed through the frontend registry); unknown currencies fall back to symbol/code.
- Backend hardening: user/currency deletion history scans fail closed and cover savings/shop; transaction lock timeout journals nothing (retryable); provisioning journals spreadsheet ID before Master mapping and retry adopts it (no duplicates/orphans); backup restore covers archived wallets, TransferLedger/WalletSettings, requires all master sheets; master restore reachable in UI only via explicit Admin opt-in checkbox + danger confirm (file-smuggled flag stripped); transfer/bank intent write failure aborts before debit.
- Money guards: TAKEN-loan cancel cannot overdraw (no partial writes); future-dated shop market/payment rejected on create/edit/bundled; non-Admin wallet creator with ADD_WALLET auto-granted access idempotently; savings fixed/flex closure is duplicate-credit safe on partial-write retry.
- Verified locally on Node v24.22.1: 270 frontend + 239 backend tests pass, production build passes. **Google Apps Script/Drive/Sheets staging integration NOT done** — requires Rasel-authorized staging deploy with fake money before production. See TEST_REPORT.md and AUDIT_V4.md.

## V2-Fixed-V3 UI (wallet-switcher polish, 2026-12-29)
- UI ONLY — backend/ unchanged (byte-identical), no calculation/API/permission/offline logic changes. Verified 239 frontend + 213 backend tests, build passes.
- One selected wallet at a time: wallet switch bar on every page (flag, name, currency, balance, বদলান button + wallet sheet), shown as a switch only when the user has permission for more than one wallet; selection remembered per user.
- Dashboard shows only the selected wallet: masked balance, accounts, this-month income/expense/net, due-loan strip, recent 5 transactions.
- Transactions, Loans, Savings, Shop Ledger and Reports follow the selected wallet (display filtering only).
- Income/Expense form: amount first, account picker cards with balances ("কোন অ্যাকাউন্ট থেকে/তে?"), category chips, last account/category remembered.
- 5 Bengali bottom tabs (হোম, লেনদেন, + যোগ করুন, হাওলাত, রিপোর্ট) with Transfer/Savings/Shop reachable via + menu and dashboard sections.
- Bigger/darker text, pinch zoom re-enabled, larger tap targets, focus rings, Bengali Settings/Backup/Reports, income-vs-expense bar chart + category percentages.

## V2-Fixed-V2 (full audit remediation, 2026-12-29)
- Critical money-safety fixes: inactive-wallet re-add no longer clears ledger; shop-ledger backups round-trip and restore; group-savings payout amount/recipient/date validated + idempotent; flex-savings delete cannot create money.
- Transfers: TransferLedger intent actually written, recovery validates credit, one-sided delete refused, same-currency sides must match, cross-currency received amount required. Offline edit/delete mint fresh request IDs and conflicts surface instead of silently dropping.
- Savings/loans/shop: idempotency history for top-ups/installments, fake-member and future-round contributions rejected, loan addition retry replays, account-change edits cannot overdraw, shop market+payment atomic with retryable failures, chronology checks.
- Backup/restore: completeness contract (incomplete sections refuse restore), strict savings/transaction validation, totals recalculated, non-admin exports strip spreadsheet/drive IDs, passphrase-encrypted backup download (AES-GCM) with legacy plain restore.
- UI parity: Financial Accounts manager reachable, wallet permissions honored by backend, retry-provisioning button, savings plan edit/delete UI, reports/settings/wallet error states instead of infinite loading or blank pages.
- Security: formula-injection escaping on all user-text sheet writes, new PINs minimum 6 and non-common (existing PINs still log in with a change prompt), generic login errors + progressive/global throttling, current-PIN rate limit, Admin rename protection, SVG profile pics rejected, CSP meta, offline writes fail closed, logout clears user offline data, deploy workflow runs tests first.
- Behavior changes: future-dated money movements rejected; currencies are 2-decimal only (KWD/JPY-style refused with clear error); group contributions only for the current open round; payout must exactly equal collected amount.
- Verified: 199 frontend tests, 213 backend tests, production build passes. See TEST_REPORT.md. Live Google Apps Script staging test still required.

## V2-Fixed (audit + parity remediation, 2026-12-29)
- Audited all V2 changes against `finance-app-main.zip` (old source of truth) and `Amar-Hisab-V2-Final.zip` (V2 baseline).
- Removed hardcoded Cash/Bank and category fallbacks from frontend runtime and backend transaction defaults; categories/accounts come from DB.
- Added fail-closed API URL validation and `VITE_API_URL` wiring for GitHub Pages (`vars.VITE_API_URL`).
- Fixed cross-wallet financial-history/currency-in-use checks (`Users.gs`, `Currencies.gs`).
- Added durable `RequestJournal` idempotency, changed-payload detection, delete replay, and script-lock guard (`Transactions.gs`).
- Made wallet provisioning recoverable/idempotent with `ProvisioningLog` + ADMIN-only `retryWalletProvisioning`; aligned `TransferLedger` headers (`Wallets.gs`).
- Completed V2 Master + all-wallet manifest backup/restore with integrity checks, rollback, preview-first confirmation, and Admin-only master restore (`Backup.gs`, `BackupRestoreView.jsx`).
- Fixed wallet-scoped account ID generation/cache (`Accounts.gs`), duplicate `getLoanById_` declaration (`Loans.gs`), and savings wallet scoping (`Savings.gs`).
- Verified: 182 frontend tests, 158 backend tests, clean build, 0 syntax/duplicate/router/batch-action errors.

## V2 (in-progress migration snapshot)
- Created isolated V2 workspace from `finance-app-main.zip` (no old resources modified).
- Removed Android/Capacitor/native updater/webview-only flows; web-only build config.
- Replaced hardcoded backend URL with env/localStorage V2 configuration.
- Added V2 backend config/master-wallet DB helpers.
- Migrated backend toward master + per-wallet spreadsheet model.
- Added `TransferLedger` and idempotent cross-spreadsheet transfer handling.
- Started master `WalletAccess` authoritative model (with legacy compatibility sync).
- Ported Loans and parts of Accounts/Savings/Shop/Reports/Backup to V2 patterns.
- Added V2 backup manifest export and scoped V2 manifest restore with target/scope validation, snapshots, and rollback attempt (master control-plane sheets not overwritten).
