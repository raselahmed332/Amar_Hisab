# Amar Hisab V2 API Notes

## Frontend -> Backend
- Frontend calls the Apps Script Web App URL configured by `VITE_API_URL` (build/deploy), `vars.VITE_API_URL` (GitHub Actions), or localStorage `hisab_api_url`.
- `src/api.js` validates URLs (absolute HTTPS, or localhost HTTP for development) and fails closed when unset or invalid. No legacy V1 URL is bundled.

## V2 contract principles
- `walletId` is the business identifier. Spreadsheet IDs are backend-only.
- Backend enforces session/auth, permissions, and wallet access (master `WalletAccess`).
- Financial/account/category validation is backend-authoritative; no hardcoded Cash/Bank or category fallback.

## V2-sensitive behaviors
- **Idempotency:** financial writes carry a client-generated request ID. `backend/Transactions.gs` verifies durable proof in the Master `RequestJournal` or wallet ledger rows before returning a duplicate success; script cache is hint-only. A changed payload with the same request ID is rejected (`DUPLICATE_REQUEST`).
- **Transfers (cross-spreadsheet):** idempotent create/retry using `TransferLedger`; retries complete missing credit without duplicating debit and refuse mismatched pairs (`INCONSISTENT_STATE`).
- **Wallet provisioning:** ADMIN-only, explicit initial accounts, status `Provisioning` -> `Active`/`Failed`, `ProvisioningLog`, recoverable `retryWalletProvisioning`.
- **Backup:** V2 export returns manifest-style payload (`version: "2.0-v2"`, `model: "master+per-wallet"`), including metadata, wallet spreadsheet snapshots for full Admin exports, `ProvisioningLog`, and `RequestJournal`.
- **Restore:** `importBackup(backup, username)` accepts only V2 manifest backups. The UI is preview-first (no write until explicit confirmation). Restore is scoped to wallets in caller access scope, validates target wallet registry/spreadsheet match (when manifest includes SpreadsheetID), snapshots target wallet sheets, restores scoped wallet data, and attempts rollback on failure. Master control-plane sheets are overwritten only when an Admin explicitly supplies `restoreMaster: true` with an active Admin present in the backup.

## Migration status
- Master + per-wallet model implemented for Transactions, Accounts, Wallets, Loans, Savings, Shop Credit Ledger, Reports, Users, Currencies, Backup/Restore, and Auth/Roles/Permissions. Automated frontend and backend suites pass locally; live Google Apps Script/Drive integration remains unverified without staging credentials.
