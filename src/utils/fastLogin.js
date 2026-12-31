// Fast-login (scope 1+2) helpers: windowed initial data + cache-first.
//
// Backend contract (parallel worker):
//   getInitialData(username, { months: 3 }) ->
//     { transactions: recent only, walletSummaries: authoritative lifetime
//       per-wallet summaries, transactionsMeta: { windowed, months,
//       hasMoreOlder / hasMore, oldestDate, ... } }
//   getTransactionsPage({ walletId, beforeDate, beforeId, limit }) ->
//     { transactions: older page, hasMore / transactionsMeta }
//
// Everything here is defensive about exact field names so a shape drift
// degrades to the old full-history behaviour instead of wrong totals.
import { amountToCentsOrZero, centsToAmount } from "./money.js";
import { transactionBalanceDeltaCents } from "./transactionBalance.js";
import { compareNewestFirst } from "./sortTransactions.js";

export const INITIAL_MONTHS = 3;
export const OLDER_PAGE_LIMIT = 200;

const idOf = (t) => String(t?.ID ?? t?.id ?? "");

// Merge transaction lists, dedupe by ID (later list wins), newest first.
export function mergeTransactions(existing, incoming) {
  const byId = new Map();
  [...(existing || []), ...(incoming || [])].forEach((t) => {
    if (!t) return;
    const id = idOf(t);
    byId.set(id || Symbol(), t);
  });
  return [...byId.values()].sort(compareNewestFirst);
}

// Normalise server walletSummaries (map or array) to
// { [walletId]: { totalBalance, accounts:{acctId:amount}, income, expense } }
export function normalizeServerSummaries(raw) {
  if (!raw) return null;
  const entries = Array.isArray(raw)
    ? raw.map((s) => [String(s?.WalletID ?? s?.walletId ?? ""), s])
    : Object.entries(raw);
  const out = {};
  let any = false;
  entries.forEach(([walletId, s]) => {
    if (!walletId || !s || typeof s !== "object") return;
    const accounts = {};
    const rawAccounts = s.accounts || s.Accounts || {};
    if (Array.isArray(rawAccounts)) {
      rawAccounts.forEach((a) => {
        const id = String(a?.AccountID ?? a?.accountId ?? a?.id ?? "");
        if (id) accounts[id] = Number(a?.balance ?? a?.Balance ?? 0) || 0;
      });
    } else {
      Object.entries(rawAccounts).forEach(([id, v]) => {
        accounts[id] = Number(v?.balance ?? v?.Balance ?? v) || 0;
      });
    }
    const total = s.totalBalance ?? s.TotalBalance ?? s.balance ?? s.Balance;
    out[walletId] = {
      totalBalance:
        total != null && Number.isFinite(Number(total))
          ? Number(total)
          : Object.values(accounts).reduce((sum, v) => sum + v, 0),
      accounts,
      income: Number(s.income ?? s.Income ?? s.monthIncome ?? 0) || 0,
      expense: Number(s.expense ?? s.Expense ?? s.monthExpense ?? 0) || 0,
    };
    any = true;
  });
  return any ? out : null;
}

export function metaHasMoreOlder(meta, walletId) {
  if (!meta) return false;
  const per = meta.perWallet || meta.wallets || meta.byWallet;
  if (per && walletId != null) {
    const entry = Array.isArray(per)
      ? per.find((e) => String(e?.WalletID ?? e?.walletId) === String(walletId))
      : per[walletId];
    if (entry) return !!(entry.hasMoreOlder ?? entry.hasOlder ?? entry.hasMore ?? entry.more);
  }
  return !!(meta.hasMoreOlder ?? meta.hasOlder ?? meta.hasMore ?? meta.more ?? meta.windowed);
}

export function isWindowed(meta) {
  return !!(meta && (meta.windowed || meta.hasMoreOlder || meta.hasOlder || meta.hasMore || meta.sinceDate || meta.months));
}

// Cursor for the next older page of one wallet from loaded rows.
export function oldestCursor(transactions, walletId) {
  const rows = (transactions || [])
    .filter((t) => String(t?.WalletID) === String(walletId))
    .sort(compareNewestFirst);
  const last = rows[rows.length - 1];
  if (!last) return { beforeDate: null, beforeId: null };
  return { beforeDate: last.Date || null, beforeId: idOf(last) || null };
}

function signature(t) {
  return [t?.WalletID, t?.Account, t?.Type, t?.Amount, t?.Date].join("|");
}

// Server summary is authoritative at fetch time. Local state then changes
// (optimistic add/edit/delete, pending queue). Apply only the DELTA between
// the transaction set the summary was built from (base) and current state,
// so dashboard stays exact without full history. Older pages loaded later
// must be added to BOTH base and current (caller does this) -> zero delta.
export function applySummaryDeltas(serverSummaries, baseTransactions, currentTransactions, currentMonth) {
  if (!serverSummaries) return null;
  const out = {};
  Object.entries(serverSummaries).forEach(([walletId, s]) => {
    const accountsCents = {};
    Object.entries(s.accounts || {}).forEach(([id, v]) => {
      accountsCents[id] = amountToCentsOrZero(v);
    });
    out[walletId] = {
      accountsCents,
      incomeCents: amountToCentsOrZero(s.income),
      expenseCents: amountToCentsOrZero(s.expense),
    };
  });
  const apply = (t, sign) => {
    const summary = out[String(t?.WalletID)];
    if (!summary) return;
    const delta = transactionBalanceDeltaCents(t);
    const acct = t?.Account ? String(t.Account) : "";
    if (acct && delta !== null) {
      summary.accountsCents[acct] = (summary.accountsCents[acct] || 0) + sign * delta;
    }
    const inMonth = typeof t?.Date === "string" && t.Date.slice(0, 7) === currentMonth;
    if (inMonth && t.Type === "Income") summary.incomeCents += sign * amountToCentsOrZero(t.Amount);
    if (inMonth && t.Type === "Expense") summary.expenseCents += sign * amountToCentsOrZero(t.Amount);
  };
  const baseById = new Map((baseTransactions || []).map((t) => [idOf(t), t]));
  const currentById = new Map((currentTransactions || []).map((t) => [idOf(t), t]));
  currentById.forEach((t, id) => {
    const base = baseById.get(id);
    if (!base) apply(t, +1);
    else if (signature(base) !== signature(t)) { apply(base, -1); apply(t, +1); }
  });
  baseById.forEach((t, id) => { if (!currentById.has(id)) apply(t, -1); });

  const result = {};
  Object.entries(out).forEach(([walletId, s]) => {
    const accounts = Object.fromEntries(
      Object.entries(s.accountsCents).map(([id, cents]) => [id, centsToAmount(cents)]),
    );
    result[walletId] = {
      totalBalance: centsToAmount(Object.values(s.accountsCents).reduce((a, b) => a + b, 0)),
      accounts,
      income: centsToAmount(s.incomeCents),
      expense: centsToAmount(s.expenseCents),
    };
  });
  return result;
}

// Balance-after per row when only a window is loaded: seed each account with
// (server current balance - sum of loaded deltas), then accumulate oldest ->
// newest. Exact for loaded rows; older rows merge in the same way.
export function calculateWindowedBalancesAfter(transactions, serverSummaries) {
  const balancesAfter = new Map();
  if (!serverSummaries) return balancesAfter;
  const loadedDelta = new Map();
  (transactions || []).forEach((t) => {
    const key = `${t?.WalletID}::${t?.Account ?? ""}`;
    const delta = transactionBalanceDeltaCents(t);
    if (delta !== null) loadedDelta.set(key, (loadedDelta.get(key) || 0) + delta);
  });
  const running = new Map();
  const seed = (walletId, accountId) => {
    const key = `${walletId}::${accountId}`;
    if (!running.has(key)) {
      const current = amountToCentsOrZero(serverSummaries[String(walletId)]?.accounts?.[accountId]);
      running.set(key, current - (loadedDelta.get(key) || 0));
    }
    return key;
  };
  [...(transactions || [])].sort(compareNewestFirst).reverse().forEach((t) => {
    if (!t?.WalletID || !t?.Account) return;
    const key = seed(t.WalletID, String(t.Account));
    const delta = transactionBalanceDeltaCents(t);
    const next = running.get(key) + (delta === null ? 0 : delta);
    running.set(key, next);
    balancesAfter.set(t, centsToAmount(next));
  });
  return balancesAfter;
}
