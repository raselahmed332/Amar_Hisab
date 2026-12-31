// ---------------- CURRENCY REGISTRY ----------------
//
// Client-side mirror of the backend Currencies sheet. The backend owns the
// list (see backend/Currencies.gs) and this module caches it in memory after a
// single fetch, so adding a currency is a row an Admin creates rather than a
// redeploy.
//
// formatMoney() here is what replaced the old hardcoded CURRENCY_SYMBOLS map in
// utils/loan.js. Precision is configurable per currency (0/2/3 decimals:
// JPY/BDT/KWD) and comes from the backend row; the money layer accumulates
// in universal milliunits (utils/money.js) so every precision is exact.
//
// No hardcoded business currency fallback: configuration comes from the backend
// Currencies sheet. Until the first fetch resolves, the registry is empty and
// unknown currency codes format with the bare code instead of throwing.

import { api } from "../api.js";
import { normalizeCurrencyDecimals, moneyStep, moneyPlaceholder, DEFAULT_CURRENCY_DECIMALS } from "./money.js";

let registry = new Map();
let loaded = false;

const listeners = new Set();

function emit() {
  listeners.forEach((fn) => {
    try { fn(getAllCurrencies()); } catch (e) { /* a bad listener must not break a render */ }
  });
}

export function onCurrenciesChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getCurrency(code) {
  if (!code) return null;
  return registry.get(String(code).toUpperCase()) || null;
}

// Active only - drives every dropdown.
export function getActiveCurrencies() {
  return Array.from(registry.values())
    .filter((c) => c.status === "Active")
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

export function getAllCurrencies() {
  return Array.from(registry.values());
}

// Presentation metadata an Admin may configure on the backend currency row.
// Passed through verbatim (trimmed) so a configured flag/icon renders with no
// frontend edit; absent/blank/non-string values become null and callers fall
// back to the symbol/code. Both casings are accepted because backend rows
// have used PascalCase field names elsewhere.
function presentationValue(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function normalizeCurrencyMeta(c) {
  if (!c || !c.code) return null;
  return {
    code: String(c.code).toUpperCase(),
    symbol: c.symbol || c.code,
    decimals: normalizeCurrencyDecimals(c.decimals) ?? DEFAULT_CURRENCY_DECIMALS,
    loanEnabled: !!c.loanEnabled,
    status: c.status || "Active",
    flag: presentationValue(c.flag ?? c.Flag),
    icon: presentationValue(c.icon ?? c.Icon),
  };
}

// Fetches the authoritative list once per session. Never throws: a failed load
// leaves the registry unchanged so the app stays usable.
export async function loadCurrencies(username) {
  try {
    const res = await api.getCurrencies(username);
    if (res && res.status === "SUCCESS" && Array.isArray(res.currencies) && res.currencies.length > 0) {
      const next = new Map();
      res.currencies.forEach((c) => {
        const meta = normalizeCurrencyMeta(c);
        if (meta) next.set(meta.code, meta);
      });
      if (next.size > 0) {
        registry = next;
        loaded = true;
        emit();
      }
    }
  } catch (e) {
    // Keep the last successfully loaded registry. A currency list is not worth blocking login for.
  }
}

// Called after an Admin adds/edits/deletes a currency so every open screen picks
// the change up without a reload.
export async function refreshCurrencies(username) {
  await loadCurrencies(username);
}

// The single money formatter for the app. Signature is unchanged from the old
// utils/loan.js formatMoney(amount, currency) so all existing call sites keep
// working; only the symbol/decimals source moved.
//
// `withSymbol: false` returns the same grouped digits without the currency
// prefix, for dense tables whose header already carries the currency. It is a
// presentation option, not a second formatter: decimals still come from the
// registry, so a table and a card can never disagree.
// The prefix a formatted amount starts with: ৳ for BDT, "SAR " for lettered
// codes, "" when no currency is supplied. Exported so a masked placeholder can
// use exactly the same prefix as the value it hides.
export function currencyPrefix(currency) {
  const meta = getCurrency(currency);
  const sym = meta ? meta.symbol : currency || "";
  if (!sym) return "";
  // ৳ is conventionally written tight against the digits; lettered codes get a
  // space. This matches the formatting the app used before the registry existed.
  return meta && meta.code === "BDT" ? sym : `${sym} `;
}

// Configured precision for a currency code; unknown/legacy codes keep the
// historical 2 decimals so old data renders exactly as before.
export function currencyDecimals(currency) {
  const meta = getCurrency(currency);
  return meta ? meta.decimals : DEFAULT_CURRENCY_DECIMALS;
}

// Configured flag/icon for a currency code, or null when the Admin has not
// configured one (callers then fall back to symbol/code). This is the single
// registry lookup behind walletFlag() in currencyPresentation.js.
export function currencyFlag(currency) {
  const meta = getCurrency(currency);
  return meta ? meta.flag || meta.icon || null : null;
}

// step/placeholder for an amount <input> in a wallet's currency:
// moneyStep/moneyPlaceholder at the registry precision (1/"0" for 0dp,
// 0.01/"0.00" for 2dp, 0.001/"0.000" for 3dp). With no currency selected yet
// there is no precision to advertise, so step stays "any" (the historical
// behaviour) instead of guessing one and blocking valid typing.
export function amountInputProps(currency) {
  if (!String(currency || "").trim()) return { step: "any", placeholder: "0.00" };
  const decimals = currencyDecimals(currency);
  return { step: moneyStep(decimals), placeholder: moneyPlaceholder(decimals) };
}

export function formatMoney(amount, currency, options = {}) {
  const n = Number(amount) || 0;
  const decimals = normalizeCurrencyDecimals(options.decimals) ?? currencyDecimals(currency);
  const num = n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  if (options.withSymbol === false) return num;
  // Unknown currency: the prefix is the bare code, so the amount is still readable.
  return `${currencyPrefix(currency)}${num}`;
}
