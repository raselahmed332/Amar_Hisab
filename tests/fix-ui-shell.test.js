import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => readFileSync(join(root, ...parts), "utf8");
const appSrc = read("src", "App.jsx");
const dashSrc = read("src", "pages", "DashboardView.jsx");
const cardSrc = read("src", "components", "WalletCard.jsx");
const cssSrc = read("src", "index.css");

// Old UI (first uploaded zip): all wallets on dashboard, old bottom nav,
// old header, income/expense FABs. No global wallet switcher/filtering.
test("old UI: no wallet switcher, no selected-wallet plumbing in shell", () => {
  assert.equal(existsSync(join(root, "src", "components", "WalletSwitcher.jsx")), false);
  assert.doesNotMatch(appSrc, /WalletSwitcher|selectedWalletId|walletSelectionProps|addMenuOpen/);
  assert.doesNotMatch(dashSrc, /selectedWallet/);
});

test("old UI: dashboard lists every wallet with quick actions", () => {
  assert.match(dashSrc, /wallets\.map\(\(wallet, i\)/);
  assert.match(dashSrc, /<WalletCard/);
  assert.match(dashSrc, /দ্রুত অ্যাকশন/);
  assert.match(dashSrc, /কোনো Wallet পাওয়া যায়নি/);
});

test("old UI: header, bottom nav labels and FABs restored", () => {
  assert.match(appSrc, /মাই হিসাব/);
  for (const label of ["Home", "Txn", "Transfer", "Loan", "Savings", "বাকির খাতা", "Reports"]) {
    assert.match(appSrc, new RegExp(`label="${label}"`), label);
  }
  assert.match(appSrc, /fab fab-income/);
  assert.match(appSrc, /fab fab-expense/);
  assert.match(appSrc, /title="Income \(আয় যোগ করুন\)"/);
  assert.match(appSrc, /title="Expense \(খরচ যোগ করুন\)"/);
  assert.doesNotMatch(appSrc, /সব বিভাগ|আরও বিভাগ/);
});

test("old UI: original font scale tokens restored", () => {
  assert.match(cssSrc, /--ah-text-3: #87978f/);
});

// V4 safety that must survive the UI revert.
test("V4 safety: offline logout dialog + preserve/discard flow kept", () => {
  assert.match(appSrc, /countUnsyncedSyncOps\(username\)/);
  assert.match(appSrc, /অসিঙ্ক পরিবর্তন আছে/);
  assert.match(appSrc, /এখনই সিঙ্ক করে লগআউট/);
  assert.match(appSrc, /ডিভাইসে এনক্রিপ্ট করে রেখে লগআউট/);
  assert.match(appSrc, /finishLogout\(\{ discardQueue: true \}\)/);
  assert.match(appSrc, /clearUserOfflineData\(currentUser\.username, options\)/);
  assert.match(appSrc, /getPendingSyncOps\(username\)/);
});

test("V4 safety: PIN rewrap + scoped offline migration kept", () => {
  assert.match(appSrc, /rewrapOfflineCredential\(currentUser\.username, data\.currentPin, data\.pin\)/);
  assert.match(appSrc, /migrateOfflineStoresToDeviceKey\(user\.username\)/);
});

test("V4 safety: sync bar and masked balances kept; flags dynamic", () => {
  assert.match(appSrc, /<SyncStatusBar/);
  assert.match(cardSrc, /useBalanceReveal/);
  assert.match(cardSrc, /walletFlag\(wallet\.Currency\)/);
  assert.match(cardSrc, /currencyPresentation\.js/);
  assert.doesNotMatch(cardSrc, /CURRENCY_FLAGS|SAR:\s*"/);
});
