// ---------------- MONEY ----------------
//
// Single source of truth for every monetary value in this app.
//
// Two rules the rest of the backend depends on:
//
//   1. An amount is a plain base-10 number with at most 3 decimal places
//      (the maximum supported currency precision; each currency allows
//      exactly 0, 2 or 3 - see Currencies.gs).
//      Booleans, arrays, objects, hex/binary/exponent literals, "1,000",
//      "৳50" and sub-cent values like 1.005 are all REJECTED — never coerced.
//      Previously `Number(value)` accepted all of those silently, so a bad
//      request could be written to a sheet as a real amount.
//
//   2. All balance/ledger arithmetic runs in integer MINOR UNITS at a fixed
//      universal scale of 1000 (milliunits), whatever the currency precision:
//      a 0-decimal amount is a multiple of 1000, a 2-decimal amount a multiple
//      of 10, a 3-decimal amount any integer. One scale means cross-precision
//      transfers and mixed ledgers stay exact with no per-call-site scaling,
//      and historical 2-decimal sheet values are numerically unchanged
//      (amountOf_ divides by 1000; 1234.50 round-trips exactly). The legacy
//      names toCents_/centsOf_/CENTS_PER_UNIT are kept for the hundreds of
//      call sites, but the unit is now a milliunit, NOT a cent.
//
// Amounts are read with toCents_() and written with moneyStr_() / amountOf_().

var MONEY_DECIMALS = 3; // maximum supported currency precision
var MINOR_PER_UNIT = 1000;
var CENTS_PER_UNIT = MINOR_PER_UNIT; // legacy alias; unit is a milliunit now

// Configurable per-currency precision. 1 is deliberately not offered: no
// real currency uses it and the product spec is 0/2/3.
var VALID_CURRENCY_DECIMALS_ = [0, 2, 3];
var DEFAULT_CURRENCY_DECIMALS_ = 2; // historical/unknown currencies

// Plain decimal only: optional sign, digits, optional single dot + 1-3 digits.
// Deliberately rejects "1e3", "0x10", "1,000", "৳50", "1.2345", " 1 . 5", "1.".
var PLAIN_DECIMAL_RE_ = /^-?\d+(\.\d{1,3})?$/;

// Strict decimals value: 0, 2 or 3 as a number or its exact string form.
// parseInt would wave through "2.5"/"2abc"; those return null.
function normalizeCurrencyDecimals_(decimals) {
  if (typeof decimals === "number") {
    return VALID_CURRENCY_DECIMALS_.indexOf(decimals) !== -1 ? decimals : null;
  }
  var text = String(decimals === undefined || decimals === null ? "" : decimals).trim();
  if (text === "0") return 0;
  if (text === "2") return 2;
  if (text === "3") return 3;
  return null;
}

// Decimals for a currency code from the Currencies sheet; unknown/legacy
// codes keep the historical 2 so old data renders and validates as before.
// Guarded so Money.gs also works loaded without Currencies.gs (unit tests).
function currencyDecimalsFor_(code) {
  if (code && typeof findCurrency_ === "function") {
    var found = null;
    try { found = findCurrency_(code); } catch (e) { found = null; }
    if (found) {
      var d = normalizeCurrencyDecimals_(found.decimals);
      if (d !== null) return d;
    }
  }
  return DEFAULT_CURRENCY_DECIMALS_;
}

// Decimals for a wallet's currency; unknown wallet -> historical 2.
function walletCurrencyDecimals_(walletId) {
  if (walletId && typeof getWalletById_ === "function") {
    var wallet = null;
    try { wallet = getWalletById_(walletId); } catch (e) { wallet = null; }
    if (wallet && wallet.Currency) return currencyDecimalsFor_(wallet.Currency);
  }
  return DEFAULT_CURRENCY_DECIMALS_;
}

// Resolve a decimals-or-currency argument: a valid decimals value wins, a
// 3-letter string is a currency code, anything else means "no per-currency
// restriction" (null = up to the 3-decimal maximum).
function resolveDecimalsArg_(decimalsOrCurrency) {
  var d = normalizeCurrencyDecimals_(decimalsOrCurrency);
  if (d !== null) return d;
  if (typeof decimalsOrCurrency === "string" && /^[A-Za-z]{3}$/.test(decimalsOrCurrency.trim())) {
    return currencyDecimalsFor_(decimalsOrCurrency);
  }
  return null;
}

// Largest amount the app accepts, expressed in minor units (MAX_TRANSACTION_AMOUNT
// is defined in Database.gs; resolved lazily so load order never matters).
function maxAmountCents_() {
  return Math.round(MAX_TRANSACTION_AMOUNT * CENTS_PER_UNIT);
}

// True only for the two primitive types a client may legitimately send.
function isMoneyPrimitive_(value) {
  return typeof value === "number" || typeof value === "string";
}

/**
 * Parse a client-supplied amount into integer minor units (milliunits).
 * Optional decimalsOrCurrency (0/2/3 or a currency code) additionally
 * rejects fractional digits beyond that currency's precision: 1.234 is
 * valid for KWD (3) but not BDT (2); 100.5 is invalid for JPY (0).
 * Returns NaN when the value is not an acceptable amount.
 */
function toCents_(value, decimalsOrCurrency) {
  if (!isMoneyPrimitive_(value)) return NaN;
  var decimals = resolveDecimalsArg_(decimalsOrCurrency);
  var minor;

  if (typeof value === "number") {
    if (!isFinite(value)) return NaN;
    var scaled = value * MINOR_PER_UNIT;
    var rounded = Math.round(scaled);
    // Reject sub-milliunit values (1.0005) but tolerate ONLY the binary
    // representation error of a legitimate <=3-decimal double (0.1 + 0.2).
    // The tolerance scales with magnitude (see git history: a fixed 1e-6
    // rejected valid large amounts and zeroed them in centsOf_).
    var tol = Math.max(1e-9, Math.abs(scaled) * 8.881784197001252e-16);
    if (Math.abs(scaled - rounded) > tol) return NaN;
    minor = rounded;
  } else {
    var text = String(value).trim();
    if (!text || !PLAIN_DECIMAL_RE_.test(text)) return NaN;
    var negative = text.charAt(0) === "-";
    if (negative) text = text.slice(1);
    var parts = text.split(".");
    var whole = parseInt(parts[0], 10);
    if (!isFinite(whole)) return NaN;
    // "12.5" === 12500, "12.345" === 12345 minor units.
    var frac = parts.length === 2 ? parseInt((parts[1] + "000").slice(0, 3), 10) : 0;
    minor = whole * MINOR_PER_UNIT + frac;
    if (negative) minor = -minor;
  }

  if (decimals !== null && decimals < MONEY_DECIMALS) {
    var step = Math.pow(10, MONEY_DECIMALS - decimals);
    if (minor % step !== 0) return NaN;
  }
  return minor;
}

// Integer minor units for a stored amount. Blank/absent cells (opening
// balances, empty sheet columns) are 0, but a NON-BLANK invalid stored value
// must never silently become zero: that would corrupt balances/reports
// invisibly. Throw a clear, loggable error instead (the router logs
// err.message and returns a generic error to the client).
function centsOf_(value) {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) return 0;
  var cents = toCents_(value);
  if (isNaN(cents)) {
    var shown = String(value).slice(0, 40);
    var err = new Error("INVALID_STORED_AMOUNT: stored amount is not a valid number: " + shown);
    err.code = "INVALID_STORED_AMOUNT";
    throw err;
  }
  return cents;
}

// Sheet values follow the same strict decimal rules as submitted money.
// Invalid non-blank stored values throw via centsOf_ (never zeroed).
function safeAmountNumber_(value) {
  return amountOf_(centsOf_(value));
}

// Minor units -> plain number, for the API and for sheet writes.
function amountOf_(cents) {
  var c = isFinite(cents) ? Math.round(cents) : 0;
  return c / CENTS_PER_UNIT;
}

// Canonical storage form. With a decimals/currency argument the string has
// exactly that precision ("100" JPY, "1234.50" BDT, "1.230" KWD); without
// one, trailing zeros are trimmed down to the historical 2 decimals so
// existing 2-decimal data keeps its exact old text form. Either way the
// value round-trips through toCents_() with no float ambiguity and no
// historical amount is ever rounded or rewritten.
function moneyStr_(value, decimalsOrCurrency) {
  var decimals = resolveDecimalsArg_(decimalsOrCurrency);
  var cents = isMoneyPrimitive_(value) ? toCents_(value, decimals) : NaN;
  if (isNaN(cents)) return null;
  if (decimals !== null) return amountOf_(cents).toFixed(decimals);
  var text = amountOf_(cents).toFixed(MONEY_DECIMALS);
  while (text.length > 0 && text.charAt(text.length - 1) === "0" &&
         text.indexOf(".") !== -1 && text.split(".")[1].length > DEFAULT_CURRENCY_DECIMALS_) {
    text = text.slice(0, -1);
  }
  return text;
}

// Strict validity: finite, non-zero, within the app limit, and no fractional
// digits beyond the currency precision when one is supplied.
function isValidAmountCents_(value, decimalsOrCurrency) {
  var cents = toCents_(value, decimalsOrCurrency);
  if (isNaN(cents)) return false;
  return cents > 0 && cents <= maxAmountCents_();
}

// Opening balances are the one place where 0 is a legitimate amount, so they
// cannot reuse isValidAmountCents_ (which requires a positive value).
function isValidNonNegativeAmountCents_(value, decimalsOrCurrency) {
  var cents = toCents_(value, decimalsOrCurrency);
  if (isNaN(cents)) return false;
  return cents >= 0 && cents <= maxAmountCents_();
}

// Reads an optional money field: blank/undefined means 0, anything else must be
// a real non-negative amount. Returns NaN for a value that must be rejected, so
// callers can never silently store parseFloat("abc") || 0 as 0.
function openingAmountCents_(value, decimalsOrCurrency) {
  if (value === undefined || value === null || value === "") return 0;
  if (!isValidNonNegativeAmountCents_(value, decimalsOrCurrency)) return NaN;
  return toCents_(value, decimalsOrCurrency);
}

// Exact minor-unit comparison — replaces Math.abs(a - b) < 0.005 tolerance checks,
// which both accept genuinely-different values and can pass on float noise.
function sameAmount_(a, b) {
  var ca = toCents_(a);
  var cb = toCents_(b);
  if (isNaN(ca) || isNaN(cb)) return false;
  return ca === cb;
}

// Sum of anything amount-like, accumulated in minor units so the total is exact.
function sumAmounts_(values) {
  var total = 0;
  for (var i = 0; i < (values || []).length; i++) total += centsOf_(values[i]);
  return total;
}

// Human-readable reason an amount was rejected, so the API explains the real
// problem instead of a blanket "amount must be greater than 0".
function amountError_(value, opts) {
  var allowNegative = !!(opts && opts.allowNegative);
  var decimals = resolveDecimalsArg_(opts && (opts.decimals !== undefined ? opts.decimals : opts.currency));
  var cents = toCents_(value, decimals);
  if (isNaN(cents)) {
    if (value === undefined || value === null || value === "") {
      return "টাকার পরিমাণ লিখুন।";
    }
    if (typeof value === "boolean" || typeof value === "object") {
      return "টাকার পরিমাণ সংখ্যা হিসেবে দিন।";
    }
    if (typeof value === "string" && !PLAIN_DECIMAL_RE_.test(String(value).trim())) {
      return "টাকার পরিমাণ সাধারণ সংখ্যা হিসেবে লিখুন (যেমন 1500 বা 1500.50)।";
    }
    if (decimals !== null && !isNaN(toCents_(value))) {
      return "এই মুদ্রায় সর্বোচ্চ " + decimals + " দশমিক পর্যন্ত পরিমাণ দেওয়া যাবে।";
    }
    return "টাকার পরিমাণ ০-এর বেশি হতে হবে।";
  }
  if (Math.abs(cents) > maxAmountCents_()) {
    return "সর্বোচ্চ পরিমাণ " + moneyStr_(amountOf_(maxAmountCents_()), decimals) + "।";
  }
  if (allowNegative) {
    if (cents === 0) return "টাকার পরিমাণ ০ হতে পারবে না।";
    if (cents < 0) return "টাকার পরিমাণ ঋণাত্মক হতে পারবে না।";
    return "টাকার পরিমাণ ০-এর বেশি হতে হবে।";
  }
  return "টাকার পরিমাণ ০-এর বেশি হতে হবে।";
}
