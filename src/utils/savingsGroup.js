// Group-savings presentation math.
//
// A group plan (কমিটি) is a rotating pot: every round each member pays the same
// installment, the collected pot goes to one member, and the next round only
// starts once the running round has been paid out. The backend owns every money
// movement and every gate (contribution caps, payout rules); this module only
// derives the numbers the screens render, so the UI never invents a second set
// of rules.
//
// Pure functions only — no React, no app state — so they can be unit tested
// with `node --test`.

function toInt(value) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? n : 0;
}

function statusOf(record) {
  return String(record?.Status || "").toUpperCase();
}

function isPaid(record) {
  return statusOf(record) === "PAID";
}

// How many people are in the committee. The live member list always wins so a
// stale Group_MemberCount column can never change what the screen shows.
export function groupMemberCount(group, members) {
  const live = Array.isArray(members) ? members.length : 0;
  if (live > 0) return live;
  return Math.max(0, toInt(group?.MemberCount));
}

// What one full round collects: every member pays the same installment.
export function groupPerRoundTotal(group, members) {
  const contribution = Number(group?.Contribution) || 0;
  return contribution * groupMemberCount(group, members);
}

// Everything the group details header needs about the cycle.
export function groupCycle({ plan, members, rounds } = {}) {
  const group = plan?.Group || {};
  const roundList = Array.isArray(rounds) ? rounds : [];

  const memberCount = groupMemberCount(group, members);
  const contribution = Number(group?.Contribution) || 0;
  const perRoundTotal = contribution * memberCount;

  // Only a PAID round is finished: payout is blocked until everyone has paid,
  // so "collected + paid out" is the single definition of a completed round.
  const completedRounds = roundList
    .filter(isPaid)
    .slice()
    .sort((a, b) => toInt(a.Round) - toInt(b.Round));
  const openRounds = roundList
    .filter((r) => !isPaid(r))
    .slice()
    .sort((a, b) => toInt(a.Round) - toInt(b.Round));
  const runningRound = openRounds[0] || null;

  const highestRound = roundList.reduce((max, r) => Math.max(max, toInt(r.Round)), 0);
  const totalRounds = Math.max(toInt(group.Rounds), memberCount, highestRound);
  const paidCount = completedRounds.length;
  const remainingRounds = Math.max(0, totalRounds - paidCount);
  // A finished committee has no running round, so the UI can show a done state
  // instead of a phantom "next round" with nothing to collect.
  const isComplete = totalRounds > 0 && paidCount >= totalRounds;

  // If no round row exists yet the committee is still on round 1.
  const runningRoundNumber = isComplete
    ? null
    : (runningRound
      ? toInt(runningRound.Round)
      : (totalRounds > 0 ? Math.min(totalRounds, paidCount + 1) : 1));

  const runningCollected = isComplete ? 0 : (Number(runningRound?.CollectedAmount) || 0);
  const runningExpected = isComplete ? 0 : (Number(runningRound?.ExpectedAmount) || perRoundTotal);

  return {
    memberCount,
    contribution,
    perRoundTotal,
    totalRounds,
    paidCount,
    remainingRounds,
    isComplete,
    runningRound,
    runningRoundNumber,
    runningCollected,
    runningExpected,
    completedRounds,
  };
}

// One row per member for a given round. Members who have not paid yet have no
// obligation row in the sheet, so they are rendered as unpaid with the plan's
// installment as their required amount.
export function groupRoundRows({ members, obligations, round, contribution } = {}) {
  const memberList = Array.isArray(members) ? members : [];
  const obligationList = Array.isArray(obligations) ? obligations : [];
  const roundNumber = toInt(round);
  const requiredDefault = Number(contribution) || 0;

  const byMember = new Map();
  obligationList.forEach((o) => {
    if (toInt(o?.Round) === roundNumber) byMember.set(String(o?.MemberID), o);
  });

  return memberList.map((member) => {
    const obligation = byMember.get(String(member?.MemberID));
    const required = Number(obligation?.RequiredAmount) || requiredDefault;
    const paid = Number(obligation?.PaidAmount) || 0;
    return {
      MemberID: member?.MemberID,
      MemberName: member?.MemberName || "—",
      IsSelf: !!member?.IsSelf,
      RequiredAmount: required,
      PaidAmount: paid,
      RemainingAmount: Math.max(0, required - paid),
      Status: obligation ? (obligation.EffectiveStatus || obligation.Status || "UNPAID") : "UNPAID",
    };
  });
}
