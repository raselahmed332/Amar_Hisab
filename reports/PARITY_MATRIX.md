# Old vs New Function-Level Parity & Traceability Matrix

**Sources compared (independently extracted, read-only):**
- OLD (`finance-app-main.zip`): 439 backend functions in 18 `.gs` files
- NEW V2-Fixed (`Amar-Hisab-V2-Final.zip` baseline + audited fixes): 517 backend functions in 20 `.gs` files

**Function inventory (from `function-comparison.md` / `function-meta.json`):**
- Shared names: 425 (309 identical, 116 changed for V2 storage/scoping)
- OLD-only: 14 (single-spreadsheet helpers and legacy seeders, intentionally replaced)
- NEW-only: 66 (master/per-wallet resolution, V2 backup/restore, idempotency, provisioning recovery)
- Static check: 0 syntax errors, 0 duplicate declarations, 92/92 router handlers present, 41/41 batch actions mapped

## 1. OLD-only functions (intentional replacements)

| OLD function | Reason retired | V2 replacement |
|---|---|---|
| `ensureWalletSheet_` | single-spreadsheet wallet sheet block | `ensureWalletSpreadsheet_`, `ensureWalletTransactionSheet_` |
| `walletInfoBlock_`, `writeWalletHeaderBlock_` | header-block opening balances | per-wallet `Accounts` rows + `WalletInfo` |
| `findWalletByCurrency_` | implicit currency->wallet selection | explicit `walletId` context (`resolveWalletSheet_`) |
| `isDefaultWalletAccountId_`, `seedAccountTypes_` | hardcoded Cash/Bank seeding | DB `AccountTypes` + mandatory `initialAccounts` |
| `seedCurrencies_` | hardcoded currency seed | master `Currencies` sheet, bootstrap admin-configured |
| `restoreWalletOpeningBalances_` | wrote legacy `OpeningCash`/`OpeningBank` columns into master registry | `restoreAccountsBackup_` + V2 manifest restore |
| `findLoanRowIndex_`, `findPaymentRowIndex_`, `findAdditionRowIndex_` (+ `*RequestRowIndex_`) | single-sheet row lookups | `findLoanLoc_`, `findPaymentLoc_`, `findAdditionLoc_` (+ `*RequestLoc_`) across wallet spreadsheets |

## 2. Domain business-logic parity (Old vs New)

| Domain / workflow | OLD behavior (source of truth) | V2-Fixed behavior | Parity verdict / intentional V2 differences | Verification |
|---|---|---|---|---|
| **Auth, sessions, roles, permissions** | PIN keyed hash + legacy SHA-256 upgrade, session tokens, Admin/Sub-Admin/User, explicit permission map, wallet access | Preserved; `authorize_` enforces wallet access first, then action permission; Admin implicit access; router binds caller from session (forged `user` ignored); `doPost` holds script lock for mutating actions | **Equivalent + hardened** | `auth-session.test.js`, `security-pin-hash.test.js`, `security-router-addwallet.test.js`, `users-role.test.js`, `sync-batch.test.js` |
| **Wallets & accounts** | Multiple wallets; accounts dynamic but legacy `Cash`/`Bank` auto-seeded from `OpeningCash`/`OpeningBank` | One spreadsheet per wallet (`WalletRegistry.SpreadsheetID`); explicit `initialAccounts` required; account IDs unique per `(WalletID, AccountID)`; live-sheet ID generation; no Cash/Bank fallback | **Equivalent business rules; intentional V2 removal of hardcoded defaults** | `wallets-accounts.test.js`, `accounts.test.js`, `accounts-cache.test.js`, `accounts-phase3.test.js` |
| **Income / expense** | Cent-exact amount/date validation, active wallet + account checks, category/vendor/description/note, edit/delete with history rules, spreadsheet formula neutralization | Same validation and row shape; `sourceCategory` from DB; durable `RequestJournal` idempotency on `addTransaction`, `updateTransaction`, `deleteTransaction`; write failures return `WRITE_FAILED` and remain retryable | **Equivalent + hardened** | `transactions-accounts.test.js`, `sync-batch.test.js`, `v2-fixes-regression.test.js`, `money.test.js` |
| **Bank Operation / account-to-account** | `Cash <-> Bank` pair `_1`/`_2` (`Transfer Out`/`Transfer In`), same-wallet, balance check, rollback on partial failure | Generic transfer between any two different active accounts of one wallet; `_1`/`_2` pair preserved; legacy `Bank Withdraw`/`Bank Deposit` shorthand still resolves only existing active `"Bank"`/`"Cash"` accounts; pair repair + changed-payload rejection | **Equivalent + generalized** | `transactions-accounts.test.js` (Bank Operation, same-account rejection, legacy shorthand, idempotent retry) |
| **Wallet-to-wallet transfers** | `TransferLedger`, deterministic `_OUT`/`_IN` IDs, separate `toAmount` for cross-currency, partial-credit recovery, `getTransferPair` | Preserved across two wallet spreadsheets; `TransferLedger` headers aligned; idempotent create/retry/repair; mismatched pair refused (`INCONSISTENT_STATE`); transfer state machine intact | **Equivalent** | `transactions-transfer.test.js`, `transactions-accounts.test.js`, `sync-batch.test.js` |
| **Loans (à¦¹à¦¾à¦“à¦²à¦¾à¦¤)** | Give/take, repayments, additions, edits, delete guards, loan-currency rules, wallet lock after activity, payment idempotency | Same loan state machine; wallet-scoped `Loans`/`LoanPayments`/`LoanAdditions`; `find*Loc*` locators; repayment bound to loan's own wallet; removed duplicate `getLoanById_` declaration | **Equivalent** | `loans-payment-idempotency.test.js`, `loans-wallet.test.js`, `loans-sort.test.js` |
| **Savings / group committee** | GROUP, FIXED, FLEXIBLE plans; member Self marking, obligation rounds, payout correction, delete/activity guards, wallet effects | Same flows; wallet-scoped sheets and locators; flex delete/member-removal wallet scoping fixed; aggregated reads bump data epoch | **Equivalent** | `savings.test.js`, `savingsGroup.test.js`, `savingsPlans.test.js`, `savingsTransactions.test.js` |
| **Shop credit ledger (à¦¬à¦¾à¦•à¦¿à¦° à¦–à¦¾à¦¤à¦¾)** | Shop CRUD, markets, payments, history, operations, status changes, monthly report, wallet balance effects, edit/delete reversal | Same flows on per-wallet shop sheets; duplicate account-ID rule `(walletId, accountId)`; raw array and `{row:...}` savings compatibility; legacy per-domain restore helper returns `{restored:0, manualRequired:true}` because full restore is manifest-driven | **Equivalent; legacy restore contract documented** | `shop-credit-ledger.test.js`, `shopLedger.test.js` |
| **Reports & dashboard** | Period income/expense, account breakdown, report-only shop rows, all-time savings/due cards, no double counting | Preserved; account breakdown reads wallet's real accounts; report-only rows excluded from balance/status; wallet-derived frontend summaries | **Equivalent** | `accounts-phase3.test.js`, `savings.test.js`, `shop-credit-ledger.test.js` |
| **Audit log & retention** | Two-calendar-month auto-prune, trigger dedup, Admin-gated manual cleanup, integrity check | Preserved; `doPost` lock handling respected | **Equivalent** | `audit-retention.test.js`, `timestamps.test.js` |
| **Users, wallet access, currencies** | User lifecycle, role escalation guards, wallet access, currency registry, financial-history deletion guard | `userFinancialHistory_` and `currencyInUse_` now scan **all** wallet spreadsheets (fix for V2 split storage); `WalletAccess` authoritative mapping with compatibility sync | **Equivalent + V2 split-storage fix** | `users-role.test.js`, `v2-fixes-regression.test.js`, `currency.test.js` |
| **Backup & restore** | JSON backup + scoped restore, integrity validation, rollback attempt | V2 `version: "2.0-v2"`, `model: "master+per-wallet"`; full Admin export includes master sheets (`RequestJournal`, `ProvisioningLog`, etc.) + snapshots of every wallet spreadsheet (Active + Archived) + `missingWalletSpreadsheets`; preview-first UI; scoped restore with target `SpreadsheetID` check, snapshot + rollback; Admin-only `restoreMaster: true` with active-Admin lockout guard | **V2 redesign; all old data domains covered** | `v2-fixes-regression.test.js`, `accounts-phase3.test.js`, `savings.test.js`, `shop-credit-ledger.test.js` |
| **Frontend UI / offline sync** | React/Vite/Tailwind UI, encrypted IndexedDB offline cache, queued mutations, PIN/offline credentials | Web-only (legacy Capacitor/Android updater intentionally removed); DB-only categories/accounts/currencies; fail-closed API URL; offline queue replay with `requestId` idempotency; wallet switching resets account filter; restored imports and UserProfileView handlers dropped during V2 conversion | **Equivalent web flows; intentional web-only scope** | 186/186 frontend tests (`npm test`), including static undefined-identifier guard |

## 3. Intentional differences from OLD (not regressions)
1. **Storage layout:** Master control plane + one spreadsheet per wallet; no `SpreadsheetApp.getActiveSpreadsheet()`; `walletId` required on financial actions.
2. **No hardcoded business defaults:** Cash/Bank accounts, default income/expense categories, and bundled API URL removed.
3. **Web-only build:** Android/Capacitor/native updater removed; `VITE_BASE_PATH` and `VITE_API_URL` configurable at deploy time.
4. **V2 restore contract:** legacy-format backups are rejected; only V2 manifests are accepted; `restoreShopLedgerBackup_` / `restoreSavings_` legacy helpers report `manualRequired` because full restore is manifest-driven.
