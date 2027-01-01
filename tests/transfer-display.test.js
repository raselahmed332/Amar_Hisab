import test from "node:test";
import assert from "node:assert/strict";
import { transferDisplay, counterpartMap, findCounterpart } from "../src/utils/transferDisplay.js";

const names = { W1: { A1: "Cash", A2: "Sab Bank", A3: "Barq" }, W2: { A1: "Bkash" } };
const resolveAccountName = (walletId, accountId) => names[walletId]?.[accountId] || String(accountId || "");
const isCash = (walletId, accountId, hint) =>
  (accountId ? resolveAccountName(walletId, accountId) : hint) === "Cash";
const opts = { resolveAccountName, isCash };

const bank = (type, account, vendor) => ({
  ID: type === "Transfer Out" ? "x_1" : "x_2", Type: type, WalletID: "W1",
  WalletName: "Saudi Personal", Account: account,
  SourceCategory: "Bank Operation", WhereVendor: vendor,
});

test("cash -> bank = Deposit, both legs, no From/To words", () => {
  assert.deepEqual(transferDisplay(bank("Transfer Out", "A1", "To Sab Bank"), opts),
    { title: "Bank Operation", badge: "Deposit", kind: "bank", subtitle: "Saudi Personal • Cash → Sab Bank" });
  assert.deepEqual(transferDisplay(bank("Transfer In", "A2", "From Cash"), opts),
    { title: "Bank Operation", badge: "Deposit", kind: "bank", subtitle: "Saudi Personal • Sab Bank ← Cash" });
});

test("bank -> cash = Withdraw, both legs", () => {
  assert.deepEqual(transferDisplay(bank("Transfer Out", "A2", "To Cash"), opts),
    { title: "Bank Operation", badge: "Withdraw", kind: "bank", subtitle: "Saudi Personal • Sab Bank → Cash" });
  assert.deepEqual(transferDisplay(bank("Transfer In", "A1", "From Sab Bank"), opts),
    { title: "Bank Operation", badge: "Withdraw", kind: "bank", subtitle: "Saudi Personal • Cash ← Sab Bank" });
});

test("non-cash account -> account same wallet = Transfer", () => {
  assert.deepEqual(transferDisplay(bank("Transfer Out", "A2", "To Barq"), opts),
    { title: "Bank Operation", badge: "Transfer", kind: "bank", subtitle: "Saudi Personal • Sab Bank → Barq" });
  assert.deepEqual(transferDisplay(bank("Transfer In", "A3", "From Sab Bank"), opts),
    { title: "Bank Operation", badge: "Transfer", kind: "bank", subtitle: "Saudi Personal • Barq ← Sab Bank" });
});

test("wallet -> wallet = Transfer with both accounts via counterpart", () => {
  const out = { ID: "y_OUT", Type: "Transfer Out", WalletID: "W1", WalletName: "Saudi Personal", Account: "A2", SourceCategory: "Transfer", WhereVendor: "Bangladesh Personal" };
  const inn = { ID: "y_IN", Type: "Transfer In", WalletID: "W2", WalletName: "Bangladesh Personal", Account: "A1", SourceCategory: "Transfer", WhereVendor: "Saudi Personal" };
  const byId = counterpartMap([out, inn]);
  assert.deepEqual(transferDisplay(out, { ...opts, counterpart: findCounterpart(byId, out) }),
    { title: "Transfer", badge: "Transfer Out", kind: "transfer", subtitle: "Saudi Personal • Sab Bank → Bangladesh Personal • Bkash" });
  assert.deepEqual(transferDisplay(inn, { ...opts, counterpart: findCounterpart(byId, inn) }),
    { title: "Transfer", badge: "Transfer In", kind: "transfer", subtitle: "Bangladesh Personal • Bkash ← Saudi Personal • Sab Bank" });
  // Counterpart not loaded: other wallet only, never invented account.
  assert.equal(transferDisplay(out, opts).subtitle, "Saudi Personal • Sab Bank → Bangladesh Personal");
});

test("non-transfer rows are not relabelled", () => {
  assert.equal(transferDisplay({ Type: "Expense", SourceCategory: "Food" }, opts), null);
  assert.equal(transferDisplay({ Type: "Transfer Out", SourceCategory: "Loan" }, opts), null);
});
