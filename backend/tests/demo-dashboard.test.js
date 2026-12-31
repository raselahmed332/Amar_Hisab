"use strict";
// Demo-data check: create wallet -> does it show on the dashboard with ALL
// accounts and exact money?
//
// Path under test (the real dashboard data path):
//   backend addWallet -> getInitialData(username) { wallets, accounts,
//   transactions } -> App.jsx walletSummaries useMemo (opening balances +
//   transaction deltas; income/expense = current calendar month only)
//   -> DashboardView (selected wallet) -> WalletCard (total, per-account
//   cards, এই মাস আয়/খরচ/নেট) and WalletSwitcher (permitted list).
// The summary algorithm below mirrors App.jsx walletSummaries exactly
// (integer milliunits); source assertions at the end pin the render wiring
// so the mirror cannot silently drift from the shipped UI.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { seedV2LegacyContext } = require("./v2-fixture.js");

const log = [];
function step(name, detail) { log.push(`PASS ${name} — ${detail}`); }
function ok(res, label) { assert.equal(res.status, "SUCCESS", `${label}: ${JSON.stringify(res)}`); return res; }
function err(res, label) { assert.equal(res.status, "ERROR", `${label} should fail: ${JSON.stringify(res)}`); return res; }

const pad = (n) => String(n).padStart(2, "0");
const now = new Date();
const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const currentMonth = today.slice(0, 7);
const prev = new Date(now.getFullYear(), now.getMonth() - 1, 15);
const prevMonthDate = `${prev.getFullYear()}-${pad(prev.getMonth() + 1)}-15`;

// Mirror of App.jsx walletSummaries for one wallet.
function dashboardSummary(initial, walletId) {
  const accountsCents = {};
  (initial.accounts || [])
    .filter((a) => String(a.WalletID) === String(walletId))
    .forEach((a) => { accountsCents[a.AccountID] = Math.round(Number(a.OpeningBalance) * 1000); });
  let incomeCents = 0, expenseCents = 0;
  (initial.transactions || []).forEach((t) => {
    if (String(t.WalletID) !== String(walletId)) return;
    const cents = Math.round(Number(t.Amount) * 1000);
    const inMonth = typeof t.Date === "string" && t.Date.slice(0, 7) === currentMonth;
    if (t.Type === "Income" && inMonth) incomeCents += cents;
    if (t.Type === "Expense" && inMonth) expenseCents += cents;
    const delta = t.Type === "Income" ? cents : t.Type === "Expense" ? -cents : null;
    if (t.Account && delta !== null) {
      accountsCents[t.Account] = (accountsCents[t.Account] || 0) + delta;
    }
  });
  const accounts = Object.fromEntries(
    Object.entries(accountsCents).map(([id, c]) => [id, c / 1000]));
  return {
    accounts,
    totalBalance: Object.values(accountsCents).reduce((s, v) => s + v, 0) / 1000,
    income: incomeCents / 1000,
    expense: expenseCents / 1000,
  };
}

function accountsByName(initial, walletId) {
  return Object.fromEntries(
    (initial.accounts || [])
      .filter((a) => String(a.WalletID) === String(walletId))
      .map((a) => [a.Name, a]));
}

test("DEMO DASHBOARD: new wallet shows with all accounts + exact money", () => {
  const ctx = seedV2LegacyContext(); // W001 BDT Cash 1000 Bank 5000; W002 0/0

  // ---- Create wallet: Cash 2000 + Bank 8000 + Pocket 300 = 10300 ----
  const created = ok(ctx.addWallet("Demo Dashboard", "BDT", null, null, "admin", [
    { name: "Cash", accountTypeId: "AT-CASH", openingBalance: 2000 },
    { name: "Bank", accountTypeId: "AT-BANK", openingBalance: 8000 },
    { name: "Pocket", accountTypeId: "AT-CASH", openingBalance: 300 },
  ]), "create Demo Dashboard wallet");
  const W = created.walletId;
  assert.ok(W, "walletId returned");
  step("wallet create", `${W} Cash 2000 + Bank 8000 + Pocket 300 BDT`);

  // ---- Admin dashboard data ----
  let initial = ok(ctx.getInitialData("admin"), "admin getInitialData");
  const adminWallet = initial.wallets.find((w) => w.WalletID === W);
  assert.ok(adminWallet, "new wallet in admin dashboard wallet list");
  assert.equal(adminWallet.WalletName, "Demo Dashboard");
  assert.equal(adminWallet.Currency, "BDT");
  assert.equal(adminWallet.Status, "Active");
  let byName = accountsByName(initial, W);
  assert.deepEqual(Object.keys(byName).sort(), ["Bank", "Cash", "Pocket"],
    "ALL 3 accounts in dashboard payload");
  assert.equal(byName.Cash.OpeningBalance, 2000);
  assert.equal(byName.Bank.OpeningBalance, 8000);
  assert.equal(byName.Pocket.OpeningBalance, 300);
  assert.ok(Object.values(byName).every((a) => a.Status === "Active" && a.Currency === "BDT"));
  let summary = dashboardSummary(initial, W);
  assert.equal(summary.accounts[byName.Cash.AccountID], 2000);
  assert.equal(summary.accounts[byName.Bank.AccountID], 8000);
  assert.equal(summary.accounts[byName.Pocket.AccountID], 300);
  assert.equal(summary.totalBalance, 10300, "total = 2000+8000+300");
  assert.equal(summary.totalBalance,
    Object.values(summary.accounts).reduce((s, v) => s + v, 0), "total = sum of accounts");
  assert.equal(summary.income, 0); assert.equal(summary.expense, 0);
  step("admin dashboard", "wallet + Cash 2000/Bank 8000/Pocket 300, total 10300, month 0/0");

  // ---- Permitted USER sees it; non-permitted user does not ----
  ok(ctx.addUser("Rafi User", "rafi", "rafi1234", "User",
    ["VIEW_DASHBOARD", "VIEW_TRANSACTIONS", "ADD_INCOME", "ADD_EXPENSE"], [W], "admin"),
    "create permitted rafi");
  ok(ctx.addUser("Out Sider", "outsider", "out12345", "User",
    ["VIEW_DASHBOARD", "VIEW_TRANSACTIONS"], ["W001"], "admin"),
    "create non-permitted outsider");

  const rafiInitial = ok(ctx.getInitialData("rafi"), "rafi getInitialData");
  assert.deepEqual(rafiInitial.wallets.map((w) => w.WalletID), [W],
    "rafi dashboard list = only the new wallet");
  assert.equal(Object.keys(accountsByName(rafiInitial, W)).length, 3);
  assert.equal(dashboardSummary(rafiInitial, W).totalBalance, 10300);
  step("permitted USER dashboard", "rafi sees new wallet, 3 accounts, total 10300");

  const outInitial = ok(ctx.getInitialData("outsider"), "outsider getInitialData");
  assert.ok(!outInitial.wallets.some((w) => w.WalletID === W),
    "outsider must NOT see new wallet");
  assert.equal(Object.keys(accountsByName(outInitial, W)).length, 0,
    "outsider gets no accounts of new wallet");
  step("non-permitted USER dashboard", "outsider (W001 only) sees no trace of new wallet/accounts");

  // ---- Income/expense update dashboard numbers ----
  ok(ctx.addCategory("Salary", "Income", "admin"), "category Salary");
  ok(ctx.addCategory("Food", "Expense", "admin"), "category Food");
  const cashId = byName.Cash.AccountID, bankId = byName.Bank.AccountID, pocketId = byName.Pocket.AccountID;
  ok(ctx.addTransaction({ user: "rafi", type: "Income", walletId: W, account: bankId,
    amount: 3000, date: today, sourceCategory: "Salary", clientId: "dash-inc-1" }), "income 3000 Bank");
  ok(ctx.addTransaction({ user: "rafi", type: "Expense", walletId: W, account: cashId,
    amount: 450.50, date: today, sourceCategory: "Food", clientId: "dash-exp-1" }), "expense 450.50 Cash");
  // Previous-month income: balance moves, current-month figures must not.
  ok(ctx.addTransaction({ user: "admin", type: "Income", walletId: W, account: pocketId,
    amount: 1000, date: prevMonthDate, sourceCategory: "Salary", clientId: "dash-inc-prev" }),
    "prev-month income 1000 Pocket");

  initial = ok(ctx.getInitialData("admin"), "admin getInitialData after txns");
  summary = dashboardSummary(initial, W);
  assert.equal(summary.accounts[cashId], 1549.50, "Cash 2000-450.50");
  assert.equal(summary.accounts[bankId], 11000, "Bank 8000+3000");
  assert.equal(summary.accounts[pocketId], 1300, "Pocket 300+1000");
  assert.equal(summary.totalBalance, 13849.50, "total 1549.50+11000+1300");
  assert.equal(summary.income, 3000, "month income excludes prev-month 1000");
  assert.equal(summary.expense, 450.50);
  assert.equal(summary.income - summary.expense, 2549.50, "month net");
  // Backend ledger agrees with dashboard math.
  assert.equal(ctx.getAccountBalance_(W, cashId), 1549.50);
  assert.equal(ctx.getAccountBalance_(W, bankId), 11000);
  assert.equal(ctx.getAccountBalance_(W, pocketId), 1300);
  step("dashboard after income/expense",
    `Cash 1549.50 Bank 11000 Pocket 1300 total 13849.50; month আয় 3000 খরচ 450.50 নেট 2549.50 (${currentMonth})`);

  const rafiAfter = ok(ctx.getInitialData("rafi"), "rafi after txns");
  assert.equal(dashboardSummary(rafiAfter, W).totalBalance, 13849.50);
  const outAfter = ok(ctx.getInitialData("outsider"), "outsider after txns");
  assert.ok(!(outAfter.transactions || []).some((t) => String(t.WalletID) === String(W)),
    "outsider receives no transactions of new wallet");
  step("dashboard visibility after txns", "rafi total 13849.50; outsider still sees nothing");

  // ---- Switcher list includes the new wallet ----
  assert.ok(initial.wallets.length > 1, "admin has >1 wallet -> switcher shown");
  assert.ok(initial.wallets.some((w) => w.WalletID === W), "switcher list includes new wallet");
  assert.equal(rafiAfter.wallets.length, 1, "rafi single wallet -> label only, no switch button");
  ok(ctx.updateUserWalletAccess("rafi", [W, "W001"], "admin"), "grant rafi W001");
  const rafiTwo = ok(ctx.getInitialData("rafi"), "rafi two wallets");
  assert.equal(rafiTwo.wallets.length, 2, "rafi now >1 wallet -> switcher shown");
  assert.ok(rafiTwo.wallets.some((w) => w.WalletID === W));
  step("wallet switcher list", `admin ${initial.wallets.length} wallets incl. new; rafi 1 -> 2 after grant`);

  // ---- Single-account edge ----
  const solo = ok(ctx.addWallet("Demo Solo", "BDT", null, null, "admin", [
    { name: "Cash", accountTypeId: "AT-CASH", openingBalance: 750 },
  ]), "create single-account wallet");
  initial = ok(ctx.getInitialData("admin"), "admin after solo");
  assert.ok(initial.wallets.some((w) => w.WalletID === solo.walletId));
  const soloAccounts = accountsByName(initial, solo.walletId);
  assert.deepEqual(Object.keys(soloAccounts), ["Cash"]);
  const soloSummary = dashboardSummary(initial, solo.walletId);
  assert.equal(soloSummary.accounts[soloAccounts.Cash.AccountID], 750);
  assert.equal(soloSummary.totalBalance, 750);
  step("single-account wallet", "Demo Solo Cash 750, total 750, 1 account card");

  // ---- Zero-account edges ----
  const noAccounts = err(ctx.addWallet("Demo Empty", "BDT", null, null, "admin", []),
    "zero-account wallet create");
  assert.equal(noAccounts.code, "INVALID_ACCOUNTS");
  const nullAccounts = err(ctx.addWallet("Demo Empty2", "BDT", null, null, "admin", null),
    "null-accounts wallet create");
  assert.equal(nullAccounts.code, "INITIAL_ACCOUNT_REQUIRED");
  ok(ctx.addUser("No Wallet", "nowallet", "no123456", "User", ["VIEW_DASHBOARD"], [], "admin"),
    "create zero-wallet user");
  const noneInitial = ok(ctx.getInitialData("nowallet"), "zero-wallet getInitialData");
  assert.deepEqual(noneInitial.wallets, [], "zero permitted wallets -> empty dashboard list");
  assert.deepEqual(noneInitial.accounts, [], "zero permitted wallets -> no accounts");
  step("zero-account / zero-wallet edges",
    "create with [] refused INVALID_ACCOUNTS, null refused INITIAL_ACCOUNT_REQUIRED; zero-wallet user gets empty lists");

  // ---- Frontend render wiring (source pins) ----
  const src = (p) => fs.readFileSync(path.join(__dirname, "..", "..", p), "utf8");
  const dashboard = src("src/pages/DashboardView.jsx");
  const card = src("src/components/WalletCard.jsx");
  const app = src("src/App.jsx");
  assert.match(dashboard, /wallets\.map/, "DashboardView renders all wallets (old UI)");
  assert.match(dashboard, /walletSummaries\[wallet\.WalletID\]/, "DashboardView passes summary to WalletCard");
  assert.match(dashboard, /কোনো Wallet পাওয়া যায়নি/, "zero-wallet empty state exists");
  assert.match(card, /accountIds\.map/, "WalletCard renders a card per account");
  assert.match(card, /summary\.totalBalance/, "WalletCard shows total balance");
  assert.match(card, /summary\?\.accounts\?\.\[id\]/, "WalletCard shows per-account balance");
  assert.match(card, /summary\.income/, "WalletCard shows month income");
  assert.match(card, /summary\.expense/, "WalletCard shows month expense");
  assert.doesNotMatch(app, /WalletSwitcher/, "old UI has no wallet switcher");
  assert.match(app, /a\.OpeningBalance/, "App summary seeds from account opening balances");
  step("frontend render wiring", "DashboardView/WalletCard/App summary pins present, no switcher");

  console.log("\n=== DEMO DASHBOARD SUMMARY ===\n" + log.join("\n"));
});
