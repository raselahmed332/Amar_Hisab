# Prior Backend Failure Classification (91 failures)

Baseline evidence: `C:\Users\rasel\AppData\Local\Temp\opencode\audit\fails.json` (captured from `node --test "backend/tests/**/*.test.js"` before V2 fixture migration).
Final evidence: `backend-final.tap` ? 169/169 backend tests pass, 0 failures.

## Summary

| Category | Failures | Verdict |
|---|---:|---|
| A | 70 | Test-harness / V2 precedence mismatch; business assertions preserved |
| B | 6 | Intentional V2 design change; tests migrated |
| C | 15 | Test-harness / V2 precedence mismatch; business assertions preserved |
| **Total** | **91** | **All 91 resolved with root-cause evidence; no feature removed or check weakened** |

## A. V2 two-layer fixture / stub mismatch (harness gap; not a business-logic regression)

Baseline backend tests were written for the old single-spreadsheet layout: they seeded master Transactions/Accounts/Loans and stubbed a sheet-less master or a LockService without waitLock. V2 stores financial data in one spreadsheet per wallet and resolves it via WalletRegistry.SpreadsheetID; master lookups therefore returned null or LOAN_NOT_FOUND.

**Resolution:** Migrated the 10 affected test suites to backend/tests/v2-fixture.js (canonical master + per-wallet spreadsheets, real WalletRegistry.SpreadsheetID, sourceCategory fields, waitLock-capable lock stubs) while keeping every business assertion intact. No production code was weakened to make these pass.

| # | Test | Baseline error (evidence) | Location |
|---:|---|---|---|
| 18 | cleanup returns an error when the script lock times out | `'lock.waitLock is not a function'` | audit-retention.test.js:71 |
| 19 | cleanup reports sheet failures and always releases an acquired lock | `'lock.waitLock is not a function'` | audit-retention.test.js:84 |
| 20 | manual cleanup acquires only its own lock after Admin authorization | `'lock.waitLock is not a function'` | audit-retention.test.js:100 |
| 21 | cleanup never touches a sheet other than Audit_Log | `"Cannot read properties of null (reading 'appendRow')"` | audit-retention.test.js:115 |
| 22 | an exact retry of a landed payment is reported as a duplicate, not as a failure | `"'ERROR' == 'SUCCESS'"` | loans-payment-idempotency.test.js:78 |
| 23 | a retry that changes the amount is a genuine conflict | `"'LOAN_NOT_FOUND' == 'DUPLICATE_REQUEST'"` | loans-payment-idempotency.test.js:93 |
| 24 | a retry that changes the note is a genuine conflict, not a swallowed duplicate | `"'LOAN_NOT_FOUND' == 'DUPLICATE_REQUEST'"` | loans-payment-idempotency.test.js:101 |
| 25 | a retry that changes the payment date is a genuine conflict | `"'LOAN_NOT_FOUND' == 'DUPLICATE_REQUEST'"` | loans-payment-idempotency.test.js:110 |
| 26 | a retry that changes the account is a genuine conflict | `"'LOAN_NOT_FOUND' == 'DUPLICATE_REQUEST'"` | loans-payment-idempotency.test.js:116 |
| 27 | a retry for a different loan is a genuine conflict | `"'LOAN_NOT_FOUND' == 'DUPLICATE_REQUEST'"` | loans-payment-idempotency.test.js:122 |
| 28 | a fresh request against an already-repaid loan is still refused | `"'LOAN_NOT_FOUND' == 'LOAN_ALREADY_PAID'"` | loans-payment-idempotency.test.js:128 |
| 29 | a retry is only allowed on the loan's own wallet | `"'LOAN_NOT_FOUND' == 'REPAYMENT_WALLET_CHANGE_NOT_ALLOWED'"` | loans-payment-idempotency.test.js:139 |
| 30 | a malformed amount is rejected before the duplicate lookup | `"'LOAN_NOT_FOUND' == 'INVALID_AMOUNT'"` | loans-payment-idempotency.test.js:149 |
| 31 | a malformed date is rejected before the duplicate lookup | `"'LOAN_NOT_FOUND' == 'INVALID_DATE'"` | loans-payment-idempotency.test.js:158 |
| 32 | a payment before the loan date is rejected | `"'LOAN_NOT_FOUND' == 'INVALID_DATE'"` | loans-payment-idempotency.test.js:164 |
| 33 | a request with no requestId falls through to the state checks | `"'LOAN_NOT_FOUND' == 'LOAN_ALREADY_PAID'"` | loans-payment-idempotency.test.js:170 |
| 34 | a rejected user is refused before the amount is even parsed | `\|-` | loans-payment-idempotency.test.js:185 |
| 35 | GROUP: create, list, contribute, payout reconcile the wallet | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:40 |
| 36 | GROUP: multiple memberships can be marked Self independently | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:117 |
| 37 | GROUP: payout correction reassigns the wallet effect to the new recipient | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:181 |
| 38 | FIXED: generate installments, pay one, close the plan | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:214 |
| 39 | FLEXIBLE: deposit, withdrawal, delete reverses the wallet | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:264 |
| 40 | REPORT: savings card uses period movements and the all-time balance | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:305 |
| 41 | FLEXIBLE: closing returns the balance and works on an empty plan | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:335 |
| 42 | plan update and delete guard against activity | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:367 |
| 43 | validation and permission failures | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:396 |
| 44 | GROUP: member management and recipient order | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:423 |
| 45 | idempotent plan creation | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:455 |
| 46 | GROUP: round expected total, at-most-once payout, and paid-round guard | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:472 |
| 47 | GROUP: DUE / MISSED effective statuses and partial contributions | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:533 |
| 48 | FIXED: month-end / leap-year due dates and overdue status | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:576 |
| 49 | FIXED: 5-year and 10-year plans generate the right number of installments | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:610 |
| 50 | SAVINGS: wallet-access isolation and currency are enforced | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:625 |
| 51 | SAVINGS: backup exports plans and restore brings them back | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:661 |
| 52 | SAVINGS: a backup with an orphan savings row is rejected without changes | `"Cannot read properties of null (reading 'appendRow')"` | savings.test.js:697 |
| 53 | shop ledger computes outstanding and monthly balances and replays idempotent operations | `'Wallet spreadsheet ID missing for W001'` | shop-credit-ledger.test.js:45 |
| 54 | shop report includes records whose date cells are spreadsheet Date objects | `'Wallet spreadsheet ID missing for W001'` | shop-credit-ledger.test.js:127 |
| 55 | shop payment deletion soft-deletes the entry and reverses its account effect | `'Wallet spreadsheet ID missing for W001'` | shop-credit-ledger.test.js:165 |
| 56 | market and payment edits preserve balances, reversible effects, and status lifecycle | `'Wallet spreadsheet ID missing for W001'` | shop-credit-ledger.test.js:199 |
| 57 | permission failures prevent shop market writes | `'Wallet spreadsheet ID missing for W001'` | shop-credit-ledger.test.js:254 |
| 58 | partial sheet-write failures are surfaced and flagged for reconciliation | `'Wallet spreadsheet ID missing for W001'` | shop-credit-ledger.test.js:278 |
| 59 | reconciliation flags remain visible when a partial create left no shop row | `'Wallet spreadsheet ID missing for W001'` | shop-credit-ledger.test.js:295 |
| 60 | shop ledger backups validate and restore linked rows, audit history, and operation keys | `'Wallet spreadsheet ID missing for W001'` | shop-credit-ledger.test.js:316 |
| 61 | shop payment effects update account balances and account movement reports, not income or expense | `'Wallet spreadsheet ID missing for W001'` | shop-credit-ledger.test.js:375 |
| 62 | wallet report counts each active shop market purchase as an expense exactly once | `'Wallet spreadsheet ID missing for W001'` | shop-credit-ledger.test.js:396 |
| 63 | wallet report exposes period shop purchases/payments and all-time due without double counting | `'Wallet spreadsheet ID missing for W001'` | shop-credit-ledger.test.js:447 |
| 64 | deleted shop markets disappear from the wallet expense report | `'Wallet spreadsheet ID missing for W001'` | shop-credit-ledger.test.js:498 |
| 65 | editing or deleting a shop payment reverses it on its original date | `'Wallet spreadsheet ID missing for W001'` | shop-credit-ledger.test.js:518 |
| 66 | a batch replays valid operations in order and reports one result each | `"Cannot read properties of null (reading 'appendRow')"` | sync-batch.test.js:30 |
| 67 | the caller is bound from the session and a forged payload user is ignored | `"Cannot read properties of null (reading 'appendRow')"` | sync-batch.test.js:59 |
| 68 | retrying the same request id is idempotent and a changed payload is refused | `"Cannot read properties of null (reading 'appendRow')"` | sync-batch.test.js:74 |
| 69 | one failing operation does not stop the rest of the batch | `"Cannot read properties of null (reading 'appendRow')"` | sync-batch.test.js:111 |
| 70 | administrative and unknown actions are refused inside a batch | `"Cannot read properties of null (reading 'appendRow')"` | sync-batch.test.js:140 |
| 71 | invalid params, missing ids and duplicate ids are reported per operation | `"Cannot read properties of null (reading 'appendRow')"` | sync-batch.test.js:160 |
| 72 | a user without the required permission cannot replay a batch operation | `"Cannot read properties of null (reading 'appendRow')"` | sync-batch.test.js:194 |
| 73 | an empty or oversized batch is refused before anything runs | `"Cannot read properties of null (reading 'appendRow')"` | sync-batch.test.js:214 |
| 74 | a batch without a caller is rejected | `"Cannot read properties of null (reading 'appendRow')"` | sync-batch.test.js:225 |
| 75 | transaction text is stored as literal text when it starts with spreadsheet syntax | `"Cannot read properties of null (reading 'appendRow')"` | transactions-accounts.test.js:35 |
| 76 | income/expense validate the account against the wallet | `"Cannot read properties of null (reading 'appendRow')"` | transactions-accounts.test.js:54 |
| 77 | a deactivated account cannot receive new transactions | `"Cannot read properties of null (reading 'appendRow')"` | transactions-accounts.test.js:90 |
| 78 | Bank Operation moves money between any two accounts of one wallet | `"Cannot read properties of null (reading 'appendRow')"` | transactions-accounts.test.js:111 |
| 79 | Bank Operation rejects the same account on both sides | `"Cannot read properties of null (reading 'appendRow')"` | transactions-accounts.test.js:139 |
| 80 | the legacy Bank Withdraw / Bank Deposit shorthand still works | `"Cannot read properties of null (reading 'appendRow')"` | transactions-accounts.test.js:155 |
| 81 | a retried Bank Operation is idempotent | `"Cannot read properties of null (reading 'appendRow')"` | transactions-accounts.test.js:170 |
| 82 | a queued update retry is idempotent and a different payload is rejected | `"Cannot read properties of null (reading 'appendRow')"` | transactions-accounts.test.js:193 |
| 83 | a queued delete retry is a no-op after the row is already gone | `"Cannot read properties of null (reading 'appendRow')"` | transactions-accounts.test.js:228 |
| 84 | a repeated addTransaction request is treated as the same queued write | `"Cannot read properties of null (reading 'appendRow')"` | transactions-accounts.test.js:245 |
| 85 | wallet-to-wallet transfer validates both wallet-scoped accounts | `"Cannot read properties of null (reading 'appendRow')"` | transactions-accounts.test.js:260 |
| 89 | rolls back only newly created wallet records when initial account writing fails | `'Wallet not found.'` | wallets-accounts.test.js:121 |
| 91 | existing custom, inactive and one-account wallets are preserved without fallback rows | `"Cannot read properties of null (reading 'appendRow')"` | wallets-accounts.test.js:157 |

## B. Intentional V2 removal of hardcoded Cash/Bank and legacy opening balances (obsolete legacy expectation)

Old tests asserted seeded "Cash"/"Bank" account types, automatic per-wallet Cash/Bank accounts, and OpeningCash/OpeningBank placeholders. V2 explicitly prohibits hardcoded accounts/types/defaults: categories, account types and accounts must come from DB rows supplied at wallet creation.

**Resolution:** Updated fixtures/tests to seed explicit DB account types and initialAccounts via addWallet; added positive regression tests asserting no hardcoded defaults (backend/tests/accounts.test.js, wallets-accounts.test.js, v2-fixes-regression.test.js).

| # | Test | Baseline error (evidence) | Location |
|---:|---|---|---|
| 8 | a fresh database seeds the Cash and Bank account types | `\|-` | accounts.test.js:38 |
| 9 | every wallet is lazily back-filled with Cash and Bank carrying the legacy openings | `'0 == 2'` | accounts.test.js:48 |
| 10 | getAccountBalance_ still reports the legacy opening plus ledger movement | `'0 == 1000'` | accounts.test.js:64 |
| 11 | isValidAccount_ accepts registered accounts and the legacy pair, but not unknowns | `'false == true'` | accounts.test.js:79 |
| 86 | creates exactly the submitted custom accounts and calculates the opening total | `'600.75 == 250'` | wallets-accounts.test.js:57 |
| 87 | rejects malformed, empty, blank, duplicate and invalid opening account data before writing | `"'SUCCESS' == 'ERROR'"` | wallets-accounts.test.js:73 |

## C. V2 wallet-scoped validation and precedence (migrated fixture; business assertions preserved)

V2 resolves accounts per (WalletID, AccountID) and checks the wallet/account registry before account-type or duplicate-name checks, so error codes differ from the old single-spreadsheet order when the fixture still used legacy wallet status or master-only sheets.

**Resolution:** Migrated assertions to V2 wallet-scoped fixtures and explicit Active status/account IDs while keeping the original validation intent (e.g. cross-wallet account refusal, one-active-account retirement guard, account-type in-use guard, currency eligibility).

| # | Test | Baseline error (evidence) | Location |
|---:|---|---|---|
| 1 | loanWalletCurrency_ accepts an account that belongs to the wallet | `'à¦à¦‡ Wallet à¦¨à¦¿à¦·à§à¦•à§à¦°à¦¿à¦¯à¦¼ â€” à¦¨à¦¤à§à¦¨ à¦…à§à¦¯à¦¾à¦•à¦¾à¦‰à¦¨à§à¦Ÿ à¦¯à§‹à¦— à¦•à¦°à¦¾ à¦¯à¦¾à¦¬à§‡ à¦¨à¦¾à¥¤'` | accounts-phase3.test.js:33 |
| 2 | loanWalletCurrency_ refuses an account from another wallet | `"'INVALID_WALLET' == 'INVALID_ACCOUNT'"` | accounts-phase3.test.js:46 |
| 3 | loanWalletCurrency_ allows a deactivated account only when unchanged | `"'INVALID_WALLET' == 'INVALID_ACCOUNT'"` | accounts-phase3.test.js:57 |
| 4 | savingsWalletCurrency_ echoes the loan rules | `\|-` | accounts-phase3.test.js:71 |
| 5 | a savings plan can be created on a custom wallet account | `'à¦à¦‡ Wallet à¦¨à¦¿à¦·à§à¦•à§à¦°à¦¿à§Ÿ (deactivated) â€” à¦¨à¦¤à§à¦¨ à¦²à§‡à¦¨à¦¦à§‡à¦¨ à¦•à¦°à¦¾ à¦¯à¦¾à¦¬à§‡ à¦¨à¦¾'` | accounts-phase3.test.js:90 |
| 6 | getReport builds its account breakdown from the wallet's real accounts | `'undefined == 0'` | accounts-phase3.test.js:112 |
| 7 | backup exports the account registry and restore brings a custom account back | `\|-` | accounts-phase3.test.js:139 |
| 12 | addFinancialAccount validates wallet, type, currency eligibility and opening | `"'WALLET_INACTIVE' == 'ACCOUNT_TYPE_NOT_FOUND'"` | accounts.test.js:121 |
| 13 | getFinancialAccounts is wallet-scoped | `'0 == 2'` | accounts.test.js:164 |
| 14 | an account cannot be retired below one active account per wallet | `'à¦…à§à¦¯à¦¾à¦•à¦¾à¦‰à¦¨à§à¦Ÿ à¦ªà¦¾à¦“à¦¯à¦¼à¦¾ à¦¯à¦¾à¦¯à¦¼à¦¨à¦¿!'` | accounts.test.js:179 |
| 15 | renaming requires EDIT_WALLET and a non-duplicate name | `"'ACCOUNT_NOT_FOUND' == 'ACCOUNT_EXISTS'"` | accounts.test.js:196 |
| 16 | deleteAccountType refuses a type still referenced by a wallet account | `"'ACCOUNT_TYPE_NOT_FOUND' == 'ACCOUNT_TYPE_IN_USE'"` | accounts.test.js:206 |
| 17 | backup import accepts registered financial account IDs | `'à¦à¦‡ Wallet à¦¨à¦¿à¦·à§à¦•à§à¦°à¦¿à¦¯à¦¼ â€” à¦¨à¦¤à§à¦¨ à¦…à§à¦¯à¦¾à¦•à¦¾à¦‰à¦¨à§à¦Ÿ à¦¯à§‹à¦— à¦•à¦°à¦¾ à¦¯à¦¾à¦¬à§‡ à¦¨à¦¾à¥¤'` | accounts.test.js:219 |
| 88 | rejects initial account types that are invalid for the wallet currency | `"Cannot read properties of null (reading 'getLastRow')"` | wallets-accounts.test.js:105 |
| 90 | repeated wallet creation requests cannot duplicate a wallet with the same active name and currency | `"Cannot read properties of null (reading 'getLastRow')"` | wallets-accounts.test.js:145 |

## Independent audit confirmation

- Static backend check: 20 files, 517 functions, 0 syntax errors, 0 duplicate declarations, 92 router entries / 0 missing handlers, 41 batch actions / 0 unmapped.
- Full backend suite: 169/169 pass; frontend suite: 186/186 pass; 0 frontend undefined identifiers; clean Vite build.
- No business validation, permission, auth, or calculation check was deleted to eliminate a failure.
