// Money layer (frontend mirror of backend Money.gs).
//
// Amounts accumulate in integer MINOR UNITS at a universal scale of 1000
// (milliunits), whatever the currency precision: JPY (0 decimals) amounts
// are multiples of 1000, BDT (2) multiples of 10, KWD (3) any integer.
// One scale keeps cross-precision arithmetic exact and historical
// 2-decimal values numerically unchanged. Legacy names (amountToCents,
// centsToAmount) are kept for existing call sites; the unit is a
// milliunit, not a cent.

const MAX_OPENING_BALANCE = 999999999.99;
const MINOR_PER_UNIT = 1000;
const MAX_MONEY_DECIMALS = 3;
const VALID_CURRENCY_DECIMALS = [0, 2, 3];
export const DEFAULT_CURRENCY_DECIMALS = 2;

// Strict decimals value: 0, 2 or 3 (number or exact string), else null.
export function normalizeCurrencyDecimals(decimals) {
  if (typeof decimals === 'number') {
    return VALID_CURRENCY_DECIMALS.includes(decimals) ? decimals : null;
  }
  const text = String(decimals ?? '').trim();
  if (text === '0') return 0;
  if (text === '2') return 2;
  if (text === '3') return 3;
  return null;
}

// Smallest step a user may type for a precision: 1 / 0.01 / 0.001.
export function moneyStep(decimals) {
  const d = normalizeCurrencyDecimals(decimals) ?? DEFAULT_CURRENCY_DECIMALS;
  return d === 0 ? '1' : d === 3 ? '0.001' : '0.01';
}

// Zero placeholder at a precision: 0 / 0.00 / 0.000. Pairs with moneyStep()
// so an amount input advertises exactly the precision it accepts.
export function moneyPlaceholder(decimals) {
  const d = normalizeCurrencyDecimals(decimals) ?? DEFAULT_CURRENCY_DECIMALS;
  return d === 0 ? '0' : `0.${'0'.repeat(d)}`;
}

function parseMinorUnits(value, decimals, { allowNegative }) {
  const d = normalizeCurrencyDecimals(decimals); // null = up to 3dp
  let minor;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const scaled = value * MINOR_PER_UNIT;
    const rounded = Math.round(scaled);
    // Reject sub-milliunit precision, tolerate binary float representation.
    if (Math.abs(scaled - rounded) > 1e-6 * Math.max(1, Math.abs(scaled))) return null;
    minor = rounded;
  } else if (typeof value === 'string') {
    const text = value.trim();
    if (!/^-?\d+(?:\.\d{1,3})?$/.test(text)) return null;
    const negative = text.startsWith('-');
    const [whole, fraction = ''] = text.replace('-', '').split('.');
    minor = Number(whole) * MINOR_PER_UNIT + Number((fraction + '000').slice(0, 3));
    if (negative) minor = -minor;
  } else {
    return null;
  }
  if (!allowNegative && minor < 0) return null;
  if (!Number.isSafeInteger(minor)) return null;
  if (d !== null && d < MAX_MONEY_DECIMALS) {
    const step = 10 ** (MAX_MONEY_DECIMALS - d);
    if (minor % step !== 0) return null;
  }
  return minor;
}

export function parseOpeningBalanceCents(value, decimals) {
  const text = String(value ?? '').trim();
  if (!text) return 0;
  const minor = parseMinorUnits(text, decimals, { allowNegative: false });
  if (minor === null || minor > MAX_OPENING_BALANCE * MINOR_PER_UNIT) return null;
  return minor;
}

// Strict amount -> integer minor units, mirroring backend Money.gs:
// plain decimal strings/numbers only, at most the currency precision
// (3dp max when no precision is supplied). "1,000", "1e3", "1.0005",
// NaN/Infinity and non-numeric values are invalid (null), never coerced.
export function amountToCents(value, decimals) {
  return parseMinorUnits(value, decimals, { allowNegative: true });
}

export function amountToCentsOrZero(value, decimals) {
  const cents = amountToCents(value, decimals);
  return cents === null ? 0 : cents;
}

export function centsToAmount(cents) {
  return (Number(cents) || 0) / MINOR_PER_UNIT;
}
