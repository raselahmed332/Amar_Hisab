import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  mergeTransactions, normalizeServerSummaries, metaHasMoreOlder,
  oldestCursor, applySummaryDeltas, calculateWindowedBalancesAfter,
} from "../src/utils/fastLogin.js";

const txn = (ID, Date, Type, Amount, Account = "Cash", WalletID = "W1") =>
  ({ ID, Date, Type, Amount, Account, WalletID });

test("merge dedupes by id, incoming wins, newest first", () => {
  const merged = mergeTransactions(
    [txn("1", "2026-01-01", "Income", 100), txn("2", "2026-02-01", "Expense", 10)],
    [txn("2", "2026-02-01", "Expense", 25), txn("0", "2025-12-01", "Income", 500)],
  );
  assert.deepEqual(merged.map((t) => t.ID), ["2", "1", "0"]);
  assert.equal(merged[0].Amount, 25);
});

test("normalize summaries map and array shapes", () => {
  const fromMap = normalizeServerSummaries({ W1: { totalBalance: 900, accounts: { Cash: 400, Bank: 500 }, income: 100, expense: 40 } });
  assert.equal(fromMap.W1.totalBalance, 900);
  const fromArray = normalizeServerSummaries([{ WalletID: "W1", accounts: [{ AccountID: "Cash", balance: 400 }] }]);
  assert.equal(fromArray.W1.totalBalance, 400);
  assert.equal(normalizeServerSummaries(null), null);
});

test("meta + cursor", () => {
  assert.equal(metaHasMoreOlder({ windowed: true, hasMoreOlder: true }, "W1"), true);
  assert.equal(metaHasMoreOlder({ perWallet: { W1: { hasMore: false } } }, "W1"), false);
  assert.equal(metaHasMoreOlder(null, "W1"), false);
  const cursor = oldestCursor([txn("2", "2026-02-01", "Income", 1), txn("1", "2026-01-01", "Income", 1)], "W1");
  assert.deepEqual(cursor, { beforeDate: "2026-01-01", beforeId: "1" });
});

test("summary deltas: optimistic add/edit/delete stay exact, older page zero delta", () => {
  const server = { W1: { totalBalance: 10000, accounts: { Cash: 10000 }, income: 1000, expense: 200 } };
  const base = [txn("1", "2026-12-05", "Income", 1000), txn("2", "2026-12-06", "Expense", 200)];
  // add expense 300 this month
  let out = applySummaryDeltas(server, base, [...base, txn("3", "2026-12-07", "Expense", 300)], "2026-12");
  assert.equal(out.W1.totalBalance, 9700);
  assert.equal(out.W1.expense, 500);
  // edit expense 200 -> 250
  out = applySummaryDeltas(server, base, [base[0], txn("2", "2026-12-06", "Expense", 250)], "2026-12");
  assert.equal(out.W1.totalBalance, 9950);
  // delete income
  out = applySummaryDeltas(server, base, [base[1]], "2026-12");
  assert.equal(out.W1.totalBalance, 9000);
  assert.equal(out.W1.income, 0);
  // older page added to base AND current: no change
  const older = txn("0", "2025-01-01", "Income", 5000);
  out = applySummaryDeltas(server, [...base, older], [...base, older], "2026-12");
  assert.equal(out.W1.totalBalance, 10000);
});

test("windowed balance-after seeds from server current balance", () => {
  const server = { W1: { totalBalance: 10800, accounts: { Cash: 10800 }, income: 0, expense: 0 } };
  const rows = [txn("2", "2026-12-06", "Expense", 200), txn("1", "2026-12-05", "Income", 1000)];
  const map = calculateWindowedBalancesAfter(rows, server);
  assert.equal(map.get(rows[1]), 11000); // 10000 before window +1000
  assert.equal(map.get(rows[0]), 10800);
});

test("App wiring: windowed login, cache-first, load older, updating indicator", () => {
  const app = fs.readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
  assert.match(app, /getInitialData\(username, \{ months: INITIAL_MONTHS \}\)/);
  assert.match(app, /আপডেট হচ্ছে/);
  assert.match(app, /onLoadOlder=\{loadOlderTransactions\}/);
  assert.match(app, /applySummaryDeltas/);
  const view = fs.readFileSync(new URL("../src/pages/TransactionsView.jsx", import.meta.url), "utf8");
  assert.match(view, /আরও পুরোনো লেনদেন/);
  const api = fs.readFileSync(new URL("../src/api.js", import.meta.url), "utf8");
  assert.match(api, /getTransactionsPage/);
});
