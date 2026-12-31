import test from "node:test";
import assert from "node:assert/strict";

import {
  groupMemberCount,
  groupPerRoundTotal,
  groupCycle,
  groupRoundRows,
} from "../src/utils/savingsGroup.js";

const members = [
  { MemberID: "M1", MemberName: "করিম", IsSelf: true },
  { MemberID: "M2", MemberName: "রহিম", IsSelf: false },
  { MemberID: "M3", MemberName: "সালাম", IsSelf: false },
  { MemberID: "M4", MemberName: "হাসান", IsSelf: false },
  { MemberID: "M5", MemberName: "জামাল", IsSelf: false },
];

function planWith({ contribution = 200, memberCount = 5, rounds = 5 } = {}) {
  return { Group: { Contribution: contribution, MemberCount: memberCount, Rounds: rounds } };
}

test("groupMemberCount prefers the live member list", () => {
  assert.equal(groupMemberCount({ MemberCount: 9 }, members), 5);
});

test("groupMemberCount falls back to the stored count", () => {
  assert.equal(groupMemberCount({ MemberCount: 7 }, []), 7);
  assert.equal(groupMemberCount({}, undefined), 0);
  assert.equal(groupMemberCount({ MemberCount: "4" }, null), 4);
});

test("groupPerRoundTotal is installment x member count", () => {
  // 5 members contributing 200 each collect 1,000 a round.
  assert.equal(groupPerRoundTotal({ Contribution: 200, MemberCount: 5 }, members), 1000);
  assert.equal(groupPerRoundTotal({ Contribution: "200" }, members), 1000);
  assert.equal(groupPerRoundTotal({}, []), 0);
});

test("groupCycle finds the running round and remaining rounds", () => {
  const rounds = [
    { Round: 1, Status: "PAID", CollectedAmount: 1000, ExpectedAmount: 1000, PayoutAmount: 1000, RecipientMemberID: "M1" },
    { Round: 2, Status: "OPEN", CollectedAmount: 400, ExpectedAmount: 1000 },
  ];

  const cycle = groupCycle({ plan: planWith(), members, rounds });

  assert.equal(cycle.memberCount, 5);
  assert.equal(cycle.contribution, 200);
  assert.equal(cycle.perRoundTotal, 1000);
  assert.equal(cycle.totalRounds, 5);
  assert.equal(cycle.paidCount, 1);
  assert.equal(cycle.remainingRounds, 4);
  assert.equal(cycle.runningRoundNumber, 2);
  assert.equal(cycle.runningCollected, 400);
  assert.equal(cycle.runningExpected, 1000);
  assert.equal(cycle.isComplete, false);
  assert.deepEqual(cycle.completedRounds.map((r) => r.Round), [1]);
});

test("groupCycle sorts completed rounds and tolerates unsorted input", () => {
  const rounds = [
    { Round: 3, Status: "PAID" },
    { Round: 1, Status: "PAID" },
    { Round: 2, Status: "PAID" },
  ];

  const cycle = groupCycle({ plan: planWith({ rounds: 3 }), members: members.slice(0, 3), rounds });

  assert.deepEqual(cycle.completedRounds.map((r) => r.Round), [1, 2, 3]);
  assert.equal(cycle.paidCount, 3);
  assert.equal(cycle.remainingRounds, 0);
  assert.equal(cycle.runningRound, null);
});

test("groupCycle starts at round 1 when nothing has been recorded", () => {
  const cycle = groupCycle({ plan: planWith(), members, rounds: [] });

  assert.equal(cycle.runningRound, null);
  assert.equal(cycle.runningRoundNumber, 1);
  assert.equal(cycle.runningCollected, 0);
  assert.equal(cycle.runningExpected, 1000);
  assert.equal(cycle.paidCount, 0);
  assert.equal(cycle.remainingRounds, 5);
});

test("groupCycle falls back to member count when Group.Rounds is missing", () => {
  const cycle = groupCycle({ plan: { Group: { Contribution: 200, MemberCount: 0 } }, members, rounds: [] });

  assert.equal(cycle.totalRounds, 5);
  assert.equal(cycle.remainingRounds, 5);
});

test("groupCycle never reports negative remaining rounds", () => {
  const rounds = [
    { Round: 1, Status: "PAID" },
    { Round: 1, Status: "PAID" },
  ];
  const cycle = groupCycle({ plan: { Group: { Contribution: 200, MemberCount: 0, Rounds: 1 } }, members: [], rounds });

  assert.equal(cycle.remainingRounds, 0);
});

test("groupCycle marks a finished committee as complete", () => {
  const rounds = [1, 2, 3].map((n) => ({ Round: n, Status: "PAID" }));
  const cycle = groupCycle({ plan: planWith({ rounds: 3 }), members: members.slice(0, 3), rounds });

  assert.equal(cycle.isComplete, true);
  assert.equal(cycle.runningRoundNumber, null);
  assert.equal(cycle.runningExpected, 0);
  assert.equal(cycle.runningCollected, 0);
  assert.equal(cycle.remainingRounds, 0);
});

test("groupRoundRows merges obligations with every member", () => {
  const obligations = [
    { Round: "2", MemberID: "M1", RequiredAmount: 200, PaidAmount: 200, Status: "PAID", EffectiveStatus: "PAID" },
    { Round: "2", MemberID: "M2", RequiredAmount: 200, PaidAmount: 100, Status: "PARTIAL", EffectiveStatus: "PARTIAL" },
    // A different round must be ignored.
    { Round: "1", MemberID: "M3", RequiredAmount: 200, PaidAmount: 200, Status: "PAID" },
  ];

  const rows = groupRoundRows({ members, obligations, round: 2, contribution: 200 });

  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map((r) => r.MemberID), ["M1", "M2", "M3", "M4", "M5"]);

  assert.deepEqual(rows[0], {
    MemberID: "M1",
    MemberName: "করিম",
    IsSelf: true,
    RequiredAmount: 200,
    PaidAmount: 200,
    RemainingAmount: 0,
    Status: "PAID",
  });

  assert.equal(rows[1].Status, "PARTIAL");
  assert.equal(rows[1].RemainingAmount, 100);

  // No obligation for this round: unpaid, nothing collected yet.
  assert.equal(rows[2].Status, "UNPAID");
  assert.equal(rows[2].PaidAmount, 0);
  assert.equal(rows[2].RequiredAmount, 200);
  assert.equal(rows[2].RemainingAmount, 200);
});

test("groupRoundRows uses the installment when an obligation has no required amount", () => {
  const rows = groupRoundRows({
    members: [members[0]],
    obligations: [{ Round: 1, MemberID: "M1", RequiredAmount: "", PaidAmount: 0, Status: "UNPAID" }],
    round: 1,
    contribution: 250,
  });

  assert.equal(rows[0].RequiredAmount, 250);
  assert.equal(rows[0].RemainingAmount, 250);
});

test("groupRoundRows is safe with no members or obligations", () => {
  assert.deepEqual(groupRoundRows(), []);
  assert.deepEqual(groupRoundRows({ members: [], obligations: [], round: 1 }), []);
});
