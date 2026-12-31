# TEST REPORT — Amar Hisab V4 (2026-12-30)

Scope: complete audit & fix pass on a separate copy of V3 (AUDIT_V4.md). V3 UI preserved; safer business rules kept per Rasel's approval (PIN 6+, no future-dated movements, current-round group contributions, exact payout to member, legacy partial transfer manual review). No deploy, no GitHub push, no live data touched.

## Automated checks executed (PASS) — Node v24.22.1, local mocked environment
- Fresh V6 run 2026-12-31, Node v24.22.1, npm 10.9.4, npm ci OK
- `npm test` -> 44 files, 265 tests, 265 pass, 0 fail, 0 skipped
- `node --test "backend/tests/**/*.test.js"` -> 35 files, 282 tests, 282 pass, 0 fail, 0 skipped
- `npm run build` -> PASS
- `npm run build` -> PASS (chunk-size warning only)
- New V4 regression coverage includes: archived-wallet read-only mutations + reads/restore/access/backup-restore still working, TAKEN-loan cancel overdraw refusal with zero writes, future shop market/payment rejection, creator auto-grant idempotency, savings closure partial-write duplicate-credit guard, currency flag metadata round-trip, master-restore Admin opt-in + smuggled-flag stripping, precision-aware amount inputs (0/2/3), registry flag/icon pass-through.

## NOT executed / NOT verified — staging NOT done
- **Google staging integration NOT done.** No live Google Apps Script Web App, Drive, or Sheets test has been run for V4 (or V3): provisioning, Master/wallet mapping, LockService/CacheService, quotas, sharing, archive/restore reconnect, backup export->restore into a separate Master, and partial-failure recovery are verified only against local test doubles.
- `finance-app-main.zip` was not supplied; old-app comparison used the original uploaded zip as reference (see AUDIT_V4.md).
- Offline encryption: AES-GCM fail-closed with per-user PIN-wrapped key layer + device key; not a guarantee against a live unlocked browser profile. See docs/OFFLINE_SYNC.md.
- Dependency CVE audit not re-run in this pass.

## Recommendation
Do not deploy to production until Rasel authorizes a staging deploy (all backend .gs files, backend before frontend) and the staging checklist passes with fake money. Production certification is explicitly NOT claimed.

---

# TEST REPORT (Amar Hisab V2-Fixed-V3 (UI wallet-switcher polish; backend byte-identical to V2-Fixed-V2, UI-only changes))

Date: 2026-12-29 (full audit remediation pass)
Scope: every finding in the 2026-12-29 audit report (critical/high/medium/low, calculations, UI-backend parity, security, offline sync).

## Automated checks executed (PASS)
- `npm test` -> 239 tests, 239 pass, 0 fail (includes new tests/fix-frontend.test.js, tests/fix-sync.test.js)
- `node --test "backend/tests/**/*.test.js"` -> 213 tests, 213 pass, 0 fail (includes new backend/tests/fix-transactions-wallets.test.js, fix-savings-loans.test.js, fix-backup-shop.test.js, fix-security.test.js)
- `npm run build` -> PASS (chunk-size warning only: vendor-pdf ~810 kB)
- Regression tests reproduce the audit scenarios: inactive-wallet wipe, shop backup round-trip, payout 99,999, flex-delete money creation, offline edit ID collision, same-currency 100->999 transfer, one-sided transfer delete, savings retry double-apply, fake member, loan addition retry after drain, formula injection, PIN policy/enumeration.

## Behavior changes to know before deploying
- New/changed PINs must be 6+ characters and not common/sequential. Existing PINs still log in; the app prompts to change weak ones. Set a strong INITIAL_ADMIN_PIN (6+) for new deployments.
- Future-dated transactions/loans/savings/shop movements are rejected.
- Currencies are 2-decimal only; creating a 0- or 3-decimal currency is refused.
- Group-savings contributions are accepted only for the current open round; payout must exactly equal the collected amount and go to a plan member.
- Backup download is passphrase-encrypted by default (keep the passphrase safe — it cannot be recovered); plain download requires explicit confirmation. Old plain backups still restore.
- Logout discards that user's unsynced offline queue and clears their offline snapshot/cache on the device. Sync before logging out.
- Legacy partial transfers with no TransferLedger intent record are refused for manual admin review instead of guessing the credit.

## Not executed / NOT verified (real environment required)
- No live Google Apps Script deployment/runtime test (LockService re-entrancy, CacheService, quotas, sheet sharing settings)
- No real Drive/Spreadsheet provisioning or end-to-end backup/restore against live spreadsheets
- Dependency CVE audit could not run in the audit environment (registry 403)
- Offline encryption key is still a device key in IndexedDB (not PIN-derived); mitigations: fail-closed writes + logout clearing. PIN-derived key needs a dedicated migration with on-device testing.
- Archived-wallet access grant/revoke in user management still needs a backend endpoint; UI explains the limitation.

## Recommendation
Deploy to staging first: redeploy ALL backend .gs files, run a smoke test (login, wallet, transfer, loan, savings payout, shop payment, backup export + restore into a test master, offline edit + sync), then production. Do not claim production certification without that live pass.
