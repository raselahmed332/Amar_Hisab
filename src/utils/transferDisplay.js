// Display-only labelling for money-move transaction legs (Rasel's rules):
//
//   Cash -> other account (same wallet)      = Deposit
//   Other account -> Cash (same wallet)      = Withdraw
//   Non-cash account -> account (same wallet)= Transfer
//   Wallet -> wallet                         = Transfer
//
// Subtitles never use the words From/To:
//   same wallet, out leg:  "Wallet • FromAccount → ToAccount"
//   same wallet, in leg:   "Wallet • ToAccount ← FromAccount"
//   wallet->wallet, out:   "WalletA • AccountA → WalletB • AccountB"
//   wallet->wallet, in:    "WalletB • AccountB ← WalletA • AccountA"
//
// Row data available per leg: own WalletID/WalletName/Account, Type
// (Transfer In/Out) and WhereVendor. Bank-operation rows store the OTHER
// account's name in WhereVendor ("To X" / "From X"); wallet-transfer rows
// store the other WALLET's name there, so the other account only exists on
// the counterpart leg — callers pass it when it is loaded.

export function counterpartId(id) {
  const s = String(id || "");
  if (s.endsWith("_OUT")) return s.slice(0, -4) + "_IN";
  if (s.endsWith("_IN")) return s.slice(0, -3) + "_OUT";
  if (s.endsWith("_1")) return s.slice(0, -2) + "_2";
  if (s.endsWith("_2")) return s.slice(0, -2) + "_1";
  return null;
}

export function counterpartMap(transactions) {
  const byId = new Map();
  (transactions || []).forEach((t) => { if (t && t.ID) byId.set(String(t.ID), t); });
  return byId;
}

export function findCounterpart(byId, t) {
  const id = counterpartId(t && t.ID);
  return id && byId ? byId.get(id) || null : null;
}

function stripFromTo(vendor) {
  return String(vendor || "").replace(/^(to|from)\s+/i, "").trim();
}

// Returns { title, badge, kind, subtitle } for a Transfer In/Out leg, or
// null when the row is not a money-move leg the caller should relabel.
// Same-wallet bank operation: title stays "Bank Operation", ONLY the badge
// changes (Deposit/Withdraw/Transfer by the cash rule). Wallet->wallet:
// title "Transfer" and badge "Transfer Out/In" stay as they were; only the
// subtitle gains the wallet + account names.
export function transferDisplay(t, { counterpart = null, resolveAccountName, isCash } = {}) {
  if (!t || (t.Type !== "Transfer In" && t.Type !== "Transfer Out")) return null;
  const nameOf = resolveAccountName || ((walletId, accountId) => String(accountId || ""));
  const cashOf = isCash || (() => false);
  const out = t.Type === "Transfer Out";
  const ownWallet = String(t.WalletName || "");
  const ownAccount = nameOf(t.WalletID, t.Account);

  if (t.SourceCategory === "Bank Operation") {
    const otherAccount = stripFromTo(t.WhereVendor);
    const fromAccount = out ? ownAccount : otherAccount;
    const toAccount = out ? otherAccount : ownAccount;
    const fromCash = cashOf(t.WalletID, out ? t.Account : null, fromAccount);
    const toCash = cashOf(t.WalletID, out ? null : t.Account, toAccount);
    const label = fromCash && !toCash ? "Deposit" : toCash && !fromCash ? "Withdraw" : "Transfer";
    const route = out
      ? `${fromAccount} → ${toAccount}`
      : `${toAccount} ← ${fromAccount}`;
    return { title: "Bank Operation", badge: label, kind: "bank", subtitle: ownWallet ? `${ownWallet} • ${route}` : route };
  }

  if (t.SourceCategory === "Transfer") {
    const otherWallet = String(t.WhereVendor || "");
    const otherAccount = counterpart ? nameOf(counterpart.WalletID, counterpart.Account) : "";
    // Legacy same-wallet transfer pair: both legs in one wallet.
    if (counterpart && String(counterpart.WalletID) === String(t.WalletID)) {
      const fromAccount = out ? ownAccount : otherAccount;
      const toAccount = out ? otherAccount : ownAccount;
      const fromCash = cashOf(t.WalletID, out ? t.Account : counterpart.Account, fromAccount);
      const toCash = cashOf(t.WalletID, out ? counterpart.Account : t.Account, toAccount);
      const label = fromCash && !toCash ? "Deposit" : toCash && !fromCash ? "Withdraw" : "Transfer";
      const route = out ? `${fromAccount} → ${toAccount}` : `${toAccount} ← ${fromAccount}`;
      return { title: "Bank Operation", badge: label, kind: "bank", subtitle: ownWallet ? `${ownWallet} • ${route}` : route };
    }
    const own = ownAccount ? `${ownWallet} • ${ownAccount}` : ownWallet;
    const other = otherAccount ? `${otherWallet} • ${otherAccount}` : otherWallet;
    return {
      title: "Transfer",
      badge: out ? "Transfer Out" : "Transfer In",
      kind: "transfer",
      subtitle: out ? `${own} → ${other}` : `${own} ← ${other}`,
    };
  }

  return null;
}
