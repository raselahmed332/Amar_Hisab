# Amar Hisab V4 — Audit of V3 vs Old App

Date: 2026-12-30. Read-only audit; no code changed by this report. Parallel workers are fixing in this copy — findings below describe **V3 as shipped** (`~/workspace/amar-hisab-ui`), not the in-progress V4 fixes.

## 0. Scope, sources, method

| Item | Detail |
|---|---|
| Old reference | `~/workspace/amar-hisab-audit` — the original user upload (`Amar-Hisab-V2-Fixed.zip` extract). **`finance-app-main.zip` was not supplied** and is not on disk; V1/V2 historical comparison beyond the CHANGELOG was therefore impossible. Old behavior below = original upload, which already contains the Master + per-wallet-spreadsheet architecture. |
| V3 baseline | `~/workspace/amar-hisab-ui` (= `Amar-Hisab-V2-Fixed-V3-UI.zip`): 17 pages (same list as old, +1 component `WalletSwitcher.jsx`, +1 util `backupCrypto.js`), backend 20 `.gs` files, **90 router actions** (old 92; removed dead aliases `createLoan`, `addLoanPayment`). |
| Method | Static diff + code reading of every changed file (16/20 backend files differ; ~25 frontend files differ), grep-based hardcoded-data search, test-declaration counts. **Tests were not re-run for this report**; last verified run: 248 frontend + 213 backend pass, build pass, Node v24.22.1. |
| Not verified | Anything live: Google Apps Script, Drive, Sheets, LockService/CacheService, quotas, sharing, timezones (§9). |

**Headline verdict:** No core feature was deleted. V3 is not UI-only — backend money guards changed substantially, mostly fixing money-creation bugs. Remaining confirmed issues: **2 High** (offline logout silently deletes unsynced queue; archived-wallet access can be silently deleted / cannot be granted-revoked in UI), several Medium (currency precision fixed at 2dp, offline key not PIN-derived, archived-wallet records still editable via API, TAKEN-loan cancel can overdraw, future-dated shop movements, Node/CI mismatch, hardcoded currency flags). Section G rules differ from old app by design and were **approved by Rasel on 2026-12-30** (keep safer rules).

Severity key: Critical = money creation/loss or auth bypass reachable normally · High = data loss / silent access change · Medium = wrong behavior needing specific conditions, or security weakness · Low = cosmetic/UX/edge.

## 1. Issue register (severity-classified)

| # | Sev | Issue (V3) | Evidence |
|---|---|---|---|
| A1 | **High** | Logout (explicit or forced) deletes that user's unsynced offline queue with no confirmation/warning; sync bar only shows pending count. | `src/App.jsx:528-531,270-283`; `src/utils/offlineDb.js:1187-1208` |
| A2 | **High** | Archived/inactive wallet access cannot be granted/revoked in UI, and saving any known-wallet change submits only known IDs while backend replaces all access rows — archived access can be **silently deleted** despite UI claiming preservation. | `src/pages/UserManagementView.jsx:241-266,348-402,500-505`; `backend/Users.gs:762-812` |
| A3 | Medium | Currency precision hard-fixed at 2 decimals end-to-end; 0/3-decimal currencies (JPY/KWD/BHD) refused, not supported. Safe refusal, no miscalculation. | `backend/Currencies.gs:64-71,228-232`; `src/utils/currency.js:9-11,108`; `src/pages/SettingsView.jsx:133-168` |
| A4 | Medium | Offline encryption: AES-GCM-256, fail-closed (no plaintext fallback) — but primary key is a device key in IndexedDB, **not PIN-derived**; PIN/PBKDF2 only unwraps legacy fallback + offline verifier. Not PIN-protected against a live unlocked browser profile. | `src/utils/offlineDb.js:378-467,747-760,1023-1029` |
| A5 | Medium | Archived wallet: access retained after archiving; direct API can still read and **edit/delete existing records** (txn edit/delete, loan cancel, savings plan/member/flex-delete, shop update/status). New-money ops are blocked. No session bump on archive. | `backend/Wallets.gs:149-154,599-637`; `backend/Transactions.gs:758,974,1058-1072`; `backend/Users.gs:227-228` |
| A6 | Medium | Cancelling a TAKEN loan removes principal/addition/repayment effects with no resulting-balance guard — wallet can go negative if received money was spent. | `backend/Loans.gs:1147-1221` |
| A7 | Medium | Shop market/payment dates can be future-dated (exception to future-date rule); future payment debits wallet immediately, future market raises due immediately. | `backend/ShopCreditLedger.gs:143-147,741-772` |
| A8 | Medium | Node/CI mismatch: `html2canvas-pro@2.5.2` needs Node ≥24 (per prompt), local Node 24.22.1 passes install/tests/build, but CI pins Node 22, `engines: >=22.12.0`, no `.nvmrc`. | `.github/workflows/deploy.yml:30`; `package.json:6` |
| A9 | Medium | Session token in `localStorage` (XSS-readable), 6h TTL, no idle/IP/UA binding; CSP present but weak (`unsafe-inline`, `connect-src https:`); `hisab_api_url` localStorage override can redirect token if `VITE_API_URL` unset. | `src/api.js:7,27-51,184`; `index.html:14`; `backend/Security.gs:521` |
| A10 | Medium | PIN hash single-round HMAC-SHA256 (pepper in Script Properties); sheet+pepper leak ⇒ 6-digit PINs brute-forceable offline. Legacy plaintext/unkeyed hashes accepted until first login; bootstrap `INITIAL_ADMIN_PIN` accepted at 4 chars. | `backend/Security.gs:382-518`; `backend/Users.gs:341-358` |
| A11 | Medium | Non-Admin wallet creator (`ADD_WALLET` now honored) is not auto-granted access; `getAllWallets` filters by existing access, so creator may not see/manage own new wallet. | `backend/Wallets.gs:239-377` |
| A12 | Medium | Exact-amount closure/payout rules remove interest/profit/penalty/discount recording (fixed/flex closure returns principal/balance only; committee payout must equal collected). No interest model in old app either, but old allowed arbitrary closure amount. | `backend/Savings.gs:1178-1600` |
| A13 | Medium | Backup: plain JSON export still available to `BACKUP_RESTORE` holders behind confirmation; Admin export contains sensitive master data; passphrase loss = unrecoverable. | `src/pages/BackupRestoreView.jsx:49-92` |
| A14 | Low | Hardcoded currency flags (7 currencies, duplicated in 2 files); unknown currency shows 💰. Cosmetic. See §5. | `src/components/WalletSwitcher.jsx:18-24`; `src/components/TransactionEntryForm.jsx:51-54` |
| A15 | Low | Report savings "current balance" can go negative after group payout (deposits/contributions − withdrawals/payouts); FIXED summary `Balance` means still-to-pay, not asset. Misleading labels. | `backend/Reports.gs:183-184`; `backend/Savings.gs:284-317` |
| A16 | Low | Committee: recipient order stored/displayed but payout sequence not enforced; never-paid member shows UNPAID not MISSED after due date; multiple members can be marked Self. | `backend/Savings.gs:776-1166`; `src/utils/savingsGroup.js:104-128` |
| A17 | Low | Global grants: audit log is global for any `VIEW_AUDIT_LOG` holder; categories/currencies/account-types readable with any valid session (zero wallets OK); no general API throttling beyond login/PIN-check. | `backend/Database.gs:120-141`; `backend/Audit.gs:7-44` |
| A18 | Low | Duplicate-replay check before authorization in `addTransaction` (existence oracle, no data leak); requestId optional for txn/loan/savings creates (direct-API retry without one duplicates; shop requires it). | `backend/Transactions.gs:93-146`; `backend/ShopCreditLedger.gs:351-355` |
| A19 | Low | `userFinancialHistory_`/`currencyInUse_` miss savings/shop attribution and skip inaccessible wallets (fail-open for user/currency deletion). Dead code: `getLoansSheet_` etc. + global wallet-context fallback never called (footgun). | `backend/Users.gs:607-640`; `backend/Currencies.gs:174-210`; `backend/Database.gs:366-397` |
| A20 | Low | Fixed/flex closure partial-write duplicate-credit risk: deterministic effect ID (`SWC_`/`SFC_<planId>`) not existence-checked if failure lands between effect row and status update. | `backend/Savings.gs:1167-1600` |
| A21 | Low | Invalid stored amounts silently treated as 0 (`centsOf_`); orphan account IDs included in wallet total/report; opening balance not editable after account creation (old too); frontend `amountToCents` tolerance loose at huge magnitudes (backend authoritative). | `backend/Database.gs:273-305`; `src/utils/money.js:14-45` |
| A22 | Low | `TEST_REPORT.md` stale: claims 239 frontend tests (runtime 248) and predates UI test files. Docs only. | `TEST_REPORT.md` |

No Critical issue and no authorization bypass was found in V3. Old-app Critical/High money bugs (inactive-wallet ledger wipe, unrestorable shop backup, arbitrary group payout, flex-delete money creation, offline edit/delete dropped, transfer recovery crediting wrong amount, one-sided transfer delete, same-currency unequal transfer, savings idempotency) are fixed in V3 code + regression tests, per prior audit; spot-verified in this pass (§2–§3).

## 2. Feature-by-feature: old vs V3

### 2.1 Auth, users, roles, wallets, accounts, audit, offline, backup, PDF

| Feature | Old behavior | V3 behavior | Missing / changed / bug | Sev |
|---|---|---|---|---|
| Auth / lockout | Distinct "locked 15 min" message; failures counted only for existing users (`backend/Auth.gs:8,34`) | Generic error (unknown/locked/wrong), dummy verify, progressive + global delay, non-extending lockout, multi-tab session-change logout | Improved; locked user gets no explicit notice | Low |
| Logout | Cleared token/crypto/credential only; snapshot/cache/queue remained | Deletes snapshot, cache, credential **and unsynced queue**, no warning | **A1** | High |
| PIN | New PIN min 4, no common-PIN ban (`backend/Users.gs:319`) | New/changed/reset min 6, common/sequential/repeated rejected; legacy 4–5 still logs in + `pinChangeRequired` prompt; current-PIN rate-limited | Stricter (§4, approved); weak legacy PIN prompted, not forced | Medium |
| User management | Add/edit/delete/status/permissions; non-Admin could rename Admin | Same + Admin-rename blocked, name validation, formula escaping, SVG pics rejected, reactivation unlocks | Nothing missing; hardened | Low |
| Roles ADMIN/SUB_ADMIN/USER | Admin = all; Sub-Admin/User same model: no wallet = no usable perms; wallet = default actions + grants | Same model and gates (`backend/Database.gs:102-144`; `src/utils/permissions.js`) | No regression; Sub-Admin title alone grants nothing | Low |
| Wallet create | Backend Admin-only despite grantable `ADD_WALLET` UI perm | `ADD_WALLET` honored; resumable provisioning; Admin retry UI/API (`retryWalletProvisioning`) | Creator not auto-granted access (**A11**) | Medium |
| Wallet archive/restore | Admin-only; restore checked spreadsheet/sheets; delete = archive | `EDIT_WALLET`/`MANAGE_WALLET_STATUS` honored, scoped; Provisioning/Failed cannot force-activate; restore needs ≥1 account; reconnects original spreadsheet | Nothing missing | Low |
| Wallet access grant/revoke | Checklist only Active/accessible; archived shown as unknown IDs | Same limitation, now warned in UI; backend `updateUserWalletAccess` accepts any real wallet ID incl. Archived | **A2** silent-delete + no UI path | High |
| Accounts / account types | UI showed controls backend would reject | UI aligned: add=`ADD_WALLET`, edit/status=`EDIT_WALLET`, delete=`MANAGE_WALLET_STATUS`; types Admin-only. Multiple user-supplied initial accounts allowed (not a bug) | Previously failing controls removed | Low |
| Audit log | `VIEW_AUDIT_LOG`-gated, 2-month retention | Unchanged + formula escaping, extra login/PIN events | Nothing missing; retention deletes >2 months | Low |
| Offline | Encrypted only if key loaded, else plaintext possible; device key already present; edit/delete could silently drop (requestId collision) | Fail-closed writes; fresh request IDs; conflicts surface; actor-filtered drain; admin actions excluded from `syncBatch` | Key not PIN-derived (**A4**); logout loss (**A1**) | Medium/High |
| Backup / restore | Plain JSON only; shop-ledger backup unrestorable (`shopId:"undefined"`); totals trusted; empty sections could wipe | Passphrase-encrypted by default (AES-256-GCM, PBKDF2 310k), plain behind danger confirm, legacy plain restores; completeness contract, preview-first, totals recalculated, rollback, non-Admin IDs stripped, master restore Admin-only | Improved; **A13**; never live-verified (§9) | Medium |
| PDF export | html2canvas + jsPDF preview/download/share; wallet chosen in-page | Same engine; follows global selected wallet | Nothing missing | Low |

### 2.2 Money features

Forms `MoveMoneyForm`, `EditTransactionForm`, `EditTransferForm`, `LoanForm`, `LoanRepaymentForm`, `LoanAddForm`, `SavingsForm`, all shop forms are byte-identical old↔V3.

| Feature | Old | V3 | Missing / changed / bug | Sev |
|---|---|---|---|---|
| Income / expense | Add/edit/delete, balance-checked expense; future dates allowed; savings effect rows directly editable; edit/delete could go negative | Same payload + account-card UI; future rejected; system-effect rows blocked; reversal cannot worsen negative | No loss; stricter | — |
| Bank operation | Same-wallet Transfer Out/In pair; unequal received not properly rejected; recovery trusted retry | Equal sides enforced; TransferLedger intent before writes, recovery validates intent; legacy Cash/Bank shorthand only if real active accounts exist | Fixed | — |
| Wallet transfer | Same-currency unequal allowed; cross-currency omitted `toAmount` defaulted 1:1; orphan side deletable alone | Same-currency must match; cross-currency `toAmount` mandatory; orphan half-delete refused; credit shrink cannot overdraw | Fixed | — |
| Loans (হাওলাত) | GIVEN/TAKEN, repay/add/edit/delete/cancel, over-repay cap; future dates allowed; some account-change edits unchecked; float guards | Future rejected; date edits cannot strand repayments; resulting-balance checks; idempotency before state checks | TAKEN cancel can overdraw (**A6**) | Med-High |
| Savings FIXED | Installments, partial pay, arbitrary closure (0 could strand money) | Resumable generation, month-end clamp, payment capped, date start…today, closure = total paid exactly | Interest/penalty unrecordable (**A12, A20**) | Medium |
| Savings FLEX | Deposit/withdraw/delete/close; delete could create money | Delete guards both balances; closure returns full balance + ledger row | Interest unrecordable (**A12, A20**) | Medium |
| Savings GROUP | Loose member/round/payout rules; arbitrary payout (99,999 on 2,000 collected reproduced in old audit) | Current open round only; per-member cap; member must belong; payout = collected = expected, to member, no repeat except authorized correction; membership frozen after payout | Discount/fee unrecordable; **A15/A16** | Low-Med |
| Shop ledger (বাকির খাতা) | Opening-balance edit silently ignored; payment could predate market; bundled market+payment could partially commit | Opening editable w/ chronology; timeline replay (due never negative by date); inactive blocks edits; bundled op validates + rolls back | Future dates allowed (**A7**); qty not × unit price (manual total, old too) | Medium |
| Reports | Daily/weekly/monthly/yearly/custom; invalid period fell back/swapped; foreign-currency rows included; frontend floats | Invalid rejected; foreign rows excluded + counted; integer-cents frontend; + income-vs-expense chart, category % | Savings balance semantics (**A15**); account filter excludes shop-market rows (no account) | Medium |
| Validation / calcs | Backend integer cents already; frontend floats; currency decimals `parseInt` (`"2.5"` passed) | Frontend cents + strict parsing; decimals forced =2; future-date checks (except shop) | **A3**; backend rejects >2dp/exponent/comma/hex/≤0/>999,999,999.99 | Medium |

### 2.3 V3 UI verification (prompt §5I)

One selected wallet at a time; switch bar on every authenticated page (switch control only when >1 permitted wallet, label-only for single, none for zero); Transactions/Loans/Savings/Shop/Reports follow selected wallet (display filtering; Transfer from→to and Settings/Users/Backup/Audit/Profile global by design); income/expense amount-first with account-picker cards + balances, in-form wallet switch preserving draft, remembered account only if Active; 5 Bengali tabs (হোম/লেনদেন/+ যোগ করুন/হাওলাত/রিপোর্ট) with সব বিভাগ menu + আরও বিভাগ grid so every section is reachable for every permission combination incl. no-dashboard and zero-wallet users; masked balances (eye reveal ~6s) incl. switcher bar/sheet — entry-form account balances unmasked by explicit user request; Bengali-first Settings/Backup/Reports; font reduced ~12–15% from first V3 toward old-app size (user confirmation of final size still pending); pinch zoom re-enabled; dark/light themes; live preview is a separate demo artifact, no preview code in shipped tree. **Intentional loss:** cross-wallet aggregate views (all loans/savings/wallets together) — by the approved one-wallet design; সঞ্চয়/বাকির খাতা take extra taps vs old bottom nav.

## 3. Architecture & backend-issue recheck (prompt §3, §6)

Architecture preserved: one Master Spreadsheet (wallet registry + WalletID→SpreadsheetID mapping + WalletAccess), one spreadsheet per wallet in user's Drive, auto-provisioning on create, delete = archive, restore reconnects original spreadsheet, backend enforces access/permissions. Not redesigned.

| Prompt item | V3 state |
|---|---|
| 6A Wallet-ID missing (`userFinancialHistory_`, `getLoansSheet_`, loan history, `currencyInUse_`) | History/currency scans correctly walk **all** wallet spreadsheets incl. Archived with explicit IDs; gaps are coverage (savings/shop attribution, inaccessible-skip fail-open — **A19**), not missing-ID. `getLoansSheet_`/`getLoanPaymentsSheet_`/`getLoanAdditionsSheet_` have **zero callers** (dead code, throw without walletId). Cross-wallet scans (`readLoansRaw_`, `savingsAll*`, `shopAllRowsAcrossWallets_`, …) are safe only because handlers re-authorize the located record — verified, no unfiltered exposure. |
| 6B User/currency deletion | Deletion refused while financial history references user / currency in use; last-Admin, self-delete protections. Fail-open gaps **A19**. |
| 6C Duplicate request protection | RequestJournal + payload fingerprint (txn add/update/delete), replay/conflict for loans/savings/shop; failed writes not marked successful; script lock on mutations. Residual **A18**. |
| 6D Provisioning recovery | `ProvisioningLog` + Admin-only `retryWalletProvisioning` + UI button; duplicate WalletID/spreadsheet checks; incomplete wallet cannot force-activate. Live partial-failure behavior unverified (§9). |
| 6E Backup completeness | Master + all wallets incl. archived + mappings + access/config in manifest; integrity checks, preview, rollback. Live restore unverified (§9). |
| 6F API config | `VITE_API_URL` (GitHub `vars.VITE_API_URL`) wins; `hisab_api_url` localStorage override only when env unset; fail-closed invalid/missing URL; no hardcoded backend URL or secrets found. Residual risk **A9**. |
| 6G Cross-wallet transfer recovery | TransferLedger intent written before debit/credit in both wallets; states incl. `DEBIT_APPLIED_CREDIT_PENDING`/`FAILED`; retry must match original intent; legacy no-intent partial refused for manual review (§4.6). Never shown complete while uncertain. Live cross-spreadsheet failure unverified. |
| 6H Cash/Bank fallback | No automatic seeding/fallback in frontend (`App.jsx`, `WalletCard`, `TransactionsView`, `transactionBalance.js`, offline utils) or backend defaults; accounts from wallet config. Remaining `"Cash"/"Bank"` strings: legacy account IDs (`Database.gs:187 LEGACY_ACCOUNT_IDS`), bank-op shorthand resolving only to existing active accounts (`Transactions.gs:246-247`), icon heuristics, comments, test fixtures — see §5. |
| 6I Test fixtures | See §8. |

## 4. Section G — business rules: old behavior vs V3

All six differ from old. **Rasel approved keeping the safer V3 rules on 2026-12-30**; recorded here so the change is explicit, not silent.

| # | Rule | Old behavior (evidence) | V3 behavior | Decision |
|---|---|---|---|---|
| G1 | PIN minimum 6 | Min 4, no common-PIN ban (`backend/Users.gs:319` old) | New/changed/reset 6–20, common/sequential/repeated rejected; legacy PINs still log in + change prompt; bootstrap exception 4 | Keep V3 (approved) |
| G2 | Future-dated movements rejected | No future check anywhere; `isValidTransactionDate_` only format/calendar (`backend/Database.gs:244-251`, identical both) | `FUTURE_DATE` rejection in txn/bank/transfer/edit (`backend/Transactions.gs:29-30,152,228,379,824,928`), loans, savings. **Shop still allows future (A7)** — inconsistency to fix | Keep V3 (approved); close shop gap |
| G3 | Group contributions current open round only | Any round 1…rounds/memberCount; member existence not validated (fake member counted); top-up per obligation (`backend/Savings.gs:847-919` old) | Current open round only (`Savings.gs:956`), member must belong, per-member cap | Keep V3 (approved) |
| G4 | Payout = collected amount | Collected ≥ expected gate existed, but payout `amount` arbitrary — 99,999 paid on 2,000 collected (`Savings.gs:1009-1015,1038-1062` old) | Payout must exactly equal collected and expected | Keep V3 (approved); note A12 |
| G5 | Payout to plan member | `recipientMemberId` optional; if given, only repeat-receipt checked, membership not validated; empty recipient allowed, wallet credit only if IsSelf (`Savings.gs:1017-1037` old) | Recipient must be a plan member; no repeat except authorized correction | Keep V3 (approved) |
| G6 | Legacy partial transfer manual review | Recovery completed missing credit trusting retry payload; reverse partial already manual-review (`Transactions.gs:343-373` old); TransferLedger written only on some paths | Intent recorded pre-write both wallets; recovery must match destination intent; no-intent legacy partial refused `INCONSISTENT_STATE` for admin review (`Transactions.gs:434-475`) | Keep V3 (approved) |

Related stricter-than-old rules (same approval umbrella): 2-decimal-only currencies (A3 — prompt §5C asks to *support* 0/2/3, which would supersede this), encrypted backup default, logout clearing offline data (A1 — prompt §5B requires not losing unsynced data, superseding the discard behavior), exact closure amounts (A12).

## 5. Hardcoded business data search (prompt §7)

Searched `src/` + `backend/` (excluding tests) for wallet/currency/account/category/user/role/option literals.

| Finding | Class | Verdict |
|---|---|---|
| Currency→flag maps ×2: SAR/BDT/USD/EUR/KWD/GBP/AED (`WalletSwitcher.jsx:18-24`, `TransactionEntryForm.jsx:51-54`), fallback 💰 | **Actual business-data hardcoding** (presentation) | Remove/derive dynamically (A14). Note KWD flag exists though KWD currency is rejected (A3). |
| Currency decimals = 2 (`Currencies.gs:64-71`, `currency.js:9-11`, Settings UI) | **Actual** (precision policy in code, registry column exists but forced) | Dynamic precision required (§5C) |
| BDT tight-symbol formatting (`currency.js:93-102`: ৳ no space, others spaced) | UI presentation, borderline | Make metadata-driven with flags |
| `"Cash"/"Bank"` legacy IDs + bank-op shorthand defaults (`Database.gs:187`; `Transactions.gs:246-247`) | Technical/legacy-compat constant | Keep: resolves only to real active accounts, never creates/assumes; historical rows depend on it |
| Transaction/effect type names + sign table (`Database.gs:190,287-288`; `Transactions.gs:13-37`; `Savings.gs:98-109`) | Technical constant (ledger schema) | Keep; renaming would break stored data |
| Roles `ADMIN/SUB_ADMIN/USER`, permission names, `DEFAULT_WALLET_ACTIONS`, `ADMIN_ONLY_ACTIONS`, `DEFAULT_PERMISSIONS_BY_ROLE` (`Database.gs:102-190`, mirrored `src/api.js:392-470`) | Technical constant (authorization schema) | Keep; grants themselves are DB-stored. Frontend mirror must stay in sync (duplication risk, Low) |
| Account/category icon keyword heuristics (`AccountSelect.jsx:26-28`, `TransactionEntryForm.jsx:130-133`) | UI text/presentation | Keep; unknown names get generic icon |
| Bengali labels, placeholders ("যেমন: মাসের বেতন", "USD", "BDT" examples), permission labels | UI text/translation | Keep |
| No seeded currencies/categories/account types/accounts (`Currencies.gs:35,88`; `Database.gs:492`; `Accounts.gs:44,112`); `DEFAULT_CURRENCY_PREFERENCE = []` (`WalletManagementView.jsx:33`) | — | Clean: all configurable via Settings/DB |
| Wallet names/IDs, user IDs in runtime code | — | None found (`W001` only in comments/tests) |
| Test fixtures: Cash/Bank, BDT, W001/W002, `AT-CASH/AT-BANK`, usernames | Test fixture | Keep (§8) |
| `hisab_api_url`, storage keys, PBKDF2 salt/iterations, sheet/header names | Technical constant | Keep (A9 noted separately) |

**Conclusion:** only actual business-data hardcoding is currency flags + forced 2dp precision (+ BDT symbol spacing). Everything else is schema/technical, UI text, or fixtures.

## 6. Financial calculation audit (prompt §8)

Money layer: backend integer cents (`backend/Money.gs`, unchanged old→V3), strict decimal parsing; V3 aligns frontend balances/reports to integer cents. Per-transaction cap 999,999,999.99, ≤2dp.

| Calculation | Method | Verdict |
|---|---|---|
| Opening / account / wallet balances | Opening cents + signed effect cents; wallet = Σ accounts | Correct; A21 caveats |
| Income / expense / transfer / bank | +/− cents by type; source balance-checked; same-currency in=out; cross-currency explicit received, no FX/fee/rate record; transfers excluded from income/expense/net | Correct |
| Loan principal/add/repay/remaining | `remaining = principal + additions − repayments`, unclamped, cents; repay capped; reductions cannot go below repaid; GIVEN/TAKEN effects mirrored | Correct; A6 cancel-overdraw |
| Savings FIXED | Required = Σ installments; Paid = Σ actual; `Balance = Required − Paid` (still-to-pay); clamped month addition; closure credit = Paid − credited | Arithmetic correct; A12/A15/A20 |
| Savings FLEX | `Balance = deposits − withdrawals`; withdrawal ≤ balance; closure credits full balance | Correct; A12/A20 |
| Committee | Per-member cap; expected = contribution × live member count; collected = Σ obligations; payout = collected = expected; only Self affects wallet | Correct; A15/A16 |
| Shop | `Outstanding = opening + markets − payments`, cents; timeline replay, due never negative by date; market = report expense, payment ≠ expense (no double count); opening due not a wallet txn | Correct; A7 future dates; qty×price not validated |
| Reports / date ranges | Inclusive `yyyy-MM-dd`; daily/weekly Mon–Sun/monthly/yearly/custom; category/account in cents; savings/shop period vs all-time separated | Correct; weekly mixes local `getDay()` with script timezone — verify live; A15 |
| Currency precision | Integer cents, exact comparisons, display 2dp | Strong for 2dp; A3/A21 |

Multi-wallet/multi-account/multi-currency paths are covered by backend tests (mocked sheets); no live multi-spreadsheet arithmetic has been observed (§9). Historical data is never silently rounded — >2dp input is rejected, not rounded; stored invalid amounts read as 0 (A21, display risk only).

## 7. Security & permission audit (prompt §9)

No Critical/High authorization bypass found. Frontend visibility is not relied on.

**Enforcement that checks out:** `doPost` allow-list + `hasOwnProperty`, per-action schemas, 8MB/depth-12/32-param caps; caller derived from token only, `bindCallerToParams_` overwrites all identity slots incl. nested `data.user` and `syncBatch`; wallet access → permission → action, Admin bypass, no-wallet non-Admin has no usable perms, admin-only perms stripped from non-Admins; every sensitive op backend-enforced and wallet-scoped (txn both wallets for transfer, loan payment+loan wallets, savings plan wallet, shop wallet, reports + separately gated savings/shop cards, provisioning retry Admin-only, master restore Admin-only); unauthorized/invalid wallet denied before existence revealed, lists filter to empty; `assertCanManageUser_` blocks escalation/Admin-touch/self-changes/granting beyond own; last-Admin protected; user deletion blocked by financial history; role/status/perm/wallet/PIN changes bump session version; session expiry typed codes + frontend force-logout; queued ops never replay under another user; login/PIN throttling with enumeration resistance; formula-injection escaping on sheet writes + CSV; duplicate journal/fingerprints (§3 6C).

**Residual:** A2, A4, A5, A9, A10, A13, A17, A18, A19, plus Low: unauthorized sheet-creation side effects on read paths (`createShopLedger` opens sheets before authorizing, `ShopCreditLedger.gs:627` vs `:640`; cross-wallet finders create missing sheets — noise only); offline isolation is app-level under one device key (A4/F9: per-user filtering + logout clearing prevent UI cross-read, any origin script can decrypt; offline credential valid 7 days).

## 8. Backend test fixtures (prompt §6I)

| | Old | V3 |
|---|---|---|
| Backend test files | 20 `*.test.js` + `load-backend.js`, `stubs.js`, `v2-fixture.js` | Same 23 + 4 fix files (`fix-backup-shop` 10, `fix-savings-loans` 9, `fix-security` 11, `fix-transactions-wallets` 14) |
| Frontend test files | 33 | 39 (+ `fix-frontend`, `fix-sync`, `fix-ui-entry/pages/reports/shell`) |
| Declared tests (grep) | Backend 169, frontend 186 — matches old claims | Backend 213 ✓; frontend 236 declared / **248 runtime** (`fix-ui-pages` loops 4×4); `TEST_REPORT.md` claim 239 is stale (A22) |
| Skipped/todo/only | — | None found |

No obsolete V1/single-spreadsheet fixture remains. `v2-fixture.js` (identical old/V3) builds Master + per-wallet spreadsheets; `seedV2LegacyContext` (W001/W002, Cash/Bank, `AT-CASH/AT-BANK`) and legacy-PIN tests are intentional legacy-compat coverage. Shared files byte-identical except `savings.test.js`, `transactions-transfer.test.js`, `tests/pin.test.js`, `tests/syncEngine.test.js`, `tests/settingsPermissions.test.js` — **none weakened**: flex-delete now asserts rejection (was asserting money-creation balance), unequal transfer sides corrected to equal, PIN fixtures raised to 6+, sync duplicate-on-delete now asserted failed. Failures historically attributed to V1 fixtures do not reproduce in V3 tree; remaining failure modes would be environment (Node version A8, registry/CVE audit blocked earlier) — not re-run here.

## 9. Google staging integration status (prompt §5F, §10.17)

**Not done. Never run live.** `TEST_REPORT.md:22` and `docs/OFFLINE_SYNC.md:18` state this explicitly. All verification to date is mocked/local (Node test doubles for Sheets/Drive/Apps Script). Unverified live: Apps Script Web App deployment + `doPost` routing, Drive provisioning, Master↔wallet mapping, sheet initialization, LockService re-entrancy, CacheService sessions, quotas, sheet sharing/permissions, script timezone (weekly reports), archive/restore reconnect, backup export→restore into separate Master, partial-failure recovery (provisioning, cross-wallet transfer, shop bundle), API auth against real `/exec` URL.

Existing checklist: `~/workspace/proactivity/Amar-Hisab-Staging-Checklist.md` (written for V2 zip; amounts/STOP points still valid, zip hash stale). Minimum staging pass before production:

1. Copy Master + wallet sheets to staging; point Script Properties at staging Master only; replace **all 20** `.gs` files; deploy new Web App version; staging frontend `VITE_API_URL` = staging `/exec`; backend before frontend. STOP if frontend points at production.
2. Login: old PIN works, weak PIN prompts change, <6 rejected, 6+ accepted, wrong PIN generic.
3. Wallet/accounts: create wallet (Cash 1,000), income 777 → 1,777; add Bank account; deactivate + re-add same name/currency → history intact. STOP if history vanishes.
4. Transfer: 200 Cash→Bank exact; same-currency 100→999 rejected; cross-currency empty received rejected; refresh no double credit.
5. Loan: give 500, repay 200 → remaining 300; account-change edit overdraw rejected; `=TEST` name stored as text not formula.
6. Savings: group 2×1,000, payout 99,999 rejected, payout 2,000 to member once; flex deposit/withdraw/delete-deposit cannot create money; plan edit/delete UI works.
7. Shop: market 1,000, payment 400 → due 600 after refresh.
8. Backup: encrypted export, restore into **separate** test Master, all totals match; wrong passphrase rejected, data unchanged. STOP if any total differs.
9. Offline: offline edit/delete sync correctly; **do not logout with unsynced queue until A1 is fixed** (or sync first).
10. V4 additions when fixes land: archived-wallet grant/revoke + save-preserves-access (A2), 0/3-decimal currency end-to-end (A3), logout-with-pending warning/recovery (A1), Node 24 CI green (A8), dynamic flags for a new currency (A14), future shop date rejected (A7), TAKEN-loan cancel guard (A6).

## 10. Acceptance-criteria status (prompt §12) for V3

| Criterion | V3 |
|---|---|
| V3 UI baseline preserved | ✅ |
| All old features preserved | ✅ (cross-wallet aggregates removed by approved design; extra taps for savings/shop) |
| Approved business logic preserved | ✅ per §4 approval; A7/A12 inconsistencies remain |
| No Critical/High unresolved | ❌ A1, A2 (High) |
| No hardcoded business data | ❌ flags + 2dp precision (§5) |
| Correct Wallet IDs everywhere | ✅ with A19 coverage gaps |
| Financial calculations accurate | ✅ mocked; A6/A7/A15 exceptions |
| Currency precision dynamic | ❌ A3 |
| Offline pending data protected | ❌ A1, A4 |
| Wallet access/permissions secure | ⚠️ A2, A5, A9, A10 |
| Provisioning recovery works | ⚠️ code+tests only, live unverified |
| Cross-wallet transfer recovery | ⚠️ code+tests only, live unverified |
| Backup/restore verified | ⚠️ code+tests only, live unverified |
| Production build succeeds | ✅ Node 24 local; CI Node 22 mismatch A8 |
| Regression tests pass | ✅ last verified 248+213 (not re-run for this report) |
| Staging Google integration verified | ❌ §9 |
| Limitations disclosed | ✅ this report + `TEST_REPORT.md` (A22 stale count) |

**Bottom line:** V3 is a sound baseline with no deleted features and no auth bypass; it is not production-certifiable until A1/A2 are fixed, A3/A4/A8/A14 are addressed per prompt §5, and the §9 staging pass succeeds on real Google infrastructure with fake money.
