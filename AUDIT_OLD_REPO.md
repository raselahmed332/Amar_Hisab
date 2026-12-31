# Old Live Repo vs Original Upload vs V4 — Comparison

Date: 2026-12-30. Read-only. Old repo `~/workspace/finance-app-old` (v1.13, git `aaea376`, versionCode 14), original upload extract `~/workspace/amar-hisab-audit`, V4 `~/workspace/amar-hisab-v4` (integration worker may still have been editing V4 during this check; V4 read only). No push/deploy; old repo unmodified.

## 1) Original upload ≠ old live repo — it is a later V2 rewrite

The upload is **not** the old app. It is a substantially evolved successor:

| | Old repo v1.13 | Original upload (V2) |
|---|---|---|
| Package | `finance-app` 1.0.0 | `amar-hisab-v2` 2.0.0 |
| Backend storage | **Single spreadsheet** — `SpreadsheetApp.getActiveSpreadsheet()` (`backend/Database.gs:340`), 18 `.gs` files | **Master + one spreadsheet per wallet** — new `Config.gs`, `MasterWalletDb.gs`, `SpreadsheetApp.create()` provisioning in `Wallets.gs`; 20 `.gs` files |
| Router actions | 91 | 92 (adds `retryWalletProvisioning`; keeps old aliases) |
| Android | Full Capacitor app: `android/`, `capacitor.config.json` (appId `com.amarhisab.app`), 11 Capacitor deps, `release-android.yml` workflow, in-app APK self-update | **No Android/Capacitor at all** |
| Frontend-only files | `components/UpdateDialog.jsx`, `utils/native.js`, `utils/updater.js` | `utils/webBack.js` (web back-button handling) |
| Differing shared files | — | 24 `src` files differ (App, api, entry form, WalletCard, 6 pages, offline/accounts/currency utils…), 16 backend `.gs` differ, 13 backend test files differ |

Consequence: AUDIT_V4.md's "old behavior" baseline (the upload) already contained the Master/per-wallet architecture and had already dropped Android. Anything lost in the v1.13 → V2 step was invisible to that audit. The items below are those gaps. **Data implication:** live v1.13 data lives in one spreadsheet; V4 expects Master + per-wallet spreadsheets — moving live data to V4 is a migration, not a file swap (user has forbidden migration without authorization).

## 2) Old-repo features missing/changed in V4, not in AUDIT_V4.md

### High — Android app entirely absent
- Old: Capacitor Android build (SQLite/SQLCipher offline store, splash/status-bar/keyboard glue in `utils/native.js`, hardware back button), GitHub-Releases APK self-update with SHA-256 verification (`utils/updater.js`, `UpdateDialog.jsx`), `release-android.yml` signed-APK workflow, `android-apks/`, `resources/` icons/splash.
- V4: no `android/`, no `capacitor.config.json`, no Capacitor dependencies, no native/updater code, only `deploy.yml`. The SQLite path inside `offlineDb.js` is now unreachable dead code (no plugin to provide it). Web back-button (`webBack.js`) partially replaces hardware-back behavior on web only.
- If Rasel/users run the Android APK, V4 as-is is web/PWA only — this needs an explicit decision (restore Capacitor shell vs retire APK), not a silent loss.

### Medium — Legacy Cash/Bank account seeding removed
- Old (`backend/Accounts.gs:20-58,266`): a wallet with no account records is seeded with legacy Cash/Bank accounts, opening balances copied from `OpeningCash`/`OpeningBank`; `AT-CASH`/`AT-BANK` types seeded.
- V4 (`Accounts.gs:20-23,112`): no automatic seeding/fallback (per prompt §6H instruction). Historical "Cash"/"Bank" IDs valid only if a real account row exists. Against live v1.13 data, any wallet that relied on the fallback would show no accounts until manually configured. Correct per instruction, but a real migration/behavior change vs the live app — flag before any live cutover.

### Low — Router aliases
- Old 91 actions incl. `createLoan`/`addLoanPayment` aliases; V4 90 (aliases removed, adds `retryWalletProvisioning`). Already noted in AUDIT_V4.md; confirmed same vs true old repo. No old action other than those aliases is missing; all 17 pages identical old vs V4; no old-only page/form/component besides `UpdateDialog.jsx`.

## 3) Section G rules in true old repo source

All six match what AUDIT_V4.md inferred from the upload — old repo confirms:

1. **PIN length:** old `MIN_PIN_LENGTH = 4`, max 20 (`backend/Users.gs:246-247`). V4 min 6 for new PINs — approved safer rule (Rasel, 2026-12-30).
2. **Future dates:** old `isValidTransactionDate_` (`Database.gs:244-251`) checks format/valid calendar date only — future-dated movements allowed. V4 rejects future money movements — approved.
3. **Group contributions:** old accepts any round 1..rounds/memberCount (`Savings.gs:812-819`), no current-open-round restriction. V4 restricts to current open round — approved.
4. **Payout amount:** old `recordSavingsGroupPayout` (`Savings.gs:932+`) accepts any valid amount; gate is only collected ≥ expected (all members contributed), amount need not equal collected. V4 requires exact collected amount — approved.
5. **Payout recipient:** old `recipientMemberId` optional (empty allowed; wallet credited only if recipient IsSelf; repeat-receipt blocked unless correction). V4 requires recipient be a plan member — approved.
6. **Legacy partial transfers:** old has no TransferLedger/intent mechanism at all (grep: none) — incomplete pairs were "detected and repaired" per README. V4 refuses legacy partials for manual review — approved.

No additional old business rule found that V4 changed beyond AUDIT_V4.md's register, other than §2 above (Android, Cash/Bank seeding) and the single→multi-spreadsheet architecture change that predates V4.

## Verdict

- Upload ≠ old live app; V4 correctly continues the V2 line, and no web feature/page/backend action from v1.13 is missing in V4 except dead loan aliases.
- Two real gaps vs the live app need Rasel's decision: **(a) Android/Capacitor app + APK self-update gone**, **(b) live data migration** from single spreadsheet to Master+per-wallet (incl. legacy Cash/Bank-seeded wallets) — neither should happen silently.
