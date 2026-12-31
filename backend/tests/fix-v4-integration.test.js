"use strict";
// V4 integration fixes: A5 archived wallet read-only, A6 TAKEN-loan cancel
// overdraw guard, A7 future-dated shop market/payment, A11 creator
// auto-grant, A20 savings closure partial-write duplicate-credit guard.
const test = require("node:test");
const assert = require("node:assert");
const {
  seedV2LegacyContext, addUser, registerWallet, addAccountRow, walletSheet,
} = require("./v2-fixture.js");

function archive(ctx, walletId) {
  const res = ctx.updateWallet(walletId, null, "Archived", "admin");
  assert.equal(res.status, "SUCCESS", res.message);
  assert.equal(ctx.getWalletById_(walletId).Status, "Archived");
}
function assertArchived(res, label) {
  assert.equal(res.status, "ERROR", label + " must be refused: " + JSON.stringify(res));
  assert.equal(res.code, "WALLET_ARCHIVED", label + " code: " + JSON.stringify(res));
}
function txnRows(ctx, walletId) {
  const sheet = walletSheet(ctx, walletId, "Transactions");
  return sheet._rows().slice(1).filter((r) => r[0]);
}
function countTxnId(ctx, walletId, id) {
  return txnRows(ctx, walletId).filter((r) => String(r[0]) === String(id)).length;
}

// ---------------------------------------------------------------- A5: txn
test("A5 archived wallet: txn/bank/transfer/account mutations refused, reads + restore + access + backup still work", () => {
  const ctx = seedV2LegacyContext(); // W001 Cash 1000 Bank 5000, W002 0/0
  addUser(ctx, "reader", "User", ["W001"], JSON.stringify(["ADD_INCOME"]));
  assert.equal(ctx.addTransaction({
    user: "admin", type: "Income", walletId: "W001", account: "Cash",
    amount: 100, date: "2026-01-10", clientId: "t1",
  }).status, "SUCCESS");
  assert.equal(ctx.addTransaction({
    user: "admin", type: "Bank Operation", walletId: "W001",
    fromAccount: "Cash", toAccount: "Bank", amount: 50, date: "2026-01-10", clientId: "bank1",
  }).status, "SUCCESS");
  assert.equal(ctx.addTransaction({
    user: "admin", type: "Transfer", fromWalletId: "W001", toWalletId: "W002",
    fromAccount: "Bank", toAccount: "Bank", fromAmount: 200, toAmount: 200,
    date: "2026-01-10", clientId: "tr1",
  }).status, "SUCCESS");
  const cashBefore = ctx.getAccountBalance_("W001", "Cash");
  const bankBefore = ctx.getAccountBalance_("W001", "Bank");
  const rowsBefore = txnRows(ctx, "W001").length;

  archive(ctx, "W001");

  // Reads still work for an authorized user.
  const read = ctx.getTransactions("reader", { walletId: "W001", page: 1, pageSize: 50 });
  assert.equal(read.status, "SUCCESS", read.message);
  assert.ok(read.transactions.some((t) => t.ID === "t1"));
  assert.equal(ctx.getFinancialAccounts("reader", "W001").status, "SUCCESS");
  assert.ok(ctx.getAllWallets("admin").wallets.some((w) => w.WalletID === "W001" && w.Status === "Archived"));

  // Create paths (simple / bank / transfer both directions).
  assertArchived(ctx.addTransaction({
    user: "reader", type: "Income", walletId: "W001", account: "Cash",
    amount: 10, date: "2026-01-11", clientId: "t2",
  }), "add income");
  assertArchived(ctx.addTransaction({
    user: "admin", type: "Bank Operation", walletId: "W001",
    fromAccount: "Cash", toAccount: "Bank", amount: 10, date: "2026-01-11", clientId: "bank2",
  }), "bank operation");
  assertArchived(ctx.addTransaction({
    user: "admin", type: "Transfer", fromWalletId: "W001", toWalletId: "W002",
    fromAccount: "Bank", toAccount: "Bank", fromAmount: 10, toAmount: 10,
    date: "2026-01-11", clientId: "tr2",
  }), "transfer out of archived");
  assertArchived(ctx.addTransaction({
    user: "admin", type: "Transfer", fromWalletId: "W002", toWalletId: "W001",
    fromAccount: "Bank", toAccount: "Bank", fromAmount: 10, toAmount: 10,
    date: "2026-01-11", clientId: "tr3",
  }), "transfer into archived");

  // Edit/delete paths, incl. pair counterpart living in the archived wallet.
  assertArchived(ctx.updateTransaction(
    { id: "t1", walletId: "W001", type: "Income", amount: 999, date: "2026-01-10", account: "Cash" }, "admin"),
    "edit txn");
  assertArchived(ctx.deleteTransaction("t1", "W001", "admin", "del-t1"), "delete txn");
  assertArchived(ctx.updateTransaction(
    { id: "bank1_1", walletId: "W001", fromAmount: 60, toAmount: 60, date: "2026-01-10" }, "admin"),
    "edit bank pair");
  assertArchived(ctx.deleteTransaction("bank1_1", "W001", "admin", "del-bank1"), "delete bank pair");
  assertArchived(ctx.updateTransaction(
    { id: "tr1_IN", walletId: "W002", fromAmount: 300, toAmount: 300, date: "2026-01-10" }, "admin"),
    "edit transfer pair (archived counterpart)");
  assertArchived(ctx.deleteTransaction("tr1_IN", "W002", "admin", "del-tr1"),
    "delete transfer pair (archived counterpart)");

  // Wallet-scoped account mutations.
  assertArchived(ctx.addFinancialAccount(
    { walletId: "W001", accountTypeId: "AT-CASH", name: "Pocket", openingBalance: 0 }, "admin"),
    "add account");
  assertArchived(ctx.updateFinancialAccount("Cash", { walletId: "W001", name: "Renamed" }, "admin"),
    "edit account");
  assertArchived(ctx.updateFinancialAccount("Cash", { walletId: "W001", status: "Inactive" }, "admin"),
    "account status");
  assertArchived(ctx.deleteFinancialAccount("Bank", { walletId: "W001" }, "admin"), "delete account");

  // Nothing moved.
  ctx.cacheClear_("txns");
  assert.equal(txnRows(ctx, "W001").length, rowsBefore);
  assert.equal(ctx.getAccountBalance_("W001", "Cash"), cashBefore);
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), bankBefore);
  assert.equal(ctx.getAccountBalance_("W002", "Bank"), 200);

  // Access grant/revoke on the archived wallet still works (Admin).
  addUser(ctx, "target", "User", ["W002"]);
  assert.equal(ctx.updateUserWalletAccess("target", ["W002", "W001"], "admin").status, "SUCCESS");
  assert.ok(ctx.getUserWalletAccess_(ctx.getUserRecord_("target")).includes("W001"));
  assert.equal(ctx.updateUserWalletAccess("target", ["W002"], "admin").status, "SUCCESS");
  assert.ok(!ctx.getUserWalletAccess_(ctx.getUserRecord_("target")).includes("W001"));

  // Backup restore into the archived wallet still works and stays Archived.
  const backup = ctx.getBackupData("admin");
  assert.equal(backup.status, "SUCCESS", backup.message);
  const restored = ctx.importBackup(backup, "admin");
  assert.equal(restored.status, "SUCCESS", restored.message);
  assert.equal(ctx.getWalletById_("W001").Status, "Archived");

  // Wallet restore re-enables mutations.
  assert.equal(ctx.updateWallet("W001", null, "Active", "admin").status, "SUCCESS");
  const edit = ctx.updateTransaction(
    { id: "t1", walletId: "W001", type: "Income", amount: 120, date: "2026-01-10", account: "Cash" }, "admin");
  assert.equal(edit.status, "SUCCESS", edit.message);
});

// --------------------------------------------------------------- A5: loans
test("A5 archived wallet: every loan mutation refused, reads allowed", () => {
  const ctx = seedV2LegacyContext();
  const loan = ctx.createLoan({
    user: "admin", type: "GIVEN", personName: "Rahim", phone: "01712345678",
    amount: 500, loanDate: "2026-01-01", walletId: "W001", account: "Bank", requestId: "a5-loan",
  });
  assert.equal(loan.status, "SUCCESS", loan.message);
  const loanId = loan.loan.id;
  assert.equal(ctx.addLoanPayment({
    user: "admin", loanId, amount: 100, paymentDate: "2026-01-10",
    walletId: "W001", account: "Bank", requestId: "a5-pay",
  }).status, "SUCCESS");
  assert.equal(ctx.addLoanAddition({
    user: "admin", loanId, amount: 50, date: "2026-01-11",
    walletId: "W001", account: "Bank", requestId: "a5-add",
  }).status, "SUCCESS");
  const paymentId = walletSheet(ctx, "W001", "LoanPayments").getRange(2, 1).getValue();
  const additionId = walletSheet(ctx, "W001", "LoanAdditions").getRange(2, 1).getValue();
  const bankBefore = ctx.getAccountBalance_("W001", "Bank");

  archive(ctx, "W001");

  assert.equal(ctx.getLoans("admin").status, "SUCCESS");
  assert.equal(ctx.getLoanDetails("admin", loanId).status, "SUCCESS");

  assertArchived(ctx.createLoan({
    user: "admin", type: "GIVEN", personName: "Karim", phone: "01712345679",
    amount: 10, loanDate: "2026-01-12", walletId: "W001", account: "Bank", requestId: "a5-loan2",
  }), "create loan");
  assertArchived(ctx.addLoanPayment({
    user: "admin", loanId, amount: 10, paymentDate: "2026-01-12",
    walletId: "W001", account: "Bank", requestId: "a5-pay2",
  }), "repay loan");
  assertArchived(ctx.addLoanAddition({
    user: "admin", loanId, amount: 10, date: "2026-01-12",
    walletId: "W001", account: "Bank", requestId: "a5-add2",
  }), "add to loan");
  assertArchived(ctx.updateLoan(
    { id: loanId, walletId: "W001", account: "Bank", amount: 600, loanDate: "2026-01-01", personName: "Rahim", phone: "01712345678" },
    "admin"), "edit loan");
  assertArchived(ctx.updateLoanPayment(
    { id: paymentId, walletId: "W001", account: "Bank", amount: 90, paymentDate: "2026-01-10" }, "admin"),
    "edit repayment");
  assertArchived(ctx.deleteLoanPayment(paymentId, "admin"), "delete repayment");
  assertArchived(ctx.editLoanAddition(
    { id: additionId, walletId: "W001", account: "Bank", amount: 60, date: "2026-01-11" }, "admin"),
    "edit addition");
  assertArchived(ctx.deleteLoanAddition(additionId, "admin"), "delete addition");
  assertArchived(ctx.deleteLoan(loanId, "admin"), "cancel loan");

  ctx.cacheClear_("txns");
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), bankBefore);
  assert.notEqual(ctx.getLoanDetails("admin", loanId).loan.status, "CANCELLED");
});

// ------------------------------------------------------------- A5: savings
test("A5 archived wallet: every savings mutation refused, reads allowed", () => {
  const ctx = seedV2LegacyContext();
  const group = ctx.createSavingsPlan({
    user: "admin", type: "GROUP", name: "Committee", walletId: "W001", account: "Bank",
    startDate: "2026-01-01", contribution: 100, rounds: 2, frequency: "MONTHLY",
    members: [{ name: "A" }, { name: "B" }], requestId: "a5-group",
  });
  assert.equal(group.status, "SUCCESS", group.message);
  const groupId = group.plan.PlanID;
  const members = ctx.getSavingsPlanDetails(groupId, "admin").members;
  const selfId = members[0].MemberID;
  const otherId = members[1].MemberID;
  assert.equal(ctx.updateSavingsGroupMember({ memberId: selfId, isSelf: true }, "admin").status, "SUCCESS");
  assert.equal(ctx.recordSavingsGroupContribution({
    user: "admin", planId: groupId, memberId: selfId, amount: 100, date: "2026-01-15", round: 1, requestId: "a5-c1",
  }).status, "SUCCESS");
  assert.equal(ctx.recordSavingsGroupContribution({
    user: "admin", planId: groupId, memberId: otherId, amount: 100, date: "2026-01-15", round: 1, requestId: "a5-c2",
  }).status, "SUCCESS");

  const fixed = ctx.createSavingsPlan({
    user: "admin", type: "FIXED", name: "DPS", walletId: "W001", account: "Bank",
    startDate: "2026-01-01", amount: 500, durationMonths: 3, dueDay: 5, requestId: "a5-fixed",
  });
  const fixedId = fixed.plan.PlanID;
  assert.equal(ctx.generateSavingsFixedInstallments({ user: "admin", planId: fixedId }).status, "SUCCESS");
  const instId = ctx.getSavingsPlanDetails(fixedId, "admin").installments[0].InstallmentID;
  assert.equal(ctx.addSavingsFixedPayment({
    user: "admin", planId: fixedId, installmentId: instId, amount: 500, date: "2026-02-05", requestId: "a5-fp1",
  }).status, "SUCCESS");
  const fixed2 = ctx.createSavingsPlan({
    user: "admin", type: "FIXED", name: "DPS2", walletId: "W001", account: "Bank",
    startDate: "2026-01-01", amount: 100, durationMonths: 2, dueDay: 5, requestId: "a5-fixed2",
  });

  const flex = ctx.createSavingsPlan({
    user: "admin", type: "FLEXIBLE", name: "Rainy", walletId: "W001", account: "Bank",
    startDate: "2026-01-01", requestId: "a5-flex",
  });
  const flexId = flex.plan.PlanID;
  assert.equal(ctx.addSavingsFlexDeposit({
    user: "admin", planId: flexId, amount: 1000, date: "2026-01-10", account: "Bank", requestId: "a5-d1",
  }).status, "SUCCESS");
  assert.equal(ctx.addSavingsFlexWithdrawal({
    user: "admin", planId: flexId, amount: 400, date: "2026-01-12", account: "Bank", requestId: "a5-w1",
  }).status, "SUCCESS");
  const flexDetails = ctx.getSavingsPlanDetails(flexId, "admin");
  const depositId = flexDetails.deposits[0].DepositID;
  const bankBefore = ctx.getAccountBalance_("W001", "Bank");

  archive(ctx, "W001");

  assert.equal(ctx.getSavingsPlans("admin").status, "SUCCESS");
  assert.equal(ctx.getSavingsPlanDetails(flexId, "admin").status, "SUCCESS");

  assertArchived(ctx.createSavingsPlan({
    user: "admin", type: "FLEXIBLE", name: "New", walletId: "W001", account: "Bank",
    startDate: "2026-01-01", requestId: "a5-new",
  }), "create plan");
  assertArchived(ctx.updateSavingsPlan({ planId: flexId, name: "Renamed" }, "admin"), "edit plan");
  assertArchived(ctx.deleteSavingsPlan(fixed2.plan.PlanID, "admin"), "delete plan");
  assertArchived(ctx.addSavingsGroupMember({ user: "admin", planId: groupId, memberName: "C" }), "add member");
  assertArchived(ctx.updateSavingsGroupMember({ memberId: otherId, memberName: "B2" }, "admin"), "edit member");
  assertArchived(ctx.removeSavingsGroupMember(otherId, "admin"), "remove member");
  assertArchived(ctx.setSavingsGroupRecipientOrder({ user: "admin", planId: groupId, order: [otherId, selfId] }),
    "recipient order");
  assertArchived(ctx.recordSavingsGroupContribution({
    user: "admin", planId: groupId, memberId: selfId, amount: 100, date: "2026-02-15", round: 2, requestId: "a5-c3",
  }), "contribution");
  assertArchived(ctx.recordSavingsGroupPayout({
    user: "admin", planId: groupId, amount: 200, date: "2026-01-20", round: 1, recipientMemberId: selfId,
  }), "payout");
  assertArchived(ctx.generateSavingsFixedInstallments({ user: "admin", planId: fixed2.plan.PlanID }),
    "generate installments");
  const inst2 = ctx.getSavingsPlanDetails(fixedId, "admin").installments[1].InstallmentID;
  assertArchived(ctx.addSavingsFixedPayment({
    user: "admin", planId: fixedId, installmentId: inst2, amount: 500, date: "2026-03-05", requestId: "a5-fp2",
  }), "fixed payment");
  assertArchived(ctx.closeSavingsFixedPlan({ user: "admin", planId: fixedId, closureDate: "2026-06-01" }),
    "close fixed");
  assertArchived(ctx.addSavingsFlexDeposit({
    user: "admin", planId: flexId, amount: 10, date: "2026-01-13", account: "Bank", requestId: "a5-d2",
  }), "flex deposit");
  assertArchived(ctx.addSavingsFlexWithdrawal({
    user: "admin", planId: flexId, amount: 10, date: "2026-01-13", account: "Bank", requestId: "a5-w2",
  }), "flex withdrawal");
  assertArchived(ctx.deleteSavingsFlexTransaction(depositId, "deposit", "admin"), "delete flex txn");
  assertArchived(ctx.closeSavingsFlexPlan({ user: "admin", planId: flexId, closureDate: "2026-02-01" }),
    "close flex");

  ctx.cacheClear_("txns");
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), bankBefore);
});

// ------------------------------------------------------------ A5/A7: shop
test("A5 archived wallet: shop mutations refused; A7 future market/payment refused create+edit+bundled", () => {
  const ctx = seedV2LegacyContext();
  const shop = ctx.createShopLedger({
    name: "Rafiq Store", address: "Dhaka", walletId: "W001",
    openingBalance: "20", requestId: "a5-shop",
  }, "admin");
  assert.equal(shop.status, "SUCCESS", shop.message);
  const market = ctx.addShopMarket(shop.shopId, {
    date: "2026-01-10",
    products: [{ name: "Rice", quantity: "1", unit: "kg", total: "100" }],
    requestId: "a5-market",
  }, "admin");
  assert.equal(market.status, "SUCCESS", market.message);
  const payment = ctx.addShopPayment(shop.shopId, {
    date: "2026-01-11", allocations: [{ accountId: "Cash", amount: "40" }],
    requestId: "a5-payment",
  }, "admin");
  assert.equal(payment.status, "SUCCESS", payment.message);

  archive(ctx, "W001");
  assert.equal(ctx.getShopLedgers("admin").status, "SUCCESS");
  assert.equal(ctx.getShopLedgerDetails(shop.shopId, "admin").status, "SUCCESS");
  assert.equal(ctx.getShopLedgerReport(shop.shopId, "2026-01", "admin").status, "SUCCESS");

  assertArchived(ctx.createShopLedger({
    name: "Other", address: "Dhaka", walletId: "W001", openingBalance: "0", requestId: "a5-shop2",
  }, "admin"), "create shop");
  assertArchived(ctx.updateShopLedger(shop.shopId, {
    name: "Renamed", address: "Dhaka", openingBalance: "0", requestId: "a5-shop-upd",
  }, "admin"), "update shop / opening balance");
  assertArchived(ctx.setShopLedgerStatus(shop.shopId, { status: "Inactive", requestId: "a5-shop-status" }, "admin"),
    "shop status");
  assertArchived(ctx.addShopMarket(shop.shopId, {
    date: "2026-01-12", products: [{ name: "Oil", quantity: "1", unit: "ltr", total: "10" }],
    requestId: "a5-market2",
  }, "admin"), "add market");
  assertArchived(ctx.updateShopMarket(market.marketId, {
    date: "2026-01-10", products: [{ name: "Rice", quantity: "1", unit: "kg", total: "90" }],
    requestId: "a5-market-upd",
  }, "admin"), "edit market");
  assertArchived(ctx.deleteShopMarket(market.marketId, { requestId: "a5-market-del" }, "admin"), "delete market");
  assertArchived(ctx.addShopPayment(shop.shopId, {
    date: "2026-01-12", allocations: [{ accountId: "Cash", amount: "10" }], requestId: "a5-payment2",
  }, "admin"), "add payment");
  assertArchived(ctx.updateShopPayment(payment.paymentId, {
    date: "2026-01-11", allocations: [{ accountId: "Cash", amount: "30" }], requestId: "a5-payment-upd",
  }, "admin"), "edit payment");
  assertArchived(ctx.deleteShopPayment(payment.paymentId, { requestId: "a5-payment-del" }, "admin"),
    "delete payment");
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 80);

  // A7 on the restored (Active) wallet.
  assert.equal(ctx.updateWallet("W001", null, "Active", "admin").status, "SUCCESS");
  const future = "2099-01-01";
  const fm = ctx.addShopMarket(shop.shopId, {
    date: future, products: [{ name: "Oil", quantity: "1", unit: "ltr", total: "10" }],
    requestId: "a7-market",
  }, "admin");
  assert.equal(fm.code, "FUTURE_DATE", JSON.stringify(fm));
  const bundled = ctx.addShopMarket(shop.shopId, {
    date: "2026-01-12", products: [{ name: "Oil", quantity: "1", unit: "ltr", total: "10" }],
    payment: { date: future, allocations: [{ accountId: "Cash", amount: "5" }], requestId: "a7-bundled-pay" },
    requestId: "a7-bundled",
  }, "admin");
  assert.equal(bundled.code, "FUTURE_DATE", JSON.stringify(bundled));
  const fp = ctx.addShopPayment(shop.shopId, {
    date: future, allocations: [{ accountId: "Cash", amount: "10" }], requestId: "a7-payment",
  }, "admin");
  assert.equal(fp.code, "FUTURE_DATE", JSON.stringify(fp));
  const fme = ctx.updateShopMarket(market.marketId, {
    date: future, products: [{ name: "Rice", quantity: "1", unit: "kg", total: "100" }],
    requestId: "a7-market-edit",
  }, "admin");
  assert.equal(fme.code, "FUTURE_DATE", JSON.stringify(fme));
  const fpe = ctx.updateShopPayment(payment.paymentId, {
    date: future, allocations: [{ accountId: "Cash", amount: "40" }], requestId: "a7-payment-edit",
  }, "admin");
  assert.equal(fpe.code, "FUTURE_DATE", JSON.stringify(fpe));
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 80, "future attempts wrote nothing");

  // Refused future dates do not poison the requestId: corrected retries work.
  const retryMarket = ctx.addShopMarket(shop.shopId, {
    date: "2026-01-12", products: [{ name: "Oil", quantity: "1", unit: "ltr", total: "10" }],
    requestId: "a7-market",
  }, "admin");
  assert.equal(retryMarket.status, "SUCCESS", retryMarket.message);
  const retryPayment = ctx.addShopPayment(shop.shopId, {
    date: "2026-01-12", allocations: [{ accountId: "Cash", amount: "10" }], requestId: "a7-payment",
  }, "admin");
  assert.equal(retryPayment.status, "SUCCESS", retryPayment.message);
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 80);
});

// ------------------------------------------------------------------ A6
test("A6 TAKEN loan cancel cannot overdraw; refused cancel writes nothing, funded cancel works", () => {
  const ctx = seedV2LegacyContext(); // Bank 5000
  const loan = ctx.createLoan({
    user: "admin", type: "TAKEN", personName: "Rahim", phone: "01712345678",
    amount: 500, loanDate: "2026-01-01", walletId: "W001", account: "Bank", requestId: "a6-loan",
  });
  assert.equal(loan.status, "SUCCESS", loan.message);
  const loanId = loan.loan.id;
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 5500);
  // Spend the received money.
  assert.equal(ctx.addTransaction({
    user: "admin", type: "Expense", walletId: "W001", account: "Bank",
    amount: 5400, date: "2026-01-05", clientId: "a6-spend",
  }).status, "SUCCESS");
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 100);

  const rowsBefore = txnRows(ctx, "W001").length;
  const refused = ctx.deleteLoan(loanId, "admin");
  assert.equal(refused.status, "ERROR");
  assert.equal(refused.code, "INSUFFICIENT_BALANCE", JSON.stringify(refused));
  ctx.cacheClear_("txns");
  assert.equal(txnRows(ctx, "W001").length, rowsBefore, "no effect row deleted");
  assert.equal(countTxnId(ctx, "W001", "L_" + loanId), 1);
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 100);
  assert.notEqual(ctx.getLoanDetails("admin", loanId).loan.status, "CANCELLED");

  // Fund the account, then cancel succeeds and removes exactly the credit.
  assert.equal(ctx.addTransaction({
    user: "admin", type: "Income", walletId: "W001", account: "Bank",
    amount: 500, date: "2026-01-06", clientId: "a6-fund",
  }).status, "SUCCESS");
  const cancelled = ctx.deleteLoan(loanId, "admin");
  assert.equal(cancelled.status, "SUCCESS", cancelled.message);
  ctx.cacheClear_("txns");
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 100);
  assert.equal(countTxnId(ctx, "W001", "L_" + loanId), 0);
});

test("A6 TAKEN cancel validates net of additions/repayments across all effects", () => {
  const ctx = seedV2LegacyContext();
  const loan = ctx.createLoan({
    user: "admin", type: "TAKEN", personName: "Karim", phone: "01712345679",
    amount: 500, loanDate: "2026-01-01", walletId: "W001", account: "Bank", requestId: "a6b-loan",
  });
  const loanId = loan.loan.id;
  assert.equal(ctx.addLoanAddition({
    user: "admin", loanId, amount: 200, date: "2026-01-02",
    walletId: "W001", account: "Bank", requestId: "a6b-add",
  }).status, "SUCCESS");
  assert.equal(ctx.addLoanPayment({
    user: "admin", loanId, amount: 300, paymentDate: "2026-01-03",
    walletId: "W001", account: "Bank", requestId: "a6b-pay",
  }).status, "SUCCESS");
  // Net credit still in account: 500 + 200 - 300 = 400. Bank = 5400.
  assert.equal(ctx.addTransaction({
    user: "admin", type: "Expense", walletId: "W001", account: "Bank",
    amount: 5300, date: "2026-01-05", clientId: "a6b-spend",
  }).status, "SUCCESS");
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 100);

  const rowsBefore = txnRows(ctx, "W001").length;
  const refused = ctx.deleteLoan(loanId, "admin");
  assert.equal(refused.code, "INSUFFICIENT_BALANCE", JSON.stringify(refused));
  ctx.cacheClear_("txns");
  assert.equal(txnRows(ctx, "W001").length, rowsBefore, "no partial reversal");
  assert.equal(walletSheet(ctx, "W001", "LoanPayments").getLastRow(), 2);
  assert.equal(walletSheet(ctx, "W001", "LoanAdditions").getLastRow(), 2);

  assert.equal(ctx.addTransaction({
    user: "admin", type: "Income", walletId: "W001", account: "Bank",
    amount: 400, date: "2026-01-06", clientId: "a6b-fund",
  }).status, "SUCCESS");
  assert.equal(ctx.deleteLoan(loanId, "admin").status, "SUCCESS");
  ctx.cacheClear_("txns");
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 100);
});

// ----------------------------------------------------------------- A11
test("A11 non-Admin creator with ADD_WALLET is auto-granted access, idempotently", () => {
  const ctx = seedV2LegacyContext();
  addUser(ctx, "sub", "Sub-Admin", ["W001"],
    JSON.stringify(["ADD_WALLET", "EDIT_WALLET", "MANAGE_WALLET_STATUS"]));
  const created = ctx.addWallet("Travel", "BDT", null, null, "sub", [
    { name: "Cash", accountTypeId: "AT-CASH", openingBalance: 10 },
  ]);
  assert.equal(created.status, "SUCCESS", created.message);
  const wid = created.walletId;
  assert.ok(ctx.getUserWalletAccess_(ctx.getUserRecord_("sub")).includes(wid), "creator granted");
  assert.ok(ctx.getAllWallets("sub").wallets.some((w) => w.WalletID === wid), "visible in getAllWallets");
  assert.ok(ctx.getWallets("sub").some((w) => w.WalletID === wid), "visible in getWallets");

  const accessRows = () => ctx.getWalletAccessSheet_()._rows().slice(1)
    .filter((r) => String(r[1]).toLowerCase() === "sub" && String(r[2]) === wid);
  assert.equal(accessRows().length, 1);
  // Idempotent: repeated grants never duplicate the access row.
  ctx.grantWalletCreatorAccess_("sub", wid);
  ctx.grantWalletCreatorAccess_("sub", wid);
  assert.equal(accessRows().length, 1);
  const subRow = ctx.getUserRecord_("sub")._row;
  assert.ok(JSON.parse(ctx.getUsersSheet_().getRange(subRow, 7).getValue()).includes(wid),
    "legacy WalletAccess JSON kept in sync");

  // Admin-created wallet writes no access row for the Admin.
  const byAdmin = ctx.addWallet("AdminMade", "BDT", null, null, "admin", [
    { name: "Cash", accountTypeId: "AT-CASH", openingBalance: 0 },
  ]);
  assert.equal(byAdmin.status, "SUCCESS", byAdmin.message);
  assert.equal(ctx.getWalletAccessSheet_()._rows().slice(1)
    .filter((r) => String(r[1]).toLowerCase() === "admin").length, 0);
});

test("A11 provisioning resume/retry grants the original creator only, once", () => {
  const ctx = seedV2LegacyContext();
  addUser(ctx, "sub", "Sub-Admin", ["W001"],
    JSON.stringify(["ADD_WALLET", "EDIT_WALLET", "MANAGE_WALLET_STATUS"]));
  addUser(ctx, "plain", "User", ["W001"], "[]");

  // Admin retry of a Failed wallet created by sub -> sub granted, once.
  registerWallet(ctx, { walletId: "W010", name: "Half", currency: "BDT", status: "Failed", createdBy: "sub" });
  addAccountRow(ctx, "W010", ["Cash", "W010", "AT-CASH", "Cash", "BDT", 0, "Active", "t", "t"]);
  assert.equal(ctx.retryWalletProvisioning("W010", "admin", []).status, "SUCCESS");
  assert.ok(ctx.getUserWalletAccess_(ctx.getUserRecord_("sub")).includes("W010"));
  assert.equal(ctx.getWalletAccessSheet_()._rows().slice(1)
    .filter((r) => String(r[1]).toLowerCase() === "sub" && String(r[2]) === "W010").length, 1);

  // Creator resuming their own Failed wallet via addWallet -> granted.
  registerWallet(ctx, { walletId: "W011", name: "Resume", currency: "BDT", status: "Failed", createdBy: "sub" });
  addAccountRow(ctx, "W011", ["Cash", "W011", "AT-CASH", "Cash", "BDT", 0, "Active", "t", "t"]);
  const resumed = ctx.addWallet("Resume", "BDT", null, null, "sub", [
    { name: "Cash", accountTypeId: "AT-CASH", openingBalance: 0 },
  ]);
  assert.equal(resumed.status, "SUCCESS", resumed.message);
  assert.equal(resumed.walletId, "W011");
  assert.ok(ctx.getUserWalletAccess_(ctx.getUserRecord_("sub")).includes("W011"));

  // Resuming someone else's (Admin's) Failed wallet does not grant the resumer.
  registerWallet(ctx, { walletId: "W012", name: "AdminHalf", currency: "BDT", status: "Failed", createdBy: "admin" });
  addAccountRow(ctx, "W012", ["Cash", "W012", "AT-CASH", "Cash", "BDT", 0, "Active", "t", "t"]);
  assert.equal(ctx.addWallet("AdminHalf", "BDT", null, null, "sub", [
    { name: "Cash", accountTypeId: "AT-CASH", openingBalance: 0 },
  ]).status, "SUCCESS");
  assert.ok(!ctx.getUserWalletAccess_(ctx.getUserRecord_("sub")).includes("W012"));

  // Creator without ADD_WALLET is not auto-granted on admin retry.
  registerWallet(ctx, { walletId: "W013", name: "PlainHalf", currency: "BDT", status: "Failed", createdBy: "plain" });
  addAccountRow(ctx, "W013", ["Cash", "W013", "AT-CASH", "Cash", "BDT", 0, "Active", "t", "t"]);
  assert.equal(ctx.retryWalletProvisioning("W013", "admin", []).status, "SUCCESS");
  assert.ok(!ctx.getUserWalletAccess_(ctx.getUserRecord_("plain")).includes("W013"));
});

// ----------------------------------------------------------------- A20
function fixedPlanPaid(ctx) {
  const created = ctx.createSavingsPlan({
    user: "admin", type: "FIXED", name: "DPS", walletId: "W001", account: "Bank",
    startDate: "2026-01-01", amount: 500, durationMonths: 3, dueDay: 5,
  });
  assert.equal(created.status, "SUCCESS", created.message);
  const planId = created.plan.PlanID;
  assert.equal(ctx.generateSavingsFixedInstallments({ user: "admin", planId }).status, "SUCCESS");
  const instId = ctx.getSavingsPlanDetails(planId, "admin").installments[0].InstallmentID;
  assert.equal(ctx.addSavingsFixedPayment({
    user: "admin", planId, installmentId: instId, amount: 500, date: "2026-02-05", requestId: "a20-fp",
  }).status, "SUCCESS");
  return planId;
}

test("A20 fixed closure retry after effect row written does not double-credit", () => {
  const ctx = seedV2LegacyContext(); // Bank 5000
  const planId = fixedPlanPaid(ctx);
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 4500);
  // Simulate partial write: closure credit landed, status update did not.
  walletSheet(ctx, "W001", "Transactions").appendRow(
    ["SWC_" + planId, "2026-03-01", "Savings Withdrawal", "BDT", "Bank", "Savings", "DPS", "সঞ্চয় উত্তোলন", 500, "", "admin", new Date()]);
  ctx.cacheClear_("txns");
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 5000);

  const close = ctx.closeSavingsFixedPlan({ user: "admin", planId, closureDate: "2026-03-01" });
  assert.equal(close.status, "SUCCESS", close.message);
  assert.equal(close.closureAmount, 500);
  ctx.cacheClear_("txns");
  assert.equal(countTxnId(ctx, "W001", "SWC_" + planId), 1, "exactly one closure credit");
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 5000, "no double credit");
  const details = ctx.getSavingsPlanDetails(planId, "admin");
  assert.equal(details.plan.Status, "CLOSED");
});

test("A20 fixed closure with mismatched partial credit refuses instead of guessing", () => {
  const ctx = seedV2LegacyContext();
  const planId = fixedPlanPaid(ctx);
  walletSheet(ctx, "W001", "Transactions").appendRow(
    ["SWC_" + planId, "2026-03-01", "Savings Withdrawal", "BDT", "Bank", "Savings", "DPS", "x", 999, "", "admin", new Date()]);
  ctx.cacheClear_("txns");
  const bankBefore = ctx.getAccountBalance_("W001", "Bank");
  const close = ctx.closeSavingsFixedPlan({ user: "admin", planId, closureDate: "2026-03-01" });
  assert.equal(close.status, "ERROR");
  assert.equal(close.code, "INCONSISTENT_STATE", JSON.stringify(close));
  ctx.cacheClear_("txns");
  assert.equal(countTxnId(ctx, "W001", "SWC_" + planId), 1);
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), bankBefore);
  assert.notEqual(ctx.getSavingsPlanDetails(planId, "admin").plan.Status, "CLOSED");
});

function flexPlanFunded(ctx) {
  const created = ctx.createSavingsPlan({
    user: "admin", type: "FLEXIBLE", name: "Rainy", walletId: "W001", account: "Bank",
    startDate: "2026-01-01",
  });
  assert.equal(created.status, "SUCCESS", created.message);
  const planId = created.plan.PlanID;
  assert.equal(ctx.addSavingsFlexDeposit({
    user: "admin", planId, amount: 500, date: "2026-01-05", account: "Bank", requestId: "a20-d1",
  }).status, "SUCCESS");
  return planId;
}
function appendFlexClosureEffect(ctx, planId, amount) {
  walletSheet(ctx, "W001", "Transactions").appendRow(
    ["SFC_" + planId, "2026-02-01", "Savings Withdrawal", "BDT", "Bank", "Savings", "Rainy", "x", amount, "", "admin", new Date()]);
  ctx.cacheClear_("txns");
}
function appendFlexClosureLedger(ctx, planId, amount) {
  walletSheet(ctx, "W001", "SavingsFlexWithdrawals").appendRow(
    ["wd-closure-1", planId, amount, "2026-02-01", "W001", "Bank", "closure", "SFC_" + planId, "admin", "t", ""]);
}

test("A20 flex closure retry after effect-only partial write does not double-credit", () => {
  const ctx = seedV2LegacyContext();
  const planId = flexPlanFunded(ctx);
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 4500);
  appendFlexClosureEffect(ctx, planId, 500); // credit landed, ledger+status did not
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 5000);
  const close = ctx.closeSavingsFlexPlan({ user: "admin", planId, closureDate: "2026-02-01" });
  assert.equal(close.status, "SUCCESS", close.message);
  ctx.cacheClear_("txns");
  assert.equal(countTxnId(ctx, "W001", "SFC_" + planId), 1);
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 5000, "no double credit");
  assert.equal(close.plan.Status, "CLOSED");
  assert.equal(close.plan.Summary.Balance, 0);
});

test("A20 flex closure retry after effect+ledger partial write does not double-credit", () => {
  const ctx = seedV2LegacyContext();
  const planId = flexPlanFunded(ctx);
  appendFlexClosureEffect(ctx, planId, 500);
  appendFlexClosureLedger(ctx, planId, 500); // both landed, status did not
  const close = ctx.closeSavingsFlexPlan({ user: "admin", planId, closureDate: "2026-02-01" });
  assert.equal(close.status, "SUCCESS", close.message);
  ctx.cacheClear_("txns");
  assert.equal(countTxnId(ctx, "W001", "SFC_" + planId), 1);
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 5000, "no double credit");
  assert.equal(walletSheet(ctx, "W001", "SavingsFlexWithdrawals").getLastRow(), 2, "no duplicate ledger row");
  assert.equal(close.plan.Status, "CLOSED");
  assert.equal(close.plan.Flexible.ClosureAmount, 500);
});

test("A20 flex closure retry after ledger-only partial write credits exactly once", () => {
  const ctx = seedV2LegacyContext();
  const planId = flexPlanFunded(ctx);
  appendFlexClosureLedger(ctx, planId, 500); // ledger landed, credit rolled back
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 4500);
  const close = ctx.closeSavingsFlexPlan({ user: "admin", planId, closureDate: "2026-02-01" });
  assert.equal(close.status, "SUCCESS", close.message);
  ctx.cacheClear_("txns");
  assert.equal(countTxnId(ctx, "W001", "SFC_" + planId), 1);
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 5000);
  assert.equal(walletSheet(ctx, "W001", "SavingsFlexWithdrawals").getLastRow(), 2);
  assert.equal(close.plan.Status, "CLOSED");
});

test("currency flag/icon is configured metadata: add/update/getCurrencies round-trip, invalid refused", () => {
  const ctx = seedV2LegacyContext();
  assert.equal(ctx.addCurrency({ code: "JPY", symbol: "¥", decimals: 0, flag: "🇯🇵" }, "admin").status, "SUCCESS");
  let jpy = ctx.getCurrencies("admin").currencies.find((c) => c.code === "JPY");
  assert.equal(jpy.flag, "🇯🇵");
  assert.equal(jpy.icon, "🇯🇵");
  assert.equal(ctx.updateCurrency("JPY", { flag: "" }, "admin").status, "SUCCESS");
  jpy = ctx.getCurrencies("admin").currencies.find((c) => c.code === "JPY");
  assert.equal(jpy.flag, "");
  assert.equal(ctx.addCurrency({ code: "EUR", symbol: "€", decimals: 2, flag: "123456789" }, "admin").code, "INVALID_CURRENCY_FLAG");
});
