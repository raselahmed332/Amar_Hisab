# Amar Hisab V2 Database Schema (Summary)

## Master (Amar Hisab Master)
### WalletRegistry (control plane)
- `WalletID, WalletName, Currency, SpreadsheetID, DriveFileID, FolderID, Status, SchemaVersion, CreatedBy, CreatedAt, UpdatedAt, ArchivedAt`
- Statuses include `Provisioning`, `Active`, `Failed`, `Archived`.

### WalletAccess (authoritative access mapping)
- `AccessID, Username, WalletID, CanAccess, GrantedBy, CreatedAt, UpdatedAt`
- Admins implicitly have access to all active wallets.

### Users
- Existing user columns retained; `WalletAccess` JSON column is legacy/synced for compatibility during migration.

### Global/config + safety tables
- `Categories, Currencies, AccountTypes, GlobalSettings, AuditLog, SchemaMeta, ProvisioningLog, RequestJournal`
- `RequestJournal`: `RequestID, Fingerprint, WalletID, Op, CreatedBy, CreatedAt` — durable proof of processed financial requests.

## Per-wallet spreadsheet
### Transactions
- Existing transaction columns (V2 row-layout compatible).
- Transfer rows use deterministic IDs: `<transferId>_OUT`, `<transferId>_IN`.
- Savings/shop effect rows use reserved ID/type conventions.

### Financial accounts
- `Accounts` sheet per wallet (`AccountID, WalletID, AccountTypeID, Name, Currency, OpeningBalance, Status, CreatedAt, UpdatedAt`). Account IDs are unique per wallet.

### Loans
- `Loans, LoanPayments, LoanAdditions` per wallet; cross-wallet reads aggregate in backend.

### Savings
- `SavingsPlans, SavingsGroupMembers, SavingsGroupObligations, SavingsGroupRounds, SavingsFixedInstallments, SavingsFlexDeposits, SavingsFlexWithdrawals` per wallet.

### Shop ledger
- `ShopLedgers, ShopMarkets, ShopPayments, ShopLedgerHistory, ShopLedgerOperations` per wallet.

### TransferLedger
- `TransferID, RequestID, FromWalletID, ToWalletID, FromAccount, ToAccount, Amount, Currency, FromTxnID, ToTxnID, Status, LastError, CreatedBy, CreatedAt, UpdatedAt`
- Statuses include `PENDING`, `DEBIT_APPLIED`, `DEBIT_APPLIED_CREDIT_PENDING`, `COMPLETED`, `FAILED`, `DELETED`.
