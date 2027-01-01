import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Old-UI revert: Reports/Settings/Backup back to old look/labels/font, own
// wallet dropdown in Reports (no locked global wallet), while V4 safety
// features stay: precision-safe milliunit math, নেট (আয় − খরচ) label,
// currency decimals 0/2/3 + Flag field, Admin master-restore checkbox.

const read = (f) => readFileSync(new URL(`../src/pages/${f}`, import.meta.url), "utf8");

test("reports: old UI, own Wallet dropdown, no locked wallet", () => {
  const reports = read("ReportsView.jsx");
  assert.match(reports, /title="Reports"/);
  assert.match(reports, /<Field label="Wallet">/);
  assert.match(reports, /<WalletSelect wallets=\{wallets\} value=\{walletId\} onChange=\{setWalletId\} emptyPlaceholder=/);
  assert.doesNotMatch(reports, /lockedWalletId|lockedWallet|buildIncomeExpenseBuckets|categoryPercentages/);
  // No new API surface: still exactly the one existing report fetch.
  assert.equal((reports.match(/api\.\w+\(/g) || []).length, 1);
  assert.match(reports, /api\.getReport\(/);
});

test("reports: precision-safe milliunit math + correct নেট label", () => {
  const reports = read("ReportsView.jsx");
  // Minor units are milliunits in V4 — dividing by 100 would inflate 10x.
  assert.match(reports, /const toAmount = \(c\) => \(c \|\| 0\) \/ 1000;/);
  assert.doesNotMatch(reports, /\/ 100;/);
  // Net card is income-expense, not savings — label must say so.
  assert.match(reports, /নেট \(আয় − খরচ\)/);
  assert.doesNotMatch(reports, />সাশ্রয়</);
  assert.match(reports, /formatMoney\(data\.netChange, selectedWallet\?\.Currency\)/);
});

test("settings: old labels, currency decimals 0/2/3 + Flag field kept", () => {
  const settings = read("SettingsView.jsx");
  assert.match(settings, /title="Currencies"/);
  assert.match(settings, /title="Categories"/);
  assert.match(settings, /Decimals must be 0, 2 or 3/);
  assert.match(settings, /normalizeCurrencyDecimals\(decimals\)/);
  assert.match(settings, /normalizeCurrencyDecimals\(editDecimals\)/);
  assert.match(settings, /id="cur-flag"/);
  assert.match(settings, /id="edit-cur-flag"/);
  assert.match(settings, /flag: flag\.trim\(\)/);
  assert.match(settings, /flag: editFlag\.trim\(\)/);
  assert.match(settings, /<AmountInput id="fa-open" currency=\{selectedWallet\?\.Currency\}/);
});

test("backup: old labels, encrypted flow + Admin master-restore kept", () => {
  const backup = read("BackupRestoreView.jsx");
  assert.match(backup, /title="Backup & Restore"/);
  assert.match(backup, /Download Encrypted Backup/);
  assert.match(backup, /encryptBackup/);
  assert.match(backup, /canRestoreMaster\(currentUser, preview\)/);
  assert.match(backup, /buildRestoreBackup\(preview, currentUser, restoreMasterChecked, remapChecked\)/);
  assert.match(backup, /মাস্টার ডেটাও রিস্টোর করুন \(শুধু Admin\)/);
  assert.match(backup, /const showPreview = \(parsed\) => \{\s*setRestoreMasterChecked\(false\);/);
});
