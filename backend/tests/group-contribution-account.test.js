"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { seedV2LegacyContext } = require("./v2-fixture.js");

test("GROUP contribution: non-self needs no account, self still debits", () => {
  const ctx = seedV2LegacyContext({});
  const created = ctx.createSavingsPlan({
    user: "admin", type: "GROUP", name: "Committee", walletId: "W001",
    account: "Bank", startDate: "2026-01-01", contribution: 100, rounds: 2,
    frequency: "MONTHLY", members: [{ name: "Me" }, { name: "Other" }],
  });
  assert.equal(created.status, "SUCCESS", created.message);
  const planId = created.plan.PlanID;
  const details = ctx.getSavingsPlanDetails(planId, "admin");
  const [selfId, otherId] = details.members.map((m) => m.MemberID);
  assert.equal(ctx.updateSavingsGroupMember({ memberId: selfId, isSelf: true }, "admin").status, "SUCCESS");
  const before = ctx.getAccountBalance_("W001", "Bank");

  // Empty account, and even a bogus account, are ignored for non-self.
  const other = ctx.recordSavingsGroupContribution({
    user: "admin", planId, memberId: otherId, amount: 100, date: "2026-01-10",
    round: 1, account: "", requestId: "other-no-account",
  });
  assert.equal(other.status, "SUCCESS", other.message);
  assert.equal(other.transaction, null);
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), before);

  // Retry with a different (ignored) account replays, not DUPLICATE_REQUEST.
  const retry = ctx.recordSavingsGroupContribution({
    user: "admin", planId, memberId: otherId, amount: 100, date: "2026-01-10",
    round: 1, account: "Bogus", requestId: "other-no-account",
  });
  assert.equal(retry.status, "SUCCESS", retry.message);
  assert.equal(retry.duplicated, true);
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), before);

  const self = ctx.recordSavingsGroupContribution({
    user: "admin", planId, memberId: selfId, amount: 100, date: "2026-01-10",
    round: 1, account: "Bank", requestId: "self-with-account",
  });
  assert.equal(self.status, "SUCCESS", self.message);
  assert.equal(ctx.getAccountBalance_("W001", "Bank"), before - 100);
});
