import { sortTransactionsNewestFirst } from "./sortTransactions.js";
import { amountToCentsOrZero, centsToAmount } from "./money.js";

const INFLOW_TYPES = new Set([
  "Income",
  "Transfer In",
  "Loan In",
  "Loan Repaid",
  "Savings Withdrawal",
  "Savings Payout",
  "Shop Credit Payment Reversal",
]);

const OUTFLOW_TYPES = new Set([
  "Expense",
  "Transfer Out",
  "Loan Out",
  "Loan Payment",
  "Savings Deposit",
  "Savings Contribution",
  "Savings Payment",
  "Shop Credit Payment",
]);

// Signed delta in integer minor units (strict parsing: invalid amounts count 0,
// matching the backend), or null for types that do not move a balance.
export function transactionBalanceDeltaCents(transaction) {
  const cents = amountToCentsOrZero(transaction?.Amount);
  if (INFLOW_TYPES.has(transaction?.Type)) return cents;
  if (OUTFLOW_TYPES.has(transaction?.Type)) return -cents;
  return null;
}

export function transactionBalanceDelta(transaction) {
  const cents = transactionBalanceDeltaCents(transaction);
  return cents === null ? null : centsToAmount(cents);
}

function accountKey(walletId, accountId) {
  return `${walletId}::${accountId}`;
}

export function calculateBalancesAfterTransactions(transactions, wallets, accounts) {
  const balances = new Map();
  const balancesAfter = new Map();
  const authorizedWallets = new Set((wallets || []).map((wallet) => String(wallet.WalletID)));

  (accounts || []).forEach((account) => {
    const walletId = String(account.WalletID);
    if (!authorizedWallets.has(walletId)) return;
    balances.set(
      accountKey(walletId, String(account.AccountID)),
      amountToCentsOrZero(account.OpeningBalance),
    );
  });

  // V2: balances always start from real accounts in the registry. No inherited
  // Cash/Bank opening-balance fallback.

  // Accumulate oldest-to-newest so each row stores the account balance just
  // after its transaction, independent of the active list filters.
  sortTransactionsNewestFirst(transactions).reverse().forEach((transaction) => {
    const walletId = String(transaction?.WalletID ?? "");
    const accountId = String(transaction?.Account ?? "");
    if (!walletId || !accountId || !authorizedWallets.has(walletId)) return;

    const key = accountKey(walletId, accountId);
    const balanceCents = balances.get(key) || 0;
    const deltaCents = transactionBalanceDeltaCents(transaction);
    const balanceAfterCents = deltaCents === null ? balanceCents : balanceCents + deltaCents;
    balances.set(key, balanceAfterCents);
    balancesAfter.set(transaction, centsToAmount(balanceAfterCents));
  });

  return balancesAfter;
}
