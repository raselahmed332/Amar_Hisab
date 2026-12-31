"use strict";
// Regression tests for the 2026-12-29 audit fixes in Savings.gs / Loans.gs.
const test = require("node:test");
const assert = require("node:assert");
const { seedV2LegacyContext, walletSheet } = require("./v2-fixture.js");

function setup() { return seedV2LegacyContext({ w1Bank: 5000 }); }
function bank(ctx) { return ctx.getAccountBalance_("W001", "Bank"); }
function cash(ctx) { return ctx.getAccountBalance_("W001", "Cash"); }

function groupPlan(ctx, contribution = 1000) {
  const created = ctx.createSavingsPlan({
    user: "admin", type: "GROUP", name: "Committee", walletId: "W001", account: "Bank",
    startDate: "2026-01-01", contribution, rounds: 2, frequency: "MONTHLY",
    members: [{ name: "Me", isSelf: true }, { name: "Other" }],
  });
  assert.equal(created.status, "SUCCESS", created.message);
  const planId = created.plan.PlanID;
  const members = ctx.getSavingsPlanDetails(planId, "admin").members;
  return { planId, selfId: members[0].MemberID, otherId: members[1].MemberID };
}
function fundRound1(ctx, planId, selfId, otherId, amount = 1000) {
  assert.equal(ctx.recordSavingsGroupContribution({ user: "admin", planId, memberId: selfId, amount, date: "2026-01-10", round: 1, requestId: "fund-self" }).status, "SUCCESS");
  assert.equal(ctx.recordSavingsGroupContribution({ user: "admin", planId, memberId: otherId, amount, date: "2026-01-10", round: 1, requestId: "fund-other" }).status, "SUCCESS");
}

test("group payout: 99999 / fake recipient / early+future date rejected, exact amount + requestId replay works", () => {
  const ctx = setup();
  const { planId, selfId, otherId } = groupPlan(ctx);
  fundRound1(ctx, planId, selfId, otherId);
  assert.equal(bank(ctx), 4000);
  const big = ctx.recordSavingsGroupPayout({ user: "admin", planId, amount: 99999, date: "2026-01-20", round: 1, recipientMemberId: selfId });
  assert.equal(big.status, "ERROR"); assert.equal(big.code, "PAYOUT_AMOUNT_MISMATCH");
  assert.equal(bank(ctx), 4000);
  const fake = ctx.recordSavingsGroupPayout({ user: "admin", planId, amount: 2000, date: "2026-01-20", round: 1, recipientMemberId: "FAKE" });
  assert.equal(fake.code, "INVALID_MEMBER");
  assert.equal(ctx.recordSavingsGroupPayout({ user: "admin", planId, amount: 2000, date: "2025-12-31", round: 1, recipientMemberId: selfId }).code, "INVALID_DATE");
  assert.equal(ctx.recordSavingsGroupPayout({ user: "admin", planId, amount: 2000, date: "2099-01-01", round: 1, recipientMemberId: selfId }).code, "INVALID_DATE");
  const ok = ctx.recordSavingsGroupPayout({ user: "admin", planId, amount: 2000, date: "2026-01-20", round: 1, recipientMemberId: selfId, requestId: "pay1" });
  assert.equal(ok.status, "SUCCESS", ok.message);
  assert.equal(bank(ctx), 6000);
  const retry = ctx.recordSavingsGroupPayout({ user: "admin", planId, amount: 2000, date: "2026-01-20", round: 1, recipientMemberId: selfId, requestId: "pay1" });
  assert.equal(retry.status, "SUCCESS"); assert.equal(retry.duplicated, true);
  assert.equal(bank(ctx), 6000);
  const conflict = ctx.recordSavingsGroupPayout({ user: "admin", planId, amount: 2000, date: "2026-01-21", round: 1, recipientMemberId: selfId, requestId: "pay1" });
  assert.equal(conflict.code, "DUPLICATE_REQUEST");
  // Membership frozen after payout.
  assert.equal(ctx.addSavingsGroupMember({ user: "admin", planId, memberName: "Late" }).code, "ROUNDS_LOCKED");
});

test("group contribution: fake member, future round, top-up retry idempotency", () => {
  const ctx = setup();
  const { planId, selfId } = groupPlan(ctx, 1000);
  assert.equal(ctx.recordSavingsGroupContribution({ user: "admin", planId, memberId: "FAKE", amount: 1000, date: "2026-01-10", round: 1 }).code, "INVALID_MEMBER");
  assert.equal(ctx.recordSavingsGroupContribution({ user: "admin", planId, memberId: selfId, amount: 100, date: "2026-01-10", round: 2 }).code, "ROUND_NOT_OPEN");
  assert.equal(ctx.recordSavingsGroupContribution({ user: "admin", planId, memberId: selfId, amount: 300, date: "2026-01-10", round: 1, requestId: "rA" }).status, "SUCCESS");
  assert.equal(ctx.recordSavingsGroupContribution({ user: "admin", planId, memberId: selfId, amount: 300, date: "2026-01-11", round: 1, requestId: "rB" }).status, "SUCCESS");
  assert.equal(bank(ctx), 4400);
  const retryB = ctx.recordSavingsGroupContribution({ user: "admin", planId, memberId: selfId, amount: 300, date: "2026-01-11", round: 1, requestId: "rB" });
  assert.equal(retryB.duplicated, true);
  const retryA = ctx.recordSavingsGroupContribution({ user: "admin", planId, memberId: selfId, amount: 300, date: "2026-01-10", round: 1, requestId: "rA" });
  assert.equal(retryA.duplicated, true);
  assert.equal(bank(ctx), 4400);
  const details = ctx.getSavingsPlanDetails(planId, "admin");
  assert.equal(details.obligations[0].PaidAmount, 600);
  assert.equal(ctx.recordSavingsGroupContribution({ user: "admin", planId, memberId: selfId, amount: 301, date: "2026-01-11", round: 1, requestId: "rB" }).code, "DUPLICATE_REQUEST");
});

test("member add with explicit orderIndex does not crash and dedupes on retry", () => {
  const ctx = setup();
  const created = ctx.createSavingsPlan({ user: "admin", type: "GROUP", name: "G", walletId: "W001", account: "Bank", startDate: "2026-01-01", contribution: 100, rounds: 2, frequency: "MONTHLY" });
  const planId = created.plan.PlanID;
  const add = ctx.addSavingsGroupMember({ user: "admin", planId, memberName: "A", orderIndex: 1, requestId: "m1" });
  assert.equal(add.status, "SUCCESS", add.message);
  const retry = ctx.addSavingsGroupMember({ user: "admin", planId, memberName: "A", orderIndex: 1, requestId: "m1" });
  assert.equal(retry.duplicated, true);
  assert.equal(ctx.getSavingsPlanDetails(planId, "admin").members.length, 1);
});

test("flex delete cannot create money; type validated; withdrawal delete cannot overdraw wallet", () => {
  const ctx = setup();
  const created = ctx.createSavingsPlan({ user: "admin", type: "FLEXIBLE", name: "Flex", walletId: "W001", account: "Bank", startDate: "2026-01-01" });
  const planId = created.plan.PlanID;
  ctx.addSavingsFlexDeposit({ user: "admin", planId, amount: 1000, date: "2026-01-10", account: "Bank", requestId: "d1" });
  ctx.addSavingsFlexWithdrawal({ user: "admin", planId, amount: 1000, date: "2026-01-11", account: "Bank", requestId: "w1" });
  assert.equal(bank(ctx), 5000);
  const details = ctx.getSavingsPlanDetails(planId, "admin");
  const delDep = ctx.deleteSavingsFlexTransaction(details.deposits[0].DepositID, "deposit", "admin");
  assert.equal(delDep.status, "ERROR"); assert.equal(delDep.code, "INSUFFICIENT_SAVINGS");
  assert.equal(bank(ctx), 5000);
  assert.equal(ctx.deleteSavingsFlexTransaction(details.deposits[0].DepositID, "bogus", "admin").code, "INVALID_TYPE");
  // Spend the withdrawn money via a second plan deposit, then deleting the
  // withdrawal would overdraw Bank.
  const p2 = ctx.createSavingsPlan({ user: "admin", type: "FLEXIBLE", name: "Flex2", walletId: "W001", account: "Bank", startDate: "2026-01-01" }).plan.PlanID;
  ctx.addSavingsFlexDeposit({ user: "admin", planId: p2, amount: 4900, date: "2026-01-12", account: "Bank" });
  assert.equal(bank(ctx), 100);
  const delWd = ctx.deleteSavingsFlexTransaction(details.withdrawals[0].WithdrawalID, "withdrawal", "admin");
  assert.equal(delWd.code, "INSUFFICIENT_BALANCE");
  assert.equal(bank(ctx), 100);
});

test("fixed payment retry history + closure amount capped/defaulted to paid", () => {
  const ctx = setup();
  const planId = ctx.createSavingsPlan({ user: "admin", type: "FIXED", name: "DPS", walletId: "W001", account: "Bank", startDate: "2026-01-01", amount: 1000, durationMonths: 2, dueDay: 5 }).plan.PlanID;
  assert.equal(ctx.generateSavingsFixedInstallments({ user: "admin", planId }).status, "SUCCESS");
  assert.equal(ctx.generateSavingsFixedInstallments({ user: "admin", planId }).code, "ALREADY_GENERATED");
  const instId = ctx.getSavingsPlanDetails(planId, "admin").installments[0].InstallmentID;
  ctx.addSavingsFixedPayment({ user: "admin", planId, installmentId: instId, amount: 300, date: "2026-02-05", requestId: "FA" });
  ctx.addSavingsFixedPayment({ user: "admin", planId, installmentId: instId, amount: 300, date: "2026-02-06", requestId: "FB" });
  assert.equal(bank(ctx), 4400);
  const retry = ctx.addSavingsFixedPayment({ user: "admin", planId, installmentId: instId, amount: 300, date: "2026-02-05", requestId: "FA" });
  assert.equal(retry.duplicated, true);
  assert.equal(bank(ctx), 4400);
  assert.equal(ctx.getSavingsPlanDetails(planId, "admin").installments[0].ActualAmount, 600);
  const badClose = ctx.closeSavingsFixedPlan({ user: "admin", planId, closureDate: "2026-03-01", closureAmount: 99999 });
  assert.equal(badClose.status, "ERROR"); assert.equal(badClose.code, "INVALID_AMOUNT");
  const close = ctx.closeSavingsFixedPlan({ user: "admin", planId, closureDate: "2026-03-01" });
  assert.equal(close.status, "SUCCESS", close.message);
  assert.equal(close.closureAmount, 600);
  assert.equal(bank(ctx), 5000);
});

function givenLoan(ctx, amount = 4000, account = "Bank") {
  const res = ctx.createLoan({ user: "admin", type: "GIVEN", personName: "Rahim", phone: "01712345678", amount, loanDate: "2026-01-01", walletId: "W001", account, requestId: "loan-" + Math.random() });
  assert.equal(res.status, "SUCCESS", res.message);
  return res.loan.id || res.loan.Id || res.loan.LoanID;
}

test("loan addition retry after draining account replays as duplicated", () => {
  const ctx = setup();
  const loanId = givenLoan(ctx, 4000);
  assert.equal(bank(ctx), 1000);
  const add = { user: "admin", loanId, amount: 1000, date: "2026-01-10", walletId: "W001", account: "Bank", requestId: "add1" };
  assert.equal(ctx.addLoanAddition(add).status, "SUCCESS");
  assert.equal(bank(ctx), 0);
  const retry = ctx.addLoanAddition(add);
  assert.equal(retry.status, "SUCCESS", retry.message);
  assert.equal(retry.duplicated, true);
  assert.equal(bank(ctx), 0);
  assert.equal(ctx.addLoanAddition({ ...add, amount: 999 }).code, "DUPLICATE_REQUEST");
});

test("loan account-change edit cannot drive destination negative", () => {
  const ctx = setup();
  const loanId = givenLoan(ctx, 4000, "Bank");
  const edit = ctx.updateLoan({ id: loanId, walletId: "W001", account: "Cash", amount: 4000, loanDate: "2026-01-01", personName: "Rahim", phone: "01712345678" }, "admin");
  assert.equal(edit.status, "ERROR");
  assert.equal(edit.code, "INSUFFICIENT_BALANCE");
  assert.equal(cash(ctx), 1000);
  assert.equal(bank(ctx), 1000);
});

test("loan date edit cannot strand repayments; future dates rejected; formula name stored safe", () => {
  const ctx = setup();
  const res = ctx.createLoan({ user: "admin", type: "GIVEN", personName: "=IMPORTXML(\"https://x.example\")", phone: "01712345678", amount: 500, loanDate: "2026-01-01", walletId: "W001", account: "Bank" });
  assert.equal(res.status, "SUCCESS", res.message);
  const loanId = res.loan.id;
  const loansSheet = walletSheet(ctx, "W001", "Loans");
  const storedName = loansSheet.getRange(2, 5).getValue();
  assert.ok(String(storedName).startsWith("'="), "stored person name must be formula-safe: " + storedName);
  assert.equal(ctx.addLoanPayment({ user: "admin", loanId, amount: 100, paymentDate: "2026-01-10", walletId: "W001", account: "Bank" }).status, "SUCCESS");
  const edit = ctx.updateLoan({ id: loanId, walletId: "W001", account: "Bank", amount: 500, loanDate: "2026-02-01", personName: "Rahim", phone: "01712345678" }, "admin");
  assert.equal(edit.code, "INVALID_DATE");
  assert.equal(ctx.addLoanPayment({ user: "admin", loanId, amount: 100, paymentDate: "2099-01-01", walletId: "W001", account: "Bank" }).code, "INVALID_DATE");
});

test("loan edit with missing wallet-effect row errors instead of silently proceeding", () => {
  const ctx = setup();
  const loanId = givenLoan(ctx, 500, "Bank");
  const tx = walletSheet(ctx, "W001", "Transactions");
  for (let r = 2; r <= tx.getLastRow(); r++) {
    if (String(tx.getRange(r, 1).getValue()) === "L_" + loanId) { tx.deleteRow(r); break; }
  }
  const edit = ctx.updateLoan({ id: loanId, walletId: "W001", account: "Bank", amount: 600, loanDate: "2026-01-01", personName: "Rahim", phone: "01712345678" }, "admin");
  assert.equal(edit.status, "ERROR");
  assert.equal(edit.code, "EFFECT_ROW_MISSING");
});
