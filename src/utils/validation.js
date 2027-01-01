// Shared form-validation messages and checks.
//
// Every helper reproduces the exact condition and message the forms used to
// inline — including the differences between forms. In particular the
// error-object forms reject a non-finite amount, while the toast forms only
// reject a missing or non-positive one (isMissingOrNonPositiveAmount); that
// distinction is preserved, not unified. Helpers return "" for "no error";
// applyError turns that into the delete-the-key behaviour the step forms
// relied on, so an errors object never gains an empty-string entry.

export const WALLET_REQUIRED_MESSAGE = "Wallet নির্বাচন করুন।";
export const WALLET_ACCOUNT_REQUIRED_MESSAGE = "Wallet Account নির্বাচন করুন।";
export const DATE_REQUIRED_MESSAGE = "তারিখ নির্বাচন করুন।";
export const AMOUNT_REQUIRED_MESSAGE = "টাকার পরিমাণ লিখুন।";
export const AMOUNT_POSITIVE_MESSAGE = "টাকার পরিমাণ ০-এর বেশি হতে হবে।";
export const AMOUNT_TOAST_MESSAGE = "সঠিক পরিমাণ লিখুন!";
export const PAYMENT_DATE_REQUIRED_MESSAGE = "পেমেন্টের তারিখ নির্বাচন করুন।";
export const PAYMENT_ACCOUNT_REQUIRED_MESSAGE = "পেমেন্টের Account নির্বাচন করুন।";
export const PAYMENT_AMOUNT_REQUIRED_MESSAGE = "পেমেন্টের পরিমাণ লিখুন।";
export const DUPLICATE_ACCOUNT_MESSAGE = "একই Account একাধিকবার ব্যবহার করা যাবে না।";
export const ALLOCATION_AMOUNT_MESSAGE = "প্রতিটি Account-এর পেমেন্ট শূন্যের বেশি বৈধ পরিমাণ হতে হবে।";

export function applyError(errors, key, message) {
  if (message) errors[key] = message;
  else delete errors[key];
}

export function requiredError(value, message) {
  return !value ? message : "";
}

export function requiredTextError(value, message) {
  return !value.trim() ? message : "";
}

export function setRequiredError(errors, key, value, message) {
  applyError(errors, key, requiredError(value, message));
}

// Amount field of the error-object forms: empty, then non-finite/non-positive,
// then (only when a max is given) over the max — the original else-if order.
export function positiveAmountError(value, {
  required = AMOUNT_REQUIRED_MESSAGE,
  positive = AMOUNT_POSITIVE_MESSAGE,
  max,
  maxMessage,
} = {}) {
  if (!value || value === "") return required;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return positive;
  if (max !== undefined && num > max) return maxMessage;
  return "";
}

export function setPositiveAmountError(errors, key, value, options) {
  applyError(errors, key, positiveAmountError(value, options));
}

// Integer field (rounds, duration, due day): parseInt semantics, so "3.9"
// counts as 3 exactly as before. Without `required` the field is optional
// and the caller only invokes this for a non-empty value.
export function integerRangeError(value, { required, range, min, max }) {
  if (required !== undefined && (!value || value === "")) return required;
  const num = parseInt(value, 10);
  if (!Number.isFinite(num) || num < min || num > max) return range;
  return "";
}

// Optional date that must not precede a base date (due/reminder vs loan date).
export function dateBeforeError(value, base, message) {
  return value && value < base ? message : "";
}

// Toast-form amount check, verbatim: `!value || Number(value) <= 0`.
export function isMissingOrNonPositiveAmount(value) {
  return !value || Number(value) <= 0;
}

export function isDateFieldValue(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

// Shop-ledger decimal text: up to 3 decimals and above zero, verbatim
// negation of `!/^\d+(?:\.\d{1,3})?$/.test(String(value).trim()) ||
// Number(value) <= 0`.
export function isPositiveDecimalText(value) {
  return /^\d+(?:\.\d{1,3})?$/.test(String(value).trim()) && Number(value) > 0;
}
