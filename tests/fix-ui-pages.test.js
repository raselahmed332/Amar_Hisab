import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Old-UI revert: list pages show ALL wallets again (no global selected-wallet
// filtering); Transactions keeps its own wallet dropdown. UI only — fetches,
// actions and payloads are the pre-Part-2 ones.

const PAGES = {
  transactions: "src/pages/TransactionsView.jsx",
  loans: "src/pages/LoanDashboardView.jsx",
  savings: "src/pages/SavingsDashboardView.jsx",
  shop: "src/pages/ShopCreditLedgerDashboardView.jsx",
};
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

for (const [name, path] of Object.entries(PAGES)) {
  test(`${name}: no global selected-wallet filtering remains`, () => {
    const src = read(path);
    assert.doesNotMatch(src, /filterBySelectedWallet|selectedWalletLabel|globalSelectedWalletId/);
    assert.doesNotMatch(src, /এই ওয়ালেটে/);
  });
}

test("transactions: own Wallet dropdown filter restored (old labels)", () => {
  const src = read(PAGES.transactions);
  assert.match(src, /title="Transactions"/);
  assert.match(src, /<label className="label">Wallet<\/label>/);
  assert.match(src, /setFilterWallet\(value\)/);
  assert.match(src, /placeholder="Search\.\.\."/);
  assert.match(src, /onDelete=\{onDelete\}/);
});

test("loans: all-wallets list, old title, full-list fetch/onLoansChange", () => {
  const src = read(PAGES.loans);
  assert.match(src, /title="হাওলাত \(Loan\)"/);
  assert.match(src, /api\.getLoans\(currentUser\.username, "given", \{\}\)/);
  assert.match(src, /onLoansChange\(\[\.\.\.\(givenRes\.loans \|\| \[\]\), \.\.\.\(takenRes\.loans \|\| \[\]\)\]\)/);
  assert.match(src, /const given = useMemo\(\(\) => allLoans\.filter/);
});

test("savings: all-wallets plans, fetch unchanged", () => {
  const src = read(PAGES.savings);
  assert.match(src, /api\s*\n?\s*\.getSavingsPlans\(currentUser\.username, "ALL", \{ includeClosed: true \}\)/);
  assert.match(src, /return plans\n/);
  assert.match(src, /subtitle="গ্রুপ, মেয়াদি ও নমনীয় সঞ্চয়"/);
});

test("shop: all-wallets shops, fetch/actions unchanged", () => {
  const src = read(PAGES.shop);
  assert.match(src, /api\.getShopLedgers\(\)/);
  assert.match(src, /const filteredShops = useMemo\(\(\) => shops/);
  assert.match(src, /onOpenShop\(value\.ShopID\)/);
});

test("shop: reconciliation warning shows for ALL wallets, never scoped away", () => {
  const src = read(PAGES.shop);
  assert.match(src, /const visibleReconciliation = reconciliationRequired;/);
  assert.doesNotMatch(src, /reconciliationRequired\.filter/);
  assert.match(src, /সব ওয়ালেটের জন্য দেখানো হচ্ছে/);
});
