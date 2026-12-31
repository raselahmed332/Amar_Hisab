// Loan domain logic only. Money lives in utils/currency.js, dates in
// utils/dates.js, and there is exactly one import path for each: importing
// formatMoney from here used to work through a re-export shim, which made it
// unclear which module owned formatting.
import { todayStr } from "./dates.js";

// Normalize a user-typed phone into a storage/search value: strip spaces,
// dashes and brackets but KEEP the leading "+" (e.g. "+88 0171 234 567").
export function normalizePhone(p) {
  return String(p || "").trim().replace(/[\s()-]/g, "");
}

// Loose, international-friendly check: any 6-15 digits. A leading "0"
// is NOT required (local numbers like 182264656 are accepted) and "+"
// country-code forms (+44, +966...) are accepted. Only clearly broken
// input (too short/long or no digits at all) is rejected so the user
// always gets an explicit inline error instead of a silent dead-end.
export function isValidPhone(p) {
  const s = String(p || "").trim();
  if (!s) return false;
  const digits = s.replace(/\D/g, "");
  return digits.length >= 6 && digits.length <= 15;
}

export function remainingOf(loan) {
  const amount = Number(loan.amount) || 0;
  const repaid = Number(loan.repaid) || 0;
  const n = Number(loan.remaining);
  return Number.isFinite(n) && loan.remaining !== undefined && loan.remaining !== null ? n : Math.max(0, amount - repaid);
}

// Grand total across the original loan amount AND every extra addition:
// totalLoan = originalAmount + SUM(additions). Falls back to the original
// amount for loans created before additions existed.
export function totalAmountOf(loan) {
  if (!loan) return 0;
  if (Number.isFinite(Number(loan.totalAmount)) && loan.totalAmount !== undefined && loan.totalAmount !== null) {
    return Number(loan.totalAmount);
  }
  return (Number(loan.amount) || 0) + (Number(loan.additionalAmount) || 0);
}

export const STATUS_META = {
  active: { label: "Active", bg: "bg-sky-100 dark:bg-sky-900/40", text: "text-sky-700 dark:text-sky-400", dot: "bg-sky-500" },
  partial: { label: "Partial", bg: "bg-[var(--ah-warning-soft)]", text: "text-[var(--ah-warning)]", dot: "bg-[var(--ah-warning)]" },
  paid: { label: "পরিশোধিত", bg: "bg-[var(--ah-success-soft)]", text: "text-[var(--ah-success)]", dot: "bg-[var(--ah-success)]" },
  overdue: { label: "Overdue", bg: "bg-[var(--ah-danger-soft)]", text: "text-[var(--ah-danger)]", dot: "bg-[var(--ah-danger)]" },
};

export function statusOf(loan, today) {
  const t = today || todayStr();
  const remaining = remainingOf(loan);
  if (remaining <= 0) return "paid";
  // Overdue is derived from the due date at read time — a stored status
  // computed at the last mutation goes stale the moment the date passes.
  if (loan && loan.dueDate && String(loan.dueDate) < t) return "overdue";
  if (loan && loan.status && STATUS_META[loan.status]) return loan.status;
  if (Number(loan.repaid) > 0) return "partial";
  return "active";
}

export const STATUS_CHOICES = [
  { value: "all", label: "সব" },
  { value: "active", label: "Active" },
  { value: "partial", label: "Partial" },
  { value: "paid", label: "Paid" },
  { value: "overdue", label: "Overdue" },
];

export const DATE_CHOICES = [
  { value: "all", label: "সব সময়" },
  { value: "today", label: "আজ" },
  { value: "week", label: "এই সপ্তাহ" },
  { value: "month", label: "এই মাস" },
  { value: "custom", label: "Custom Date Range" },
];

export function avatarClass(name) {
  const palette = [
    "bg-[var(--ah-brand)]", "bg-indigo-600", "bg-[var(--ah-info)]", "bg-purple-600",
    "bg-amber-600", "bg-[var(--ah-danger)]", "bg-teal-600", "bg-sky-600",
  ];
  const n = String(name || "?").split("").reduce((s, c) => s + c.charCodeAt(0), 0);
  return palette[n % palette.length];
}

export function initialOf(name) {
  const s = String(name || "?").trim();
  return s.charAt(0).toUpperCase();
}

export function knownPeople(loans) {
  const map = new Map();
  (loans || []).forEach((l) => {
    const key = String(l.personName || "").trim().toLowerCase();
    if (!key) return;
    if (!map.has(key)) map.set(key, { personId: l.personId || "", personName: l.personName, phone: l.phone || "" });
  });
  return Array.from(map.values());
}

export function loanTypeMeta(type) {
  if (type === "given") return {
    label: "হাওলাত দিয়েছি", short: "দিয়েছি", action: "হাওলাত দিলাম",
    totalLabel: "মোট দিয়েছি", repaidLabel: "ফেরত পেয়েছি", remainingLabel: "বাকি",
    outstandingLabel: "এখনো ফেরত পাবো",
    repaymentTitle: "ফেরত পেয়েছি", ledgerLabel: "হাওলাত দিয়েছি",
    additionLabel: "আরও দিলাম", additionTitle: "আরও টাকা যোগ করুন",
  };
  return {
    label: "হাওলাত নিয়েছি", short: "নিয়েছি", action: "হাওলাত নিলাম",
    totalLabel: "মোট নিয়েছি", repaidLabel: "ফেরত দিয়েছি", remainingLabel: "বাকি",
    outstandingLabel: "এখনো ফেরত দিতে হবে",
    repaymentTitle: "ফেরত দিয়েছি", ledgerLabel: "হাওলাত নিয়েছি",
    additionLabel: "আরও নিলাম", additionTitle: "আরও টাকা যোগ করুন",
  };
}