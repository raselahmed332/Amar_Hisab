import test from "node:test";
import assert from "node:assert/strict";

import {
  buildOptimisticTransactions,
  applyOptimisticUpdate,
  applyOptimisticDelete,
  applyPendingTransactionEntries,
  upsertTransactions,
} from "../src/utils/offlineTransactions.js";

const wallets = [
  { WalletID: "W1", WalletName: "Cash Wallet", Currency: "BDT" },
  { WalletID: "W2", WalletName: "Bank Wallet", Currency: "BDT" },
];
const accounts = [
  { AccountID: "A1", WalletID: "W1", Name: "Cash" },
  { AccountID: "A2", WalletID: "W1", Name: "Bank" },
  { AccountID: "A3", WalletID: "W2", Name: "Main" },
];

function options(extra = {}) {
  return {
    id: "cid-1",
    username: "casey",
    wallets,
    accounts,
    // Deterministic clock/timezone so the assertions never depend on the
    // machine running the tests.
    createdLocallyAt: "2026-01-02T04:30:00.000Z",
    timezoneOffset: 360,
    transactionDateTime: "2026-01-02 12:30",
    ...extra,
  };
}

test("an offline expense becomes the same UPPER-CASE row shape the backend returns", () => {
  const rows = buildOptimisticTransactions({
    type: "Expense",
    walletId: "W1",
    account: "A1",
    amount: "125.50",
    date: "2026-01-02",
    sourceCategory: "Food",
    whereVendor: "Local shop",
    description: "Lunch",
    note: "team lunch",
    user: "casey",
  }, options());

  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    ID: "cid-1",
    ClientID: "cid-1",
    Type: "Expense",
    WalletID: "W1",
    WalletName: "Cash Wallet",
    Account: "A1",
    Amount: 125.5,
    Date: "2026-01-02",
    TransactionDateTime: "2026-01-02 12:30",
    CreatedLocallyAt: "2026-01-02T04:30:00.000Z",
    TimezoneOffset: 360,
    SyncStatus: "Pending",
    SyncedAt: "",
    ServerReceivedAt: "",
    Currency: "BDT",
    SourceCategory: "Food",
    WhereVendor: "Local shop",
    Description: "Lunch",
    Note: "team lunch",
    User: "casey",
    Timestamp: rows[0].Timestamp,
    Offline: true,
  });
  assert.equal(typeof rows[0].Amount, "number");
  assert.ok(rows[0].Timestamp);
});

test("the business date stays separate from the local creation time and sync state", () => {
  const rows = buildOptimisticTransactions(
    {
      type: "Expense",
      walletId: "W1",
      amount: 10,
      date: "2026-10-10",
      sourceCategory: "Food",
    },
    { wallets, accounts, username: "casey", id: "late-sync-1" },
  );

  assert.equal(rows.length, 1);
  // Reports must use the original business date, even when the row only
  // reaches the server a week later.
  assert.equal(rows[0].Date, "2026-10-10");
  assert.ok(rows[0].TransactionDateTime.startsWith("2026-10-10 "));
  assert.equal(rows[0].ClientID, "late-sync-1");
  assert.equal(rows[0].SyncStatus, "Pending");
  assert.equal(rows[0].SyncedAt, "");
  assert.equal(rows[0].ServerReceivedAt, "");
  assert.equal(typeof rows[0].CreatedLocallyAt, "string");
  assert.ok(Number.isFinite(rows[0].TimezoneOffset));
});

test("an offline edit puts the row back into the pending sync state", () => {
  const base = buildOptimisticTransactions(
    { type: "Expense", walletId: "W1", amount: 10, date: "2026-10-10" },
    options({ id: "edit-1" }),
  );
  const confirmed = [{ ...base[0], SyncStatus: "Synced", SyncedAt: "2026-10-11T00:00:00.000Z" }];
  const updated = applyOptimisticUpdate(confirmed, { id: "edit-1", amount: 12 }, options());

  assert.equal(updated[0].Amount, 12);
  assert.equal(updated[0].SyncStatus, "Pending");
  assert.equal(updated[0].SyncedAt, "");
});

test("an offline transfer produces the backend's _OUT/_IN pair", () => {
  const rows = buildOptimisticTransactions({
    type: "Transfer",
    fromWalletId: "W1",
    toWalletId: "W2",
    fromAccount: "A1",
    toAccount: "A3",
    fromAmount: "100",
    toAmount: "95",
    date: "2026-01-03",
    note: "move money",
    user: "casey",
  }, options({ id: "cid-2" }));

  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.ID), ["cid-2_OUT", "cid-2_IN"]);
  assert.deepEqual(rows.map((row) => row.Type), ["Transfer Out", "Transfer In"]);
  assert.deepEqual(rows.map((row) => row.Amount), [100, 95]);
  assert.deepEqual(rows.map((row) => row.WalletID), ["W1", "W2"]);
  assert.deepEqual(rows.map((row) => row.WalletName), ["Cash Wallet", "Bank Wallet"]);
  assert.deepEqual(rows.map((row) => row.Account), ["A1", "A3"]);
  assert.deepEqual(rows.map((row) => row.SourceCategory), ["Transfer", "Transfer"]);
  assert.deepEqual(rows.map((row) => row.WhereVendor), ["Bank Wallet", "Cash Wallet"]);
  assert.equal(rows[0].Description, "Transfer to Bank Wallet");
  assert.equal(rows[1].Description, "Transfer from Cash Wallet");
  assert.equal(rows[0].Offline, true);
  assert.equal(rows[1].Offline, true);
});

test("an offline bank operation produces the backend's _1/_2 pair", () => {
  const rows = buildOptimisticTransactions({
    type: "Bank Operation",
    walletId: "W1",
    fromAccount: "A1",
    toAccount: "A2",
    amount: "50",
    date: "2026-01-04",
    user: "casey",
  }, options({ id: "cid-3" }));

  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.ID), ["cid-3_1", "cid-3_2"]);
  assert.deepEqual(rows.map((row) => row.Type), ["Transfer Out", "Transfer In"]);
  assert.deepEqual(rows.map((row) => row.Account), ["A1", "A2"]);
  assert.deepEqual(rows.map((row) => row.SourceCategory), ["Bank Operation", "Bank Operation"]);
  assert.deepEqual(rows.map((row) => row.Amount), [50, 50]);
  assert.deepEqual(rows.map((row) => row.WhereVendor), ["To Bank", "From Cash"]);
});

test("Bank Operation never invents Cash/Bank accounts when none were selected", () => {
  const rows = buildOptimisticTransactions({
    type: "Bank Withdraw",
    walletId: "W1",
    amount: "10",
    date: "2026-01-05",
    user: "casey",
  }, options({ id: "cid-4" }));

  assert.deepEqual(rows.map((row) => row.Account), ["", ""]);
  assert.equal(rows.some((row) => row.Account === "Cash" || row.Account === "Bank"), false);
});

test("an optimistic row is only built when a stable client id exists", () => {
  assert.deepEqual(buildOptimisticTransactions({ type: "Expense" }, {}), []);
  assert.deepEqual(buildOptimisticTransactions(null, options()), []);
});

test("an offline edit updates the visible row and keeps the numeric amount", () => {
  const [original] = buildOptimisticTransactions({
    type: "Expense",
    walletId: "W1",
    account: "A1",
    amount: "10",
    date: "2026-01-02",
    description: "Old",
  }, options());

  const updated = applyOptimisticUpdate([original], {
    id: "cid-1",
    amount: "12.75",
    description: "New",
    date: "2026-02-02",
  });

  assert.equal(updated.length, 1);
  assert.equal(updated[0].Amount, 12.75);
  assert.equal(updated[0].Description, "New");
  assert.equal(updated[0].Date, "2026-02-02");
  assert.equal(updated[0].Offline, true);
});

test("editing either side of a transfer updates both sides of the pair", () => {
  const rows = buildOptimisticTransactions({
    type: "Transfer",
    fromWalletId: "W1",
    toWalletId: "W2",
    fromAccount: "A1",
    toAccount: "A3",
    fromAmount: "100",
    toAmount: "95",
    date: "2026-01-03",
  }, options({ id: "cid-2" }));

  const updated = applyOptimisticUpdate(rows, {
    id: "cid-2_OUT",
    fromAmount: "80",
    toAmount: "75",
    description: "Adjusted",
  });

  assert.deepEqual(updated.map((row) => row.Amount), [80, 75]);
  assert.deepEqual(updated.map((row) => row.Description), ["Adjusted", "Adjusted"]);
});

test("deleting one side of a pair removes both rows locally", () => {
  const rows = buildOptimisticTransactions({
    type: "Transfer",
    fromWalletId: "W1",
    toWalletId: "W2",
    fromAccount: "A1",
    toAccount: "A3",
    fromAmount: "100",
    date: "2026-01-03",
  }, options({ id: "cid-2" }));

  assert.deepEqual(applyOptimisticDelete(rows, "cid-2_OUT"), []);
  assert.deepEqual(applyOptimisticDelete(rows, "cid-2_IN"), []);
});

test("pending queue entries replay in mutation order and only for this user and wallets", () => {
  const base = [{
    ID: "server-1",
    Type: "Expense",
    WalletID: "W1",
    Account: "A1",
    Amount: 5,
    Date: "2026-01-01",
    Currency: "BDT",
  }];
  const entries = [
    {
      id: "op-1",
      operation: "addTransaction",
      actor: "casey",
      createdAt: "2026-01-02T00:00:00.000Z",
      payload: { type: "Expense", walletId: "W1", account: "A1", amount: "10", date: "2026-01-02", clientId: "cid-a" },
    },
    {
      id: "op-2",
      operation: "updateTransaction",
      actor: "casey",
      createdAt: "2026-01-02T00:01:00.000Z",
      payload: { id: "cid-a", amount: "20", description: "Updated" },
    },
    {
      id: "op-3",
      operation: "addTransaction",
      actor: "other",
      createdAt: "2026-01-02T00:02:00.000Z",
      payload: { type: "Expense", walletId: "W1", account: "A1", amount: "99", date: "2026-01-02", clientId: "cid-b" },
    },
    {
      id: "op-4",
      operation: "addTransaction",
      actor: "casey",
      createdAt: "2026-01-02T00:03:00.000Z",
      payload: { type: "Expense", walletId: "W2", account: "A3", amount: "77", date: "2026-01-02", clientId: "cid-c" },
    },
    {
      id: "op-5",
      operation: "addTransaction",
      actor: "casey",
      createdAt: "2026-01-02T00:04:00.000Z",
      payload: { type: "Transfer", fromWalletId: "W1", toWalletId: "W2", fromAccount: "A1", toAccount: "A3", fromAmount: "9", date: "2026-01-02", clientId: "cid-d" },
    },
  ];

  const result = applyPendingTransactionEntries(base, entries, {
    username: "casey",
    wallets: [wallets[0]],
    accounts,
  });

  assert.deepEqual(result.map((row) => row.ID), ["server-1", "cid-a"]);
  assert.equal(result.find((row) => row.ID === "cid-a").Amount, 20);
  assert.equal(result.find((row) => row.ID === "cid-a").Description, "Updated");
});

test("a pending delete removes the queued add after a restart", () => {
  const base = [];
  const entries = [
    {
      id: "op-1",
      operation: "addTransaction",
      actor: "casey",
      createdAt: "2026-01-02T00:00:00.000Z",
      payload: { type: "Expense", walletId: "W1", account: "A1", amount: "10", date: "2026-01-02", clientId: "cid-a" },
    },
    {
      id: "op-2",
      operation: "deleteTransaction",
      actor: "casey",
      createdAt: "2026-01-02T00:01:00.000Z",
      payload: { id: "cid-a", walletId: "W1" },
    },
  ];

  assert.deepEqual(applyPendingTransactionEntries(base, entries, {
    username: "casey",
    wallets,
    accounts,
  }), []);
});

test("server rows replace their optimistic row by ID instead of duplicating it", () => {
  const optimistic = buildOptimisticTransactions({
    type: "Expense",
    walletId: "W1",
    account: "A1",
    amount: "10",
    date: "2026-01-02",
  }, options());

  const serverRow = {
    ID: "cid-1",
    Type: "Expense",
    WalletID: "W1",
    Account: "A1",
    Amount: 10,
    Date: "2026-01-02",
    Currency: "BDT",
    Offline: false,
  };
  const merged = upsertTransactions(optimistic, [serverRow]);

  assert.equal(merged.length, 1);
  assert.equal(merged[0], serverRow);
});
