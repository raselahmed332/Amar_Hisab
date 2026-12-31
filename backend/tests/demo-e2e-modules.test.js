"use strict";
// Demo-data E2E: every module with exact amounts (mock harness, no live Google).
const test = require("node:test");
const assert = require("node:assert/strict");
const { seedV2LegacyContext, addUser, registerWallet, addAccountRow, walletSheet, createV2Context, seedAdminCurrencyTypes } = require("./v2-fixture.js");

function setup() { return seedV2LegacyContext({ w1Bank: 5000 }); } // W001 Cash 1000 Bank 5000, W002 0/0
const bank = (ctx) => ctx.getAccountBalance_("W001", "Bank");
const cash = (ctx) => ctx.getAccountBalance_("W001", "Cash");
function loanOf(ctx, id) {
  const res = ctx.getLoans("admin");
  const list = res.loans || res.data || [];
  return list.find((l) => String(l.id) === String(id));
}

test("DEMO loan GIVEN: create/repay partial/addition/edit/repay full/delete-cancel", () => {
  const ctx = setup();
  const created = ctx.createLoan({ user: "admin", type: "GIVEN", personName: "Rahim", phone: "01712345678", amount: 2000, loanDate: "2026-01-01", walletId: "W001", account: "Bank", requestId: "demo-loan-1" });
  assert.equal(created.status, "SUCCESS", created.message);
  const id = created.loan.id;
  assert.equal(bank(ctx), 3000); assert.equal(loanOf(ctx, id).remainingAmount, 2000);

  assert.equal(ctx.addLoanPayment({ user: "admin", loanId: id, amount: 500, paymentDate: "2026-01-10", walletId: "W001", account: "Bank", requestId: "demo-pay-1" }).status, "SUCCESS");
  assert.equal(bank(ctx), 3500); assert.equal(loanOf(ctx, id).remainingAmount, 1500);

  assert.equal(ctx.addLoanAddition({ user: "admin", loanId: id, amount: 300, date: "2026-01-11", walletId: "W001", account: "Bank", requestId: "demo-add-1" }).status, "SUCCESS");
  assert.equal(bank(ctx), 3200); assert.equal(loanOf(ctx, id).remainingAmount, 1800);

  // Edit principal 2000 -> 2100: extra 100 leaves Bank, remaining 1900.
  const edit = ctx.updateLoan({ id, walletId: "W001", account: "Bank", amount: 2100, loanDate: "2026-01-01", personName: "Rahim", phone: "01712345678" }, "admin");
  assert.equal(edit.status, "SUCCESS", edit.message);
  assert.equal(bank(ctx), 3100); assert.equal(loanOf(ctx, id).remainingAmount, 1900);

  assert.equal(ctx.addLoanPayment({ user: "admin", loanId: id, amount: 1900, paymentDate: "2026-01-20", walletId: "W001", account: "Bank", requestId: "demo-pay-2" }).status, "SUCCESS");
  assert.equal(bank(ctx), 5000); assert.equal(loanOf(ctx, id).remainingAmount, 0);
  assert.equal(String(loanOf(ctx, id).status).toLowerCase(), "paid");

  // Overpay refused.
  assert.equal(ctx.addLoanPayment({ user: "admin", loanId: id, amount: 1, paymentDate: "2026-01-21", walletId: "W001", account: "Bank" }).status, "ERROR");
  assert.equal(bank(ctx), 5000);

  // Separate loan: delete = cancel reverses money exactly.
  const c2 = ctx.createLoan({ user: "admin", type: "GIVEN", personName: "Karim", phone: "01712345679", amount: 700, loanDate: "2026-01-02", walletId: "W001", account: "Cash", requestId: "demo-loan-2" });
  assert.equal(c2.status, "SUCCESS", c2.message);
  assert.equal(cash(ctx), 300);
  assert.equal(ctx.deleteLoan(c2.loan.id, "admin").status, "SUCCESS");
  assert.equal(cash(ctx), 1000);
});

test("DEMO loan TAKEN: create/repay + cancel overdraw refusal", () => {
  const ctx = setup();
  const created = ctx.createLoan({ user: "admin", type: "TAKEN", personName: "Jamal", phone: "01712345670", amount: 1500, loanDate: "2026-01-01", walletId: "W001", account: "Cash", requestId: "demo-taken-1" });
  assert.equal(created.status, "SUCCESS", created.message);
  const id = created.loan.id;
  assert.equal(cash(ctx), 2500); assert.equal(loanOf(ctx, id).remainingAmount, 1500);
  assert.equal(ctx.addLoanPayment({ user: "admin", loanId: id, amount: 500, paymentDate: "2026-01-10", walletId: "W001", account: "Cash", requestId: "demo-taken-pay" }).status, "SUCCESS");
  assert.equal(cash(ctx), 2000); assert.equal(loanOf(ctx, id).remainingAmount, 1000);
  // Spend down to 100, then cancel would need to remove net 1000 -> refused.
  assert.equal(ctx.addTransaction({ user: "admin", type: "Expense", walletId: "W001", account: "Cash", amount: 1900, date: "2026-01-12", description: "spend" }).status, "SUCCESS");
  assert.equal(cash(ctx), 100);
  const refused = ctx.deleteLoan(id, "admin");
  assert.equal(refused.status, "ERROR"); assert.equal(refused.code, "INSUFFICIENT_BALANCE");
  assert.equal(cash(ctx), 100);
  // Refund and cancel succeeds, removing net 1000.
  assert.equal(ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Cash", amount: 2000, date: "2026-01-13", description: "topup" }).status, "SUCCESS");
  assert.equal(cash(ctx), 2100);
  assert.equal(ctx.deleteLoan(id, "admin").status, "SUCCESS");
  assert.equal(cash(ctx), 1100);
});

test("DEMO savings FIXED: create/installments/deposit/maturity closure", () => {
  const ctx = setup();
  const planId = ctx.createSavingsPlan({ user: "admin", type: "FIXED", name: "DPS", walletId: "W001", account: "Bank", startDate: "2026-01-01", amount: 1000, durationMonths: 2, dueDay: 5 }).plan.PlanID;
  assert.equal(ctx.generateSavingsFixedInstallments({ user: "admin", planId }).status, "SUCCESS");
  const inst = ctx.getSavingsPlanDetails(planId, "admin").installments;
  assert.equal(inst.length, 2);
  assert.equal(ctx.addSavingsFixedPayment({ user: "admin", planId, installmentId: inst[0].InstallmentID, amount: 1000, date: "2026-01-05", requestId: "demo-fx-1" }).status, "SUCCESS");
  assert.equal(bank(ctx), 4000);
  assert.equal(ctx.addSavingsFixedPayment({ user: "admin", planId, installmentId: inst[1].InstallmentID, amount: 1000, date: "2026-02-05", requestId: "demo-fx-2" }).status, "SUCCESS");
  assert.equal(bank(ctx), 3000);
  const close = ctx.closeSavingsFixedPlan({ user: "admin", planId, closureDate: "2026-03-01", closureAmount: 2000 });
  assert.equal(close.status, "SUCCESS", close.message);
  assert.equal(bank(ctx), 5000);
});

test("DEMO savings FLEX: deposit/withdraw/delete", () => {
  const ctx = setup();
  const planId = ctx.createSavingsPlan({ user: "admin", type: "FLEXIBLE", name: "Flex", walletId: "W001", account: "Bank", startDate: "2026-01-01" }).plan.PlanID;
  assert.equal(ctx.addSavingsFlexDeposit({ user: "admin", planId, amount: 1200, date: "2026-01-10", account: "Bank", requestId: "demo-fl-1" }).status, "SUCCESS");
  assert.equal(bank(ctx), 3800);
  assert.equal(ctx.addSavingsFlexWithdrawal({ user: "admin", planId, amount: 200, date: "2026-01-11", account: "Bank", requestId: "demo-fl-2" }).status, "SUCCESS");
  assert.equal(bank(ctx), 4000);
  // Over-withdraw refused.
  assert.equal(ctx.addSavingsFlexWithdrawal({ user: "admin", planId, amount: 1001, date: "2026-01-12", account: "Bank" }).status, "ERROR");
  assert.equal(bank(ctx), 4000);
  // Delete withdrawal: 200 leaves Bank again.
  const details = ctx.getSavingsPlanDetails(planId, "admin");
  assert.equal(ctx.deleteSavingsFlexTransaction(details.withdrawals[0].WithdrawalID, "withdrawal", "admin").status, "SUCCESS");
  assert.equal(bank(ctx), 3800);
  // Delete deposit now allowed (savings 1200 -> 0): money returns.
  assert.equal(ctx.deleteSavingsFlexTransaction(details.deposits[0].DepositID, "deposit", "admin").status, "SUCCESS");
  assert.equal(bank(ctx), 5000);
});

test("DEMO savings GROUP: create/members/contribute/payout exact + member-only", () => {
  const ctx = setup();
  const created = ctx.createSavingsPlan({ user: "admin", type: "GROUP", name: "Committee", walletId: "W001", account: "Bank", startDate: "2026-01-01", contribution: 1000, rounds: 2, frequency: "MONTHLY", members: [{ name: "Me", isSelf: true }, { name: "Other" }] });
  assert.equal(created.status, "SUCCESS", created.message);
  const planId = created.plan.PlanID;
  const members = ctx.getSavingsPlanDetails(planId, "admin").members;
  assert.equal(members.length, 2);
  const [selfId, otherId] = [members[0].MemberID, members[1].MemberID];
  assert.equal(ctx.recordSavingsGroupContribution({ user: "admin", planId, memberId: selfId, amount: 1000, date: "2026-01-10", round: 1, requestId: "demo-g-1" }).status, "SUCCESS");
  assert.equal(bank(ctx), 4000); // only self contribution moves own money
  assert.equal(ctx.recordSavingsGroupContribution({ user: "admin", planId, memberId: otherId, amount: 1000, date: "2026-01-10", round: 1, requestId: "demo-g-2" }).status, "SUCCESS");
  assert.equal(bank(ctx), 4000);
  // Wrong amount / non-member refused.
  assert.equal(ctx.recordSavingsGroupPayout({ user: "admin", planId, amount: 1999, date: "2026-01-20", round: 1, recipientMemberId: selfId }).code, "PAYOUT_AMOUNT_MISMATCH");
  assert.equal(ctx.recordSavingsGroupPayout({ user: "admin", planId, amount: 2000, date: "2026-01-20", round: 1, recipientMemberId: "FAKE" }).code, "INVALID_MEMBER");
  assert.equal(bank(ctx), 4000);
  const ok = ctx.recordSavingsGroupPayout({ user: "admin", planId, amount: 2000, date: "2026-01-20", round: 1, recipientMemberId: selfId, requestId: "demo-g-pay" });
  assert.equal(ok.status, "SUCCESS", ok.message);
  assert.equal(bank(ctx), 6000);
});

test("DEMO shop ledger: create/market/payment/due/edit/archive", () => {
  const ctx = setup();
  const created = ctx.createShopLedger({ name: "Rafiq Store", address: "Dhaka", mobile: "", walletId: "W001", openingBalance: "100", requestId: "demo-shop-1" }, "admin");
  assert.equal(created.status, "SUCCESS", created.message);
  const shopId = created.shopId;
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 100);
  const market = ctx.addShopMarket(shopId, { date: "2026-01-10", products: [{ name: "Rice", quantity: "2", unit: "kg", total: "300" }, { name: "Oil", quantity: "1", unit: "L", total: "200" }], requestId: "demo-shop-m1" }, "admin");
  assert.equal(market.status, "SUCCESS", market.message);
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 600); // 100+500
  const pay = ctx.addShopPayment(shopId, { date: "2026-01-15", allocations: [{ accountId: "Cash", amount: "250" }], requestId: "demo-shop-p1" }, "admin");
  assert.equal(pay.status, "SUCCESS", pay.message);
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 350);
  assert.equal(cash(ctx), 750);
  // Edit market 500 -> 400: due 350 -> 250.
  const edit = ctx.updateShopMarket(market.marketId, { date: "2026-01-10", products: [{ name: "Rice", quantity: "2", unit: "kg", total: "400" }], requestId: "demo-shop-e1" }, "admin");
  assert.equal(edit.status, "SUCCESS", edit.message);
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 250);
  // Archive (Inactive): further market refused.
  assert.equal(ctx.setShopLedgerStatus(shopId, { status: "Inactive", requestId: "demo-shop-arch" }, "admin").status, "SUCCESS");
  assert.equal(ctx.addShopMarket(shopId, { date: "2026-01-16", products: [{ name: "X", quantity: "1", unit: "pc", total: "10" }], requestId: "demo-shop-m2" }, "admin").status, "ERROR");
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 250);
});

test("DEMO reports: income/expense/net per period + audit log entries", () => {
  const ctx = setup();
  ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Bank", amount: 3000, date: "2026-01-05", description: "salary" });
  ctx.addTransaction({ user: "admin", type: "Expense", walletId: "W001", account: "Cash", amount: 700, date: "2026-01-06", description: "food" });
  ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Cash", amount: 500, date: "2026-02-05", description: "bonus" });
  const jan = ctx.getReport("admin", "W001", "monthly", "2026-01");
  assert.equal(jan.status, "SUCCESS", jan.message);
  assert.equal(jan.totalIncome, 3000); assert.equal(jan.totalExpense, 700); assert.equal(jan.netChange, 2300);
  const feb = ctx.getReport("admin", "W001", "monthly", "2026-02");
  assert.equal(feb.totalIncome, 500); assert.equal(feb.totalExpense, 0); assert.equal(feb.netChange, 500);
  const audit = ctx.getAuditLog("admin", {});
  assert.equal(audit.status, "SUCCESS", audit.message);
  const entries = audit.logs || audit.entries || audit.data || [];
  assert.ok(entries.length > 0, "audit log must have entries");
});

test("DEMO backup: export + restore into fresh context incl archived + master", () => {
  const ctx = setup();
  registerWallet(ctx, { walletId: "W003", name: "Old", currency: "BDT", status: "Archived" });
  addAccountRow(ctx, "W003", ["Cash", "W003", "AT-CASH", "Cash", "BDT", 10, "Active", "t", "t"]);
  ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Bank", amount: 1234, date: "2026-01-05", description: "demo" });
  const shop = ctx.createShopLedger({ name: "Demo Shop", address: "Dhaka", mobile: "", walletId: "W001", openingBalance: "100", requestId: "demo-bk-shop" }, "admin");
  assert.equal(shop.status, "SUCCESS", shop.message);
  const backup = ctx.getBackupData("admin");
  assert.equal(backup.status, "SUCCESS", backup.message);
  assert.equal(backup.complete, true, JSON.stringify(backup.exportErrors));
  assert.ok(backup.masterBackup, "master backup present");

  // Fresh context with SAME spreadsheet IDs (restore refuses TARGET_MISMATCH otherwise).
  const fresh = createV2Context();
  seedAdminCurrencyTypes(fresh);
  for (const wid of ["W001", "W002", "W003"]) {
    const src = ctx.getWalletById_(wid);
    registerWallet(fresh, { walletId: wid, name: src.Name, currency: "BDT", status: src.Status, spreadsheetId: src.SpreadsheetID });
  }
  addAccountRow(fresh, "W001", ["Cash", "W001", "AT-CASH", "Cash", "BDT", 1000, "Active", "t", "t"]);
  addAccountRow(fresh, "W001", ["Bank", "W001", "AT-BANK", "Bank", "BDT", 5000, "Active", "t", "t"]);
  addAccountRow(fresh, "W003", ["Cash", "W003", "AT-CASH", "Cash", "BDT", 10, "Active", "t", "t"]);
  const restored = fresh.importBackup(JSON.parse(JSON.stringify(backup)), "admin", { restoreMaster: true });
  assert.equal(restored.status, "SUCCESS", restored.message);
  assert.equal(fresh.getAccountBalance_("W001", "Bank"), 6234); // 5000+1234
  assert.equal(fresh.getShopLedgers("admin").shops[0].OutstandingBalance, 100);
  assert.equal(fresh.getWalletById_("W003").Status, "Archived");
});

test("DEMO permissions: USER other wallet denied, SUB_ADMIN archived grant denied", () => {
  const ctx = setup();
  registerWallet(ctx, { walletId: "W003", name: "Old", currency: "BDT", status: "Archived" });
  addAccountRow(ctx, "W003", ["Cash", "W003", "AT-CASH", "Cash", "BDT", 10, "Active", "t", "t"]);
  addUser(ctx, "demo_user", "User", ["W001"], JSON.stringify(["ADD_INCOME", "ADD_EXPENSE", "VIEW_TRANSACTIONS"]));
  const denied = ctx.addTransaction({ user: "demo_user", type: "Expense", walletId: "W002", account: "Cash", amount: 10, date: "2026-01-10", description: "x" });
  assert.equal(denied.status, "ERROR");
  addUser(ctx, "demo_sub", "Sub-Admin", ["W001", "W003"], JSON.stringify(["MANAGE_USER_PERMISSIONS"]));
  assert.equal(ctx.updateUserWalletAccess("demo_user", ["W001", "W003"], "demo_sub").status, "ERROR");
  assert.equal(ctx.updateUserWalletAccess("demo_user", ["W001", "W003"], "admin").status, "SUCCESS");
});

test("DEMO offline sync: batch apply + duplicate batch idempotent", () => {
  const ctx = setup();
  const batch = [
    { id: "op-1", action: "addTransaction", params: [{ type: "Expense", walletId: "W001", account: "Cash", amount: 100, date: "2026-01-10", description: "offline food", requestId: "demo-sync-1" }] },
    { id: "op-2", action: "addTransaction", params: [{ type: "Income", walletId: "W001", account: "Cash", amount: 250, date: "2026-01-10", description: "offline income", requestId: "demo-sync-2" }] },
  ];
  const first = ctx.syncBatchAction(batch, "admin");
  assert.equal(first.status, "SUCCESS", first.message);
  assert.equal(first.results.map((r) => r.status).join(","), "SUCCESS,SUCCESS");
  assert.equal(cash(ctx), 1150); // 1000-100+250
  const rowsBefore = walletSheet(ctx, "W001", "Transactions")._rows().length;
  const second = ctx.syncBatchAction(batch, "admin");
  assert.equal(second.status, "SUCCESS", second.message);
  assert.equal(cash(ctx), 1150);
  assert.equal(walletSheet(ctx, "W001", "Transactions")._rows().length, rowsBefore);
});
