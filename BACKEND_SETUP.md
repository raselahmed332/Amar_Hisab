# Amar Hisab V2 Backend Setup (Master + Per-Wallet)

## Architecture
- **Master spreadsheet (control plane):** `Amar Hisab Master`
  - Sheets: `WalletRegistry`, `Users`, `WalletAccess`, `Categories`, `Currencies`, `AccountTypes`, `GlobalSettings`, `AuditLog`, `SchemaMeta`, `ProvisioningLog`, `RequestJournal`
- **Per-wallet spreadsheets (data plane):** one spreadsheet per wallet (e.g. `Amar Hisab - Main Wallet - W001`)
  - Sheets: `WalletInfo`, `WalletSettings`, `Transactions`, `Accounts`, `Loans`, `LoanPayments`, `LoanAdditions`, savings sheets, shop ledger sheets, `TransferLedger`

## Apps Script (standalone V2 project)
1. Create a **new** Google Apps Script project (do not reuse V1) and a new Master spreadsheet.
2. Copy all `backend/*.gs` files into that project.
3. Set Script Properties:
   - `MASTER_SPREADSHEET_ID` = Spreadsheet ID of "Amar Hisab Master" (required)
   - `ROOT_FOLDER_ID` = Drive folder for wallet spreadsheets (optional but recommended)
   - `ARCHIVE_FOLDER_ID` = Drive folder for archived wallet spreadsheets (optional)
   - `INITIAL_ADMIN_USERNAME` = bootstrap admin username (required for first setup)
   - `INITIAL_ADMIN_PIN` = bootstrap admin PIN (required for first setup; removed by setup)
4. Run `setupDatabase()` once after Script Properties are set. This creates required master sheets and seeds the initial admin (requires `INITIAL_ADMIN_USERNAME` and `INITIAL_ADMIN_PIN` Script Properties; PIN is cleared after setup).
5. Deploy as Web App (new deployment). Use the new `/exec` URL in frontend `VITE_API_URL` (or `vars.VITE_API_URL` on GitHub Pages).
6. Create wallets from the app (ADMIN). Each wallet is provisioned as `Provisioning` with explicit initial accounts, and only becomes `Active` after its own spreadsheet and accounts are created. Failed provisioning is logged to `ProvisioningLog` and can be resumed with `retryWalletProvisioning` (ADMIN-only).

## Safety notes
- V2 backend does **not** use `SpreadsheetApp.getActiveSpreadsheet()`.
- Frontend must not send spreadsheet IDs as authority.
- Cross-spreadsheet transfers use `TransferLedger` + deterministic out/in IDs for safe retry and partial-credit recovery.
- Request idempotency is anchored in the durable Master `RequestJournal` plus wallet ledger proof; cache is only a hint.
- V2 manifest restore is supported with safety checks (scoped to accessible Active wallets, target SpreadsheetID match when provided, preview-first confirmation in the UI, snapshot + rollback attempt). Admin-only `restoreMaster: true` is required to overwrite Master control-plane sheets, with an active-Admin lockout guard. Validate on a test copy first.
