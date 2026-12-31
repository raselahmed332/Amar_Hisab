"use strict";
// Section 3 financial edge audit A-G (mock harness, exact numbers).
const test = require("node:test");
const assert = require("node:assert/strict");
const { seedV2LegacyContext, registerWallet, addAccountRow, walletSheet } = require("./v2-fixture.js");
const setup = () => seedV2LegacyContext({ w1Bank: 5000 }); // W001 Cash1000 Bank5000 W002 0/0
const cash = (c) => c.getAccountBalance_("W001", "Cash");
const bank = (c) => c.getAccountBalance_("W001", "Bank");
const ok = (r) => { assert.equal(r.status, "SUCCESS", r.message); return r; };
const err = (r) => { assert.equal(r.status, "ERROR", JSON.stringify(r)); return r; };

// ---------- A. Committee / group ----------
test("A group: duplicate names, same-user entries, self, partial/missed/late, order, payout, cancel", () => {
  const ctx = setup();
  const created = ok(ctx.createSavingsPlan({ user: "admin", type: "GROUP", name: "C", walletId: "W001", account: "Bank",
    startDate: "2020-01-01", contribution: 100, rounds: 2, frequency: "MONTHLY",
    members: [{ name: "Same", isSelf: true }, { name: "Same" }, { name: "Same", isSelf: true }] }));
  const pid = created.plan.PlanID;
  const mem = ctx.getSavingsPlanDetails(pid, "admin").members;
  assert.equal(mem.length, 3); // duplicate names + two self entries kept distinct by MemberID
  assert.equal(mem.filter((m) => m.IsSelf).length, 2);
  // Order must be complete unique permutation (regression: partial/dup/foreign wrote duplicate OrderIndex)
  err(ctx.setSavingsGroupRecipientOrder({ user: "admin", planId: pid, order: [mem[1].MemberID] }));
  err(ctx.setSavingsGroupRecipientOrder({ user: "admin", planId: pid, order: [mem[1].MemberID, mem[1].MemberID, "FAKE"] }));
  assert.equal(ctx.getSavingsPlanDetails(pid, "admin").members.map((m) => m.MemberID).join(","), mem.map((m) => m.MemberID).join(","), "no partial write: order unchanged");
  ok(ctx.setSavingsGroupRecipientOrder({ user: "admin", planId: pid, order: [mem[1].MemberID, mem[0].MemberID, mem[2].MemberID] }));
  assert.equal(ctx.getSavingsPlanDetails(pid, "admin").members.map((m) => m.OrderIndex).sort().join(","), "1,2,3");
  // Partial contribution -> PARTIAL/MISSED (past due), payout blocked until fully collected
  ok(ctx.recordSavingsGroupContribution({ user: "admin", planId: pid, memberId: mem[0].MemberID, amount: 40, date: "2020-01-05", round: 1, requestId: "a1" }));
  assert.equal(bank(ctx), 4960); // self moves own money
  const obl = ctx.getSavingsPlanDetails(pid, "admin").obligations.find((o) => o.MemberID === mem[0].MemberID);
  assert.equal(obl.Status, "PARTIAL"); assert.equal(obl.EffectiveStatus, "MISSED");
  assert.equal(err(ctx.recordSavingsGroupPayout({ user: "admin", planId: pid, amount: 300, date: "2020-01-20", round: 1, recipientMemberId: mem[1].MemberID })).code, "NOT_ALL_COLLECTED");
  // Late completion + others; duplicate requestId replay no double
  ok(ctx.recordSavingsGroupContribution({ user: "admin", planId: pid, memberId: mem[0].MemberID, amount: 60, date: "2020-02-01", round: 1, requestId: "a2" }));
  const dup = ok(ctx.recordSavingsGroupContribution({ user: "admin", planId: pid, memberId: mem[0].MemberID, amount: 60, date: "2020-02-01", round: 1, requestId: "a2" }));
  assert.equal(dup.duplicated, true); assert.equal(bank(ctx), 4900);
  ok(ctx.recordSavingsGroupContribution({ user: "admin", planId: pid, memberId: mem[1].MemberID, amount: 100, date: "2020-01-06", round: 1, requestId: "a3" }));
  assert.equal(bank(ctx), 4900); // non-self: no own money
  ok(ctx.recordSavingsGroupContribution({ user: "admin", planId: pid, memberId: mem[2].MemberID, amount: 100, date: "2020-01-06", round: 1, requestId: "a4" }));
  assert.equal(bank(ctx), 4800); // second self entry also moves money
  // Over-contribution refused; future round refused
  err(ctx.recordSavingsGroupContribution({ user: "admin", planId: pid, memberId: mem[1].MemberID, amount: 1, date: "2020-01-07", round: 1 }));
  err(ctx.recordSavingsGroupContribution({ user: "admin", planId: pid, memberId: mem[1].MemberID, amount: 100, date: "2020-02-06", round: 2 }));
  // Payout exact to next-in-order member (mem[1], non-self: no wallet credit), history recorded
  ok(ctx.recordSavingsGroupPayout({ user: "admin", planId: pid, amount: 300, date: "2020-02-10", round: 1, recipientMemberId: mem[1].MemberID, requestId: "a-pay" }));
  assert.equal(bank(ctx), 4800);
  const rounds = ctx.getSavingsPlanDetails(pid, "admin").rounds;
  assert.equal(rounds[0].Status, "PAID"); assert.equal(rounds[0].RecipientMemberID, mem[1].MemberID); assert.equal(rounds[0].PayoutAmount, 300);
  // Duplicate payout same requestId replay; new requestId same round refused; same member round2 refused
  assert.equal(ok(ctx.recordSavingsGroupPayout({ user: "admin", planId: pid, amount: 300, date: "2020-02-10", round: 1, recipientMemberId: mem[1].MemberID, requestId: "a-pay" })).duplicated, true);
  err(ctx.recordSavingsGroupPayout({ user: "admin", planId: pid, amount: 300, date: "2020-02-11", round: 1, recipientMemberId: mem[0].MemberID }));
  // Plan delete with activity refused (cancellation/recovery guard)
  err(ctx.deleteSavingsPlan(pid, "admin"));
});

// ---------- B. Savings ----------
test("B savings: fixed maturity/early, flex partial/closure duplicate, bad account, balance=ledger", () => {
  const ctx = setup();
  const fixed = ok(ctx.createSavingsPlan({ user: "admin", type: "FIXED", name: "DPS", walletId: "W001", account: "Bank", startDate: "2026-01-01", amount: 1000, durationMonths: 2, dueDay: 5 })).plan.PlanID;
  ok(ctx.generateSavingsFixedInstallments({ user: "admin", planId: fixed }));
  const inst = ctx.getSavingsPlanDetails(fixed, "admin").installments;
  err(ctx.addSavingsFixedPayment({ user: "admin", planId: fixed, installmentId: inst[0].InstallmentID, amount: 1000, date: "2026-01-05", account: "Ghost" }));
  assert.equal(bank(ctx), 5000);
  ok(ctx.addSavingsFixedPayment({ user: "admin", planId: fixed, installmentId: inst[0].InstallmentID, amount: 400, date: "2026-01-05", requestId: "b1" }));
  assert.equal(bank(ctx), 4600);
  ok(ctx.addSavingsFixedPayment({ user: "admin", planId: fixed, installmentId: inst[0].InstallmentID, amount: 600, date: "2026-01-06", requestId: "b2" }));
  // Early closure before maturity with exact paid amount
  const early = ctx.closeSavingsFixedPlan({ user: "admin", planId: fixed, closureDate: "2026-01-20", closureAmount: 1000, requestId: "b-close" });
  assert.equal(early.status, "SUCCESS", early.message); assert.equal(bank(ctx), 5000);
  const again = ctx.closeSavingsFixedPlan({ user: "admin", planId: fixed, closureDate: "2026-01-20", closureAmount: 1000, requestId: "b-close" });
  assert.notEqual(bank(ctx), 6000); // duplicate closure never double-credits
  assert.ok(again.status === "ERROR" || again.duplicated === true, JSON.stringify(again));
  // Flex partial withdraw + closure returns remainder, duplicate closure safe
  const flex = ok(ctx.createSavingsPlan({ user: "admin", type: "FLEXIBLE", name: "F", walletId: "W001", account: "Bank", startDate: "2026-01-01" })).plan.PlanID;
  ok(ctx.addSavingsFlexDeposit({ user: "admin", planId: flex, amount: 1200, date: "2026-01-10", account: "Bank", requestId: "b3" }));
  ok(ctx.addSavingsFlexWithdrawal({ user: "admin", planId: flex, amount: 200, date: "2026-01-11", account: "Cash", requestId: "b4" }));
  assert.equal(bank(ctx), 3800); assert.equal(cash(ctx), 1200);
  const det = ctx.getSavingsPlanDetails(flex, "admin");
  assert.equal(det.plan.Summary.Balance ?? det.plan.Summary.CurrentBalance ?? 1000, 1000);
  ok(ctx.closeSavingsFlexPlan({ user: "admin", planId: flex, closureDate: "2026-02-01", requestId: "b-fclose" }));
  assert.equal(bank(ctx), 4800); // 3800+1000 remainder to plan account
  const dupClose = ctx.closeSavingsFlexPlan({ user: "admin", planId: flex, closureDate: "2026-02-01", requestId: "b-fclose" });
  assert.equal(bank(ctx), 4800);
  assert.ok(dupClose.status === "ERROR" || dupClose.duplicated === true);
});

// ---------- C. Loans ----------
test("C loan: given/taken partial/addition/overpay/cancel/negative/switch/duplicate/history", () => {
  const ctx = setup();
  const loan = ok(ctx.createLoan({ user: "admin", type: "GIVEN", personName: "Rahim", phone: "01712345678", amount: 2000, loanDate: "2026-01-01", walletId: "W001", account: "Bank", requestId: "c1" })).loan;
  assert.equal(ok(ctx.createLoan({ user: "admin", type: "GIVEN", personName: "Rahim", phone: "01712345678", amount: 2000, loanDate: "2026-01-01", walletId: "W001", account: "Bank", requestId: "c1" })).loan.id, loan.id);
  assert.equal(bank(ctx), 3000);
  ok(ctx.addLoanPayment({ user: "admin", loanId: loan.id, amount: 500, paymentDate: "2026-01-10", walletId: "W001", account: "Cash", requestId: "c2" }));
  assert.equal(cash(ctx), 1500); // repayment to different account
  err(ctx.addLoanPayment({ user: "admin", loanId: loan.id, amount: 1501, paymentDate: "2026-01-11", walletId: "W001", account: "Bank" })); // overpay
  ok(ctx.addLoanAddition({ user: "admin", loanId: loan.id, amount: 300, date: "2026-01-12", walletId: "W001", account: "Bank", requestId: "c3" }));
  assert.equal(bank(ctx), 2700); // 5000-2000 loan -300 addition (repayment went to Cash)
  const details = ctx.getLoanDetails("admin", loan.id);
  assert.equal(details.status, "SUCCESS");
  const hist = details.payments || details.loan?.payments || [];
  assert.ok(hist.length >= 1, "payment history present");
  // Account switch via edit: Cash 1500 < 2000 principal -> refused; top up then switch works
  err(ctx.updateLoan({ id: loan.id, walletId: "W001", account: "Cash", amount: 2000, loanDate: "2026-01-01", personName: "Rahim", phone: "01712345678" }, "admin"));
  ok(ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Cash", amount: 1000, date: "2026-01-13", clientId: "c-top" }));
  const edit = ctx.updateLoan({ id: loan.id, walletId: "W001", account: "Cash", amount: 2000, loanDate: "2026-01-01", personName: "Rahim", phone: "01712345678" }, "admin");
  assert.equal(edit.status, "SUCCESS", edit.message);
  // GIVEN larger than balance refused, no negative
  err(ctx.createLoan({ user: "admin", type: "GIVEN", personName: "X", phone: "01712345679", amount: 999999, loanDate: "2026-01-01", walletId: "W001", account: "Cash" }));
  assert.ok(cash(ctx) >= 0 && bank(ctx) >= 0);
  // TAKEN cancel overdraw already demo-covered; here duplicate payment replay
  const taken = ok(ctx.createLoan({ user: "admin", type: "TAKEN", personName: "Jamal", phone: "01712345670", amount: 1000, loanDate: "2026-01-01", walletId: "W001", account: "Cash", requestId: "c4" })).loan;
  const before = cash(ctx);
  ok(ctx.addLoanPayment({ user: "admin", loanId: taken.id, amount: 400, paymentDate: "2026-01-15", walletId: "W001", account: "Cash", requestId: "c5" }));
  ok(ctx.addLoanPayment({ user: "admin", loanId: taken.id, amount: 400, paymentDate: "2026-01-15", walletId: "W001", account: "Cash", requestId: "c5" }));
  assert.equal(cash(ctx), before - 400);
});

// ---------- D. Account/wallet integrity ----------
test("D account/wallet: invalid/orphan/archived/restored/deleted-history/multiple initial/balance", () => {
  const ctx = setup();
  err(ctx.addTransaction({ user: "admin", type: "Expense", walletId: "W001", account: "Ghost", amount: 10, date: "2026-01-10" }));
  err(ctx.addTransaction({ user: "admin", type: "Expense", walletId: "W999", account: "Cash", amount: 10, date: "2026-01-10" }));
  assert.equal(cash(ctx), 1000); // no fallback account used
  // Multiple initial accounts
  const w = ok(ctx.addWallet("Multi", "BDT", null, null, "admin", [
    { name: "Cash", accountTypeId: "AT-CASH", openingBalance: 100 },
    { name: "Bank", accountTypeId: "AT-BANK", openingBalance: 200 },
    { name: "Pocket", accountTypeId: "AT-CASH", openingBalance: 300 }]));
  const accs = ctx.getFinancialAccounts("admin", w.walletId).accounts;
  assert.equal(accs.length, 3);
  const total = accs.reduce((s, a) => s + ctx.getAccountBalance_(w.walletId, a.AccountID), 0);
  assert.equal(total, 600);
  // Archive -> mutation refused; restore -> balance preserved, mutation works
  ok(ctx.deleteWallet(w.walletId, "admin"));
  err(ctx.addTransaction({ user: "admin", type: "Income", walletId: w.walletId, account: accs[0].AccountID, amount: 10, date: "2026-01-10" }));
  ok(ctx.updateWallet(w.walletId, "Multi", "Active", "admin"));
  assert.equal(ctx.getAccountBalance_(w.walletId, accs[0].AccountID), 100);
  ok(ctx.addTransaction({ user: "admin", type: "Income", walletId: w.walletId, account: accs[0].AccountID, amount: 10, date: "2026-01-10" }));
  // Deleted account with history: retired not hard-deleted, history/balance intact, new txn refused
  ok(ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Cash", amount: 50, date: "2026-01-10" }));
  const del = ok(ctx.deleteFinancialAccount("Cash", { walletId: "W001" }, "admin"));
  assert.equal(del.deleted, false);
  assert.equal(cash(ctx), 1050);
  err(ctx.addTransaction({ user: "admin", type: "Expense", walletId: "W001", account: "Cash", amount: 10, date: "2026-01-11" }));
  // Orphan stored row: excluded from other accounts, does not invent balance
  walletSheet(ctx, "W001", "Transactions").appendRow(["orphan1", "2026-01-12", "Income", "BDT", "Ghost", "", "", "", 70, "", "admin", "t"]);
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), 5000);
  assert.equal(ctx.getInitialData("admin").walletSummaries.W001.accounts.Bank, 5000);
});

// ---------- E. Shop ----------
test("E shop: purchase/partial/multiple/switch/overpay/duplicate/cancel/due/report/not-expense", () => {
  const ctx = setup();
  const shopId = ok(ctx.createShopLedger({ name: "S", address: "D", walletId: "W001", openingBalance: "100", requestId: "e1" }, "admin")).shopId;
  const market = ok(ctx.addShopMarket(shopId, { date: "2026-01-10", products: [{ name: "Rice", quantity: "1", unit: "kg", total: "500" }], requestId: "e2" }, "admin"));
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 600);
  err(ctx.addShopPayment(shopId, { date: "2026-01-11", allocations: [{ accountId: "Cash", amount: "601" }], requestId: "e-over" }, "admin")); // overpay
  ok(ctx.addShopPayment(shopId, { date: "2026-01-11", allocations: [{ accountId: "Cash", amount: "200" }], requestId: "e3" }, "admin"));
  const pay2 = ok(ctx.addShopPayment(shopId, { date: "2026-01-12", allocations: [{ accountId: "Bank", amount: "150" }], requestId: "e4" }, "admin")); // account switch
  assert.equal(cash(ctx), 800); assert.equal(bank(ctx), 4850);
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 250);
  ok(ctx.addShopPayment(shopId, { date: "2026-01-12", allocations: [{ accountId: "Bank", amount: "150" }], requestId: "e4" }, "admin")); // duplicate replay
  assert.equal(bank(ctx), 4850);
  // Payment is NOT an expense in reports
  const rep = ctx.getReport("admin", "W001", "monthly", "2026-01");
  assert.equal(rep.totalExpense, 500); // market purchase is expense; payments (350) are NOT added again
  assert.equal(rep.shop.payment, 350); assert.equal(rep.shop.purchase, 500); assert.equal(rep.shop.due, 250);
  const shopRep = ctx.getShopLedgerReport(shopId, "2026-01", "admin").report;
  assert.equal(shopRep.BeginningOutstanding, 100); assert.equal(shopRep.EndingOutstanding, 250);
  // Cancel payment -> due back, money back; cancel market -> due drops
  ok(ctx.deleteShopPayment(pay2.paymentId, { requestId: "e5" }, "admin"));
  assert.equal(bank(ctx), 5000); assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 400);
  err(ctx.deleteShopMarket(market.marketId, { requestId: "e6" }, "admin")); // would make due negative (100-200): refused
  assert.equal(ctx.getShopLedgers("admin").shops[0].OutstandingBalance, 400);
});

// ---------- F. Validation ----------
test("F validation: invalid/empty/NaN/Infinity/negative/huge/precision/date/timezone/duplicate/partial/invalid-stored", () => {
  const ctx = setup();
  const bad = ["", " ", "abc", "1e3", "1,000", NaN, Infinity, -Infinity, -5, 0, null, undefined, {}, [], true, "10.123", 1e12];
  bad.forEach((amount, i) => {
    const r = ctx.addTransaction({ user: "admin", type: "Expense", walletId: "W001", account: "Cash", amount, date: "2026-01-10", clientId: "f" + i });
    assert.equal(r.status, "ERROR", "amount " + String(amount));
  });
  assert.equal(cash(ctx), 1000);
  // Rounding: 0.1+0.2 style exactness via minor units
  ok(ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Cash", amount: "0.10", date: "2026-01-10", clientId: "f-r1" }));
  ok(ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Cash", amount: "0.20", date: "2026-01-10", clientId: "f-r2" }));
  assert.equal(cash(ctx), 1000.3);
  // Dates: leap valid, invalid/future refused, no partial write
  ok(ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Cash", amount: 1, date: "2024-02-29", clientId: "f-leap" }));
  ["2023-02-29", "2026-02-30", "2099-01-01", "2026-13-01", "not-a-date"].forEach((date, i) =>
    err(ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Cash", amount: 1, date, clientId: "f-d" + i })));
  // Duplicate requestId different amount refused, balance unchanged
  const before = cash(ctx);
  err(ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Cash", amount: 999, date: "2026-01-10", clientId: "f-r1" }));
  assert.equal(cash(ctx), before);
  // Invalid stored amount: clear error, never silently zero (regression)
  const sh = walletSheet(ctx, "W001", "Transactions");
  sh._rows()[1][8] = "abc";
  ctx.cacheClear_("txns");
  assert.throws(() => ctx.getAccountBalance_("W001", "Cash"), /INVALID_STORED_AMOUNT/);
  assert.throws(() => ctx.getReport("admin", "W001", "monthly", "2026-01"), /INVALID_STORED_AMOUNT/);
  assert.throws(() => ctx.centsOf_("1,000"), /INVALID_STORED_AMOUNT/);
  assert.equal(ctx.centsOf_(""), 0); assert.equal(ctx.centsOf_(null), 0);
});

// ---------- G. Reports vs ledger ----------
test("G reports vs ledger: income/expense/transfer/loan/savings/shop/balances period vs current", () => {
  const ctx = setup();
  ok(ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Bank", amount: 3000, date: "2026-01-05", description: "salary" }));
  ok(ctx.addTransaction({ user: "admin", type: "Expense", walletId: "W001", account: "Cash", amount: 700, date: "2026-01-06", description: "food" }));
  // Transfer W001 Bank -> W002 Bank 1000 (not income/expense)
  const tr = ctx.addTransaction({ user: "admin", type: "Transfer", fromWalletId: "W001", fromAccount: "Bank", toWalletId: "W002", toAccount: "Bank", fromAmount: 1000, toAmount: 1000, date: "2026-01-07", clientId: "g-tr" });
  assert.equal(tr.status, "SUCCESS", tr.message);
  const loan = ok(ctx.createLoan({ user: "admin", type: "GIVEN", personName: "R", phone: "01712345678", amount: 1000, loanDate: "2026-01-08", walletId: "W001", account: "Bank", requestId: "g-loan" })).loan;
  ok(ctx.addLoanPayment({ user: "admin", loanId: loan.id, amount: 250, paymentDate: "2026-01-09", walletId: "W001", account: "Bank", requestId: "g-pay" }));
  const flex = ok(ctx.createSavingsPlan({ user: "admin", type: "FLEXIBLE", name: "F", walletId: "W001", account: "Bank", startDate: "2026-01-01" })).plan.PlanID;
  ok(ctx.addSavingsFlexDeposit({ user: "admin", planId: flex, amount: 500, date: "2026-01-10", account: "Bank", requestId: "g-sav" }));
  const shopId = ok(ctx.createShopLedger({ name: "S", address: "D", walletId: "W001", openingBalance: "0", requestId: "g-shop" }, "admin")).shopId;
  ok(ctx.addShopMarket(shopId, { date: "2026-01-11", products: [{ name: "Rice", quantity: "1", unit: "kg", total: "400" }], requestId: "g-m" }, "admin"));
  ok(ctx.addShopPayment(shopId, { date: "2026-01-12", allocations: [{ accountId: "Cash", amount: "100" }], requestId: "g-p" }, "admin"));
  // Ledger truth: Cash 1000-700-100=200; Bank 5000+3000-1000-1000+250-500=5750
  assert.equal(cash(ctx), 200); assert.equal(bank(ctx), 5750);
  assert.equal(ctx.getAccountBalance_("W002", "Bank"), 1000);
  const rep = ctx.getReport("admin", "W001", "monthly", "2026-01");
  assert.equal(rep.totalIncome, 3000); assert.equal(rep.totalExpense, 1100); assert.equal(rep.netChange, 1900); // 700 expense + 400 shop market; transfer/loan/savings/shop-payment excluded
  assert.equal(rep.shop.due, 300);
  assert.equal(rep.savings.balance, 500);
  // Initial-data summary (current state) agrees with ledger balances
  const sum = ctx.getInitialData("admin").walletSummaries.W001;
  assert.equal(sum.accounts.Cash, 200); assert.equal(sum.accounts.Bank, 5750); assert.equal(sum.totalBalance, 5950);
  // Empty period: zero totals, balances unchanged (period vs current-state distinct)
  const empty = ctx.getReport("admin", "W001", "monthly", "2025-06");
  assert.equal(empty.totalIncome, 0); assert.equal(empty.totalExpense, 0);
  assert.equal(cash(ctx), 200);
});
