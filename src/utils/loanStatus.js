// Loan status → badge tone. Kept apart from STATUS_META (labels/colours) so a
// screen can colour a badge without pulling in the label copy, and so the two
// loan screens cannot drift apart.
export const STATUS_TONE = {
  active: "info",
  partial: "warning",
  paid: "success",
  overdue: "danger",
};

export function statusTone(status) {
  return STATUS_TONE[status] || "neutral";
}
