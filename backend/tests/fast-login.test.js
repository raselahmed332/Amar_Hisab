"use strict";

// Fast login (scope 1+2): windowed getInitialData + authoritative server
// walletSummaries + cursor-paginated getTransactionsPage. Mock harness only.

const test = require("node:test");
const assert = require("node:assert");
const { seedV2LegacyContext, addUser, walletSheet } = require("./v2-fixture.js");

function isoDaysAgo(days) {
  const d = new Date(Date.now() - days * 86400000);
  return d.toISOString().slice(0, 10);
}
function seedRows(ctx, walletId, rows) {
  const sheet = walletSheet(ctx, walletId, "Transactions");
  rows.forEach((r) => sheet.appendRow(r));
  ctx.cacheClear_("txns");
}
function row(id, date, type, account, amount, desc) {
  return [id, date, type, "BDT", account, type === "Income" ? "Salary" : "Food",
    "", desc || ("seed " + id), amount, "", "admin", "01-Jan-2026 00:00"];
}

test("fast login: 5000 old txns windowed out, payload shrinks, summary exact vs full", () => {
  const ctx = seedV2LegacyContext(); // W001 Cash 1000 Bank 5000, W002 0/0
  const rows = [];
  let oldIncome = 0, oldExpense = 0;
  for (let i = 0; i < 5000; i++) {
    const income = i % 2 === 0;
    const amount = income ? 10 : 3;
    if (income) oldIncome += amount; else oldExpense += amount;
    rows.push(row("old-" + i, isoDaysAgo(400 + (i % 300)), income ? "Income" : "Expense",
      i % 3 === 0 ? "Bank" : "Cash", amount));
  }
  // Recent (current month) activity.
  const today = isoDaysAgo(0);
  rows.push(row("recent-1", today, "Income", "Bank", 2000));
  rows.push(row("recent-2", today, "Expense", "Cash", 250.5));
  seedRows(ctx, "W001", rows);

  const full = ctx.getInitialData("admin");
  assert.equal(full.status, "SUCCESS", full.message);
  assert.equal(full.transactions.length, 5002, "old client default = full history");
  assert.equal(full.transactionsMeta.totalCount, 5002);
  assert.equal(full.transactionsMeta.returnedCount, 5002);
  assert.equal(full.transactionsMeta.sinceDate, null);
  assert.equal(full.transactionsMeta.hasOlder, false);

  const fast = ctx.getInitialData("admin", { months: 3 });
  assert.equal(fast.status, "SUCCESS", fast.message);
  assert.equal(fast.transactions.length, 2, "only recent window returned");
  assert.deepEqual(fast.transactions.map((t) => t.ID).sort(), ["recent-1", "recent-2"]);
  assert.equal(fast.transactionsMeta.totalCount, 5002);
  assert.equal(fast.transactionsMeta.returnedCount, 2);
  assert.equal(fast.transactionsMeta.hasOlder, true);
  assert.match(fast.transactionsMeta.sinceDate, /^\d{4}-\d{2}-01$/);

  const fullBytes = Buffer.byteLength(JSON.stringify(full));
  const fastBytes = Buffer.byteLength(JSON.stringify(fast));
  console.log(`FASTLOGIN payload full=${fullBytes} windowed=${fastBytes} ` +
    `reduction=${Math.round((1 - fastBytes / fullBytes) * 100)}%`);
  assert.ok(fastBytes < fullBytes / 10, "windowed payload at least 10x smaller");

  // Authoritative summary: identical windowed vs full, exact milliunits.
  assert.deepEqual(fast.walletSummaries, full.walletSummaries);
  const s = fast.walletSummaries.W001;
  const expectedTotal = 6000 + oldIncome - oldExpense + 2000 - 250.5;
  assert.equal(s.totalBalance, expectedTotal);
  assert.equal(s.totalBalanceMilliunits, Math.round(expectedTotal * 1000));
  assert.equal(s.accounts.Cash + s.accounts.Bank, expectedTotal);
  assert.equal(s.income, 2000, "current-month income only");
  assert.equal(s.expense, 250.5, "current-month expense only");
  assert.equal(s.incomeMilliunits, 2000000);
  assert.equal(fast.walletSummaries.W002.totalBalance, 0);

  // sinceDate form + invalid options.
  const byDate = ctx.getInitialData("admin", { sinceDate: today });
  assert.equal(byDate.transactions.length, 2);
  assert.equal(ctx.getInitialData("admin", { months: 0 }).code, "INVALID_PARAMS");
  assert.equal(ctx.getInitialData("admin", { months: 2.5 }).code, "INVALID_PARAMS");
  assert.equal(ctx.getInitialData("admin", { sinceDate: "2026-13-01" }).code, "INVALID_PARAMS");
  assert.equal(ctx.getInitialData("admin", "months").code, "INVALID_PARAMS");
});

test("fast login: summary mirrors frontend rules (all delta types, unknown account)", () => {
  const ctx = seedV2LegacyContext();
  const today = isoDaysAgo(0);
  seedRows(ctx, "W001", [
    row("a1", today, "Transfer In", "Cash", 100),
    row("a2", today, "Transfer Out", "Cash", 40),
    row("a3", today, "Loan Out", "Bank", 500),
    row("a4", today, "Loan Repaid", "Bank", 200),
    row("a5", today, "Savings Deposit", "Bank", 300),
    row("a6", today, "Savings Payout", "Bank", 350),
    row("a7", today, "Shop Credit Payment", "Cash", 60),
    row("a8", today, "Income", "Pocket", 25), // account not in registry
    row("a9", today, "Mystery Type", "Cash", 999), // no balance effect
    row("a10", today, "Income", "", 777), // no account: month income, no balance
  ]);
  const s = ctx.getInitialData("admin", { months: 1 }).walletSummaries.W001;
  assert.equal(s.accounts.Cash, 1000 + 100 - 40 - 60);
  assert.equal(s.accounts.Bank, 5000 - 500 + 200 - 300 + 350);
  assert.equal(s.accounts.Pocket, 25);
  assert.equal(s.totalBalance, 1000 + 4750 + 25);
  assert.equal(s.income, 802);
  assert.equal(s.expense, 0);
});

test("getTransactionsPage: cursor walk has no duplicates or misses, cap + search", () => {
  const ctx = seedV2LegacyContext();
  const rows = [];
  // 250 rows, many sharing dates, ids not in sheet order.
  for (let i = 0; i < 250; i++) {
    const day = String((i % 10) + 1).padStart(2, "0");
    rows.push(row("p-" + String(249 - i).padStart(3, "0"), "2025-06-" + day,
      i % 2 ? "Expense" : "Income", "Cash", 5, i % 25 === 0 ? "needle item" : "plain"));
  }
  seedRows(ctx, "W001", rows);
  seedRows(ctx, "W002", [row("other-1", "2025-06-05", "Income", "Cash", 9)]);

  const seen = [];
  let cursor = {};
  let pages = 0;
  while (true) {
    const page = ctx.getTransactionsPage("admin", { walletId: "W001", limit: 60, ...cursor });
    assert.equal(page.status, "SUCCESS", page.message);
    assert.equal(page.totalCount, 250);
    seen.push(...page.transactions.map((t) => t.ID));
    pages++;
    if (!page.hasMore) {
      assert.equal(page.nextCursor, null);
      break;
    }
    cursor = page.nextCursor;
    assert.ok(pages < 10, "pagination terminates");
  }
  assert.equal(seen.length, 250);
  assert.equal(new Set(seen).size, 250, "no duplicates");
  // Stable order: date desc, id desc within a date.
  const first = ctx.getTransactionsPage("admin", { walletId: "W001", limit: 5 });
  assert.ok(first.transactions.every((t) => t.Date === "2025-06-10"));

  // Limit cap 200.
  const capped = ctx.getTransactionsPage("admin", { walletId: "W001", limit: 999 });
  assert.equal(capped.limit, 200);
  assert.equal(capped.transactions.length, 200);
  assert.equal(capped.hasMore, true);

  // Search across fields, scoped to wallet.
  const found = ctx.getTransactionsPage("admin", { walletId: "W001", search: "NEEDLE", limit: 200 });
  assert.equal(found.totalCount, 10);
  assert.ok(found.transactions.every((t) => t.Description === "needle item"));

  // No walletId: all active accessible wallets.
  const all = ctx.getTransactionsPage("admin", { limit: 200 });
  assert.equal(all.totalCount, 251);

  // beforeDate only / beforeId only.
  const before = ctx.getTransactionsPage("admin", { walletId: "W001", beforeDate: "2025-06-03", limit: 200 });
  assert.ok(before.transactions.every((t) => t.Date < "2025-06-03"));
  assert.equal(before.totalCount, 250);
  const byId = ctx.getTransactionsPage("admin",
    { walletId: "W001", beforeId: first.transactions[0].ID, limit: 200 });
  assert.ok(!byId.transactions.some((t) => t.ID === first.transactions[0].ID));
  assert.equal(ctx.getTransactionsPage("admin", { beforeId: "nope" }).code, "INVALID_PARAMS");
  assert.equal(ctx.getTransactionsPage("admin", { beforeDate: "06/01/2025" }).code, "INVALID_PARAMS");
});

test("getTransactionsPage: permission and wallet-access denial", () => {
  const ctx = seedV2LegacyContext();
  seedRows(ctx, "W001", [row("x1", "2025-06-01", "Income", "Cash", 10)]);
  seedRows(ctx, "W002", [row("x2", "2025-06-01", "Income", "Cash", 20)]);
  addUser(ctx, "rafi", "User", ["W001"], JSON.stringify(["VIEW_TRANSACTIONS"]));
  // No wallet access => no effective permissions (DEFAULT_WALLET_ACTIONS only
  // apply with access), so VIEW_TRANSACTIONS is denied.
  addUser(ctx, "noperm", "User", [], JSON.stringify([]));

  const own = ctx.getTransactionsPage("rafi", { limit: 50 });
  assert.equal(own.status, "SUCCESS", own.message);
  assert.deepEqual(own.transactions.map((t) => t.ID), ["x1"], "only accessible wallet rows");

  const denied = ctx.getTransactionsPage("rafi", { walletId: "W002" });
  assert.equal(denied.status, "ERROR");
  assert.equal(denied.code, "WALLET_ACCESS_DENIED");

  const noPerm = ctx.getTransactionsPage("noperm", {});
  assert.equal(noPerm.status, "ERROR");
  assert.equal(noPerm.code, "PERMISSION_DENIED");

  // Windowed initial data is equally scoped.
  const initial = ctx.getInitialData("rafi", { months: 36 });
  assert.deepEqual(Object.keys(initial.walletSummaries), ["W001"]);
});
