// ---------------- ACCOUNT REGISTRY ----------------
//
// Client-side mirror of the backend FinancialAccounts sheet, keyed by
// (WalletID, AccountID). The backend owns the list (backend/Accounts.gs); this
// module caches it in memory after the bootstrap fetch (getInitialData) so the
// account dropdowns and the per-account balance cards render without a request
// per wallet.
//
// AccountID is only unique WITHIN a wallet, so the cache key is the composite
// "walletId::accountId" rather than the bare id.
//
// Until the first fetch resolves the registry is empty; V2 has no hardcoded
// business account fallback, so forms show a loading/empty state instead.

import { api } from "../api.js";

let registry = new Map();
let loaded = false;

const listeners = new Set();

function key(walletId, accountId) {
  return String(walletId) + "::" + String(accountId);
}

function emit() {
  listeners.forEach((fn) => {
    try { fn(); } catch (e) { /* a bad listener must not break a render */ }
  });
}

export function onAccountsChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function normalizeAccount(a) {
  if (!a) return null;
  const accountId = a.AccountID ?? a.accountId;
  const walletId = a.WalletID ?? a.walletId;
  if (accountId === undefined || walletId === undefined) return null;
  return {
    AccountID: String(accountId),
    WalletID: String(walletId),
    AccountTypeID: a.AccountTypeID || a.accountTypeId || "",
    Name: a.Name || a.name || String(accountId),
    Currency: String(a.Currency || a.currency || "").toUpperCase(),
    OpeningBalance: Number(a.OpeningBalance ?? a.openingBalance ?? 0) || 0,
    Status: a.Status || a.status || "Active",
    AccountTypeName: a.AccountTypeName || "",
    AccountTypeCode: a.AccountTypeCode || "",
    Icon: a.Icon || "",
  };
}

// Replaces the whole registry from a full list (the getInitialData payload).
export function setAccounts(list) {
  registry = new Map();
  (list || []).forEach((raw) => {
    const a = normalizeAccount(raw);
    if (a) registry.set(key(a.WalletID, a.AccountID), a);
  });
  loaded = true;
  emit();
}

// Replaces only one wallet's accounts, leaving every other wallet intact. Used
// after an account CRUD so the forms pick the change up without a full reload.
function setWalletAccounts(walletId, list) {
  const w = String(walletId);
  Array.from(registry.keys()).forEach((k) => {
    const a = registry.get(k);
    if (a && a.WalletID === w) registry.delete(k);
  });
  (list || []).forEach((raw) => {
    const a = normalizeAccount(raw);
    if (a) registry.set(key(a.WalletID, a.AccountID), a);
  });
  emit();
}

// Drops every cached account (used on logout / user switch) and returns the
// registry to its unloaded state so no stale accounts leak across users.
export function resetAccounts() {
  registry = new Map();
  loaded = false;
  emit();
}

// No hardcoded business account fallback. When registry is not loaded yet, return empty list
// and let UI show loading/config state.
export function getWalletAccounts(walletId, { activeOnly = true } = {}) {
  const w = String(walletId || "");
  let list = Array.from(registry.values()).filter((a) => a.WalletID === w);
  if (activeOnly) list = list.filter((a) => a.Status === "Active");
  return list;
}

function getAccount(walletId, accountId) {
  return registry.get(key(walletId, accountId)) || null;
}

// Display name for an account id, falling back to the raw id so a historical
// row whose account was retired still renders something readable.
export function accountName(walletId, accountId) {
  const a = getAccount(walletId, accountId);
  return a ? a.Name : String(accountId || "");
}

// Cash detection for Deposit/Withdraw labelling: account TYPE (name/code)
// first, then the account name itself ("Cash", "নগদ"). The other leg of a
// bank operation is only known by name, so nameHint is matched against the
// wallet's registry too.
export function isCashAccount(walletId, accountId, nameHint) {
  let a = accountId ? getAccount(walletId, accountId) : null;
  if (!a && nameHint) {
    const hint = String(nameHint).trim().toLowerCase();
    a = Array.from(registry.values()).find(
      (x) => x.WalletID === String(walletId) && x.Name.trim().toLowerCase() === hint
    ) || null;
  }
  const typeText = a ? `${a.AccountTypeName} ${a.AccountTypeCode}` : "";
  if (/cash|নগদ/i.test(typeText)) return true;
  const name = String((a && a.Name) || nameHint || accountId || "").trim().toLowerCase();
  return name === "cash" || name === "নগদ" || name.startsWith("cash ");
}

// Fetches the accounts for the given wallets and merges them in. Never throws:
// a failed load leaves whatever is cached in place so the app stays usable.
export async function loadAccounts(username, walletIds) {
  const ids = Array.from(new Set((walletIds || []).map((w) => String(w))));
  if (!ids.length) return;
  try {
    const results = await Promise.all(ids.map((id) => api.getFinancialAccounts(username, id)));
    results.forEach((res, i) => {
      if (res && res.status === "SUCCESS" && Array.isArray(res.accounts)) {
        setWalletAccounts(ids[i], res.accounts);
      }
    });
    loaded = true;
  } catch (e) {
    // Keep the cached registry; an account list is not worth blocking on.
  }
}
