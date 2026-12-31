// Client-generated idempotency ids.
//
// Every form that can be submitted while offline needs a stable id per form
// instance so a retried request is deduped by the backend instead of being
// applied twice. Each form prefix (c = transaction, a = loan addition,
// l = loan, p = repayment, s = savings, ...) was previously inlined with the
// same crypto.randomUUID()/Date.now() fallback; this is that helper.
//
// Deliberately dependency-free: it must stay importable from anywhere,
// including offline/worker-adjacent modules.

export function createClientId(prefix = "") {
  const seed =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : Date.now() + Math.random().toString(36).slice(2);
  return `${prefix}${seed}`;
}
