import { currencyFlag, getCurrency } from "./currency.js";

// Currency presentation is dynamic: it comes from the backend Currencies
// registry (flag/icon/symbol metadata an Admin configures), never from a
// hardcoded currency-to-flag map in frontend source. A brand-new currency
// therefore renders correctly with no code edit, and an unknown/unloaded
// currency falls back to its own code instead of breaking the UI.
export function walletFlag(currency, meta = null) {
  const code = String(currency || "").trim().toUpperCase();
  const info = meta || (code ? getCurrency(code) : null);
  // Registry flag/icon first (configured metadata), then symbol, then code.
  const presentation = (meta ? info.flag || info.icon : currencyFlag(code)) || (info && info.symbol);
  if (presentation) return String(presentation);
  return code || "¤";
}
