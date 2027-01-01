import { Icon } from "../ui/Icon.jsx";
import { useState } from "react";
import Popup from "./Popup.jsx";
import { DetailCell, toneStyle } from "../ui/index.jsx";
import { accountName, isCashAccount } from "../utils/accounts.js";
import { transferDisplay } from "../utils/transferDisplay.js";
import { MASK, useBalanceReveal } from "../utils/balanceReveal.jsx";
import { formatMoney, currencyPrefix } from "../utils/currency.js";
import { fmtLocalDateTime } from "../utils/dates.js";

// Each transaction type gets a colour tone + icon. The tone drives both the
// icon tile and the small badge, so a row always reads the same way.
const TYPE_BADGES = {
  Income: { tone: "success", icon: "badge-dollar-sign", label: "Income" },
  Expense: { tone: "danger", icon: "shopping-cart", label: "Expense" },
  "Transfer In": { tone: "info", icon: "log-in", label: "Transfer In" },
  "Transfer Out": { tone: "warning", icon: "log-out", label: "Transfer Out" },
  "Loan In": { tone: "success", icon: "hand-coins", label: "Loan In" },
  "Loan Repaid": { tone: "success", icon: "arrow-left-right", label: "Loan Repaid" },
  "Loan Out": { tone: "danger", icon: "hand-coins", label: "Loan Out" },
  "Loan Payment": { tone: "danger", icon: "arrow-left-right", label: "Loan Payment" },
  "Savings Deposit": { tone: "brand", icon: "piggy-bank", label: "Savings Deposit" },
  "Savings Withdrawal": { tone: "success", icon: "piggy-bank", label: "Savings Withdrawal" },
  "Savings Contribution": { tone: "brand", icon: "piggy-bank", label: "Savings Contribution" },
  "Savings Payout": { tone: "success", icon: "piggy-bank", label: "Savings Payout" },
  "Savings Payment": { tone: "brand", icon: "piggy-bank", label: "Savings Payment" },
  Transfer: { tone: "neutral", icon: "arrow-left-right", label: "Transfer" },
  Deposit: { tone: "success", icon: "landmark", label: "Deposit" },
  Withdraw: { tone: "danger", icon: "landmark", label: "Withdraw" },
  "Bank Deposit": { tone: "success", icon: "landmark", label: "Bank Deposit" },
  "Bank Withdraw": { tone: "danger", icon: "landmark", label: "Bank Withdraw" },
  "Shop Credit Payment": { tone: "danger", icon: "store", label: "Shop Credit Payment" },
  "Shop Credit Payment Reversal": { tone: "success", icon: "store", label: "Shop Credit Reversal" },
};

// Bank operation rows are real Transfer In/Out PAIRS with a "Bank Operation"
// category. The badge color/icon follow the row's money direction (in = green,
// out = rose) so they never contradict the +/- amount; the label keeps the
// operation name that the user performed.
function getBadge(t, display) {
  if (display) {
    // Wallet->wallet labels were already correct: Transfer Out/In badge.
    if (display.kind === "transfer") return TYPE_BADGES[t.Type];
    // Same-wallet bank operation: only the badge text changes
    // (Deposit/Withdraw/Transfer); colour follows leg direction so it
    // never contradicts the +/- amount, icon stays landmark.
    const into = t.Type === "Transfer In";
    const base = TYPE_BADGES[into ? "Bank Deposit" : "Bank Withdraw"];
    return { ...base, label: display.badge };
  }
  // Legacy transfer rows that carry their direction in the vendor text. Only
  // applied to transfer rows — an Expense vendor containing "deposit"/"withdraw"
  // is NOT a bank operation and must keep its own badge.
  const v = (t.WhereVendor || "").toLowerCase();
  if ((t.Type === "Transfer In" || t.Type === "Transfer Out") &&
      (v.includes("deposit") || v.includes("withdraw"))) {
    return t.Type === "Transfer In" ? TYPE_BADGES.Deposit : TYPE_BADGES.Withdraw;
  }
  // Any savings row keeps the savings (piggy-bank) icon, even a subtype the
  // badge table does not name explicitly - it must never fall back to the
  // generic transfer icon.
  if (String(t.Type || "").indexOf("Savings") === 0) {
    return TYPE_BADGES[t.Type] || { ...TYPE_BADGES["Savings Deposit"], label: t.Type };
  }
  return TYPE_BADGES[t.Type] || TYPE_BADGES.Transfer;
}

const LOAN_TXN_TYPES = ["Loan Out", "Loan In", "Loan Payment", "Loan Repaid"];
const SAVINGS_TXN_TYPES = ["Savings Deposit", "Savings Withdrawal", "Savings Contribution", "Savings Payout", "Savings Payment"];
const SHOP_LEDGER_TXN_TYPES = ["Shop Credit Payment", "Shop Credit Payment Reversal"];

// Loan/savings-linked rows are never free-form editable, and they are not
// deletable on their own — they are the other side of a record.
const EDITABLE_TYPES = ["Income", "Expense", "Transfer Out", "Transfer In"];

// Sync state badges. Only offline rows carry SyncStatus, so server-confirmed
// rows are never labelled and the list stays visually unchanged for them.
const SYNC_BADGES = {
  Pending: { label: "সিঙ্ক বাকি", tone: "warning" },
  Synced: { label: "সিঙ্কড", tone: "success" },
  Failed: { label: "সিঙ্ক ব্যর্থ", tone: "danger" },
  Rejected: { label: "সিঙ্ক ব্যর্থ", tone: "danger" },
  Conflict: { label: "দ্বন্দ্ব", tone: "danger" },
  Queued: { label: "সিঙ্ক বাকি", tone: "warning" },
};

function syncBadgeFor(status) {
  const key = String(status || "").toLowerCase();
  const match = Object.keys(SYNC_BADGES).find((name) => name.toLowerCase() === key);
  return match ? SYNC_BADGES[match] : null;
}

export default function TransactionCard({ t, counterpart, balanceAfter, userMap, canEdit, canDelete, onEdit, onDelete }) {
  const display = transferDisplay(t, {
    counterpart,
    resolveAccountName: accountName,
    isCash: isCashAccount,
  });
  const badge = getBadge(t, display);
  const title = display ? display.title : (t.SourceCategory || t.Description || "Transaction");
  const syncBadge = syncBadgeFor(t.SyncStatus);
  const syncTone = syncBadge ? toneStyle(syncBadge.tone) : null;
  const isIncome = t.Type === "Income" || t.Type === "Transfer In" || t.Type === "Loan In" || t.Type === "Loan Repaid" || t.Type === "Bank Deposit" || t.Type === "Savings Withdrawal" || t.Type === "Savings Payout" || t.Type === "Shop Credit Payment Reversal";
  const isExpense = t.Type === "Expense" || t.Type === "Transfer Out" || t.Type === "Loan Out" || t.Type === "Loan Payment" || t.Type === "Bank Withdraw" || t.Type === "Savings Deposit" || t.Type === "Savings Contribution" || t.Type === "Savings Payment" || t.Type === "Shop Credit Payment";
  const [detailsOpen, setDetailsOpen] = useState(false);
  const balanceVisibility = useBalanceReveal(`${t.ID}:${balanceAfter ?? "unavailable"}`);

  const canEditThis = canEdit && EDITABLE_TYPES.includes(t.Type);
  const canDeleteThis = canDelete && !LOAN_TXN_TYPES.includes(t.Type) && !SAVINGS_TXN_TYPES.includes(t.Type) && !SHOP_LEDGER_TXN_TYPES.includes(t.Type);

  const amountColor = isIncome
    ? "var(--ah-success)"
    : isExpense
      ? "var(--ah-danger)"
      : "var(--ah-info)";
  const tile = toneStyle(badge.tone);

  return (
    <div className="card flex items-center justify-between gap-2 p-3">
      <button
        type="button"
        onClick={() => setDetailsOpen(true)}
        className="flex items-center gap-3 min-w-0 text-left"
      >
        <div
          className="w-10 h-10 rounded-xl flex items-center justify-center text-sm shrink-0"
          style={tile}
        >
          <Icon name={badge.icon} />
        </div>
        <div className="min-w-0">
          <div className="font-bold text-xs text-ink flex flex-wrap items-center gap-1.5">
            <span className={display ? "whitespace-nowrap" : "truncate"}>{title}</span>
            <span
              className="badge shrink-0"
              style={{ background: tile.background, color: tile.color }}
            >
              {badge.label}
            </span>
            {syncBadge ? (
              <span
                className="badge shrink-0"
                style={{ background: syncTone.background, color: syncTone.color }}
                title="এই লেনদেনটি এখনো সার্ভারে নিশ্চিত হয়নি"
              >
                {syncBadge.label}
              </span>
            ) : null}
          </div>
          <div className="text-[13px] text-ink-2 mt-0.5 truncate">
            {display
              ? display.subtitle
              : (t.WalletName ? t.WalletName + " • " : "") + (t.Account ? accountName(t.WalletID, t.Account) : "")}
          </div>
          <div className="text-[12px] text-ink-3 mt-0.5">
            {userMap ? <><Icon name="user" className="me-1" />{userMap[t.User] || t.User || "Unknown"} • </> : null}
            {t.Date}
          </div>
        </div>
      </button>

      <div className="flex items-center gap-1.5 shrink-0">
        <div className="text-right">
          <div className="font-bold text-xs tnum" style={{ color: amountColor }}>
            {isIncome ? "+" : "-"}
            {/* The currency code already sits on the line below, so the symbol
                would duplicate it here. */}
            {formatMoney(t.Amount, t.Currency, { withSymbol: false })}
          </div>
          <div className="text-[12px] font-bold text-ink-3">{t.Currency}</div>
          {balanceAfter !== undefined ? (
            <div className="flex items-center justify-end gap-1 text-[11px] font-medium text-ink-3 whitespace-nowrap">
              <span>Balance: {balanceVisibility.revealed ? formatMoney(balanceAfter, t.Currency) : `${currencyPrefix(t.Currency)}${MASK}`}</span>
              <BalanceVisibilityButton
                revealed={balanceVisibility.revealed}
                secondsLeft={balanceVisibility.secondsLeft}
                onToggle={balanceVisibility.toggle}
              />
            </div>
          ) : null}
        </div>
      </div>

      <Popup open={detailsOpen} title="Transaction Details" onClose={() => setDetailsOpen(false)} maxWidth="max-w-lg">
        <div className="flex items-center gap-3">
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center text-sm shrink-0"
            style={tile}
          >
            <Icon name={badge.icon} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="font-bold text-sm text-ink truncate">{title}</div>
            <div className="text-[13px] text-ink-2">{t.WalletName ? `${t.WalletName} • ` : ""}{t.Currency}</div>
          </div>
          <div className="font-bold text-sm tnum" style={{ color: amountColor }}>
            {isIncome ? "+" : "-"}{formatMoney(t.Amount, t.Currency)}
          </div>
        </div>

        <div className="card-inset p-3 grid grid-cols-2 gap-x-4 gap-y-2.5">
          {t.ID ? <DetailCell label="Transaction ID" value={String(t.ID)} full /> : null}
          {t.Date ? <DetailCell label="Date" value={String(t.Date)} /> : null}
          {t.Type ? <DetailCell label="Type" value={String(t.Type)} /> : null}
          {t.Account ? <DetailCell label="Account" value={accountName(t.WalletID, t.Account)} /> : null}
          {t.SourceCategory ? <DetailCell label="Category" value={String(t.SourceCategory)} /> : null}
          {t.WhereVendor ? <DetailCell label="Vendor" value={String(t.WhereVendor)} full /> : null}
          {t.Description ? <DetailCell label="Description" value={String(t.Description)} full /> : null}
          {t.Note ? <DetailCell label="Note" value={String(t.Note)} full /> : null}
          {t.User ? <DetailCell label="Entry By" value={userMap ? (userMap[t.User] || t.User) : t.User} /> : null}
          {t.Timestamp ? <DetailCell label="Entry Time" value={String(t.Timestamp)} /> : null}
          {t.TransactionDateTime ? <DetailCell label="Transaction Time" value={String(t.TransactionDateTime)} /> : null}
          {t.SyncStatus ? <DetailCell label="Sync Status" value={String(t.SyncStatus)} /> : null}
          {t.CreatedLocallyAt ? (
            <DetailCell label="Saved Locally" value={fmtLocalDateTime(t.CreatedLocallyAt)} />
          ) : null}
          {t.SyncedAt ? (
            <DetailCell label="Synced At" value={fmtLocalDateTime(t.SyncedAt)} />
          ) : null}
          {balanceAfter !== undefined ? (
            <div className="col-span-2 flex items-center justify-between gap-2">
              <div>
                <div className="section-sub uppercase tracking-wide">Balance after</div>
                <div className="text-[13px] font-semibold text-ink mt-0.5 break-words">
                  {balanceVisibility.revealed ? formatMoney(balanceAfter, t.Currency) : `${currencyPrefix(t.Currency)}${MASK}`}
                </div>
              </div>
              <BalanceVisibilityButton
                revealed={balanceVisibility.revealed}
                secondsLeft={balanceVisibility.secondsLeft}
                onToggle={balanceVisibility.toggle}
              />
            </div>
          ) : null}
        </div>

        {(canEditThis || canDeleteThis) && (
          <div className="grid grid-cols-2 gap-2">
            {canEditThis && (
              <button onClick={() => { setDetailsOpen(false); onEdit(t); }} className="btn btn-secondary">
                <Icon name="pencil" /> Edit
              </button>
            )}
            {canDeleteThis && (
              <button onClick={() => { setDetailsOpen(false); onDelete(t.ID, t.WalletID); }} className="btn btn-danger">
                <Icon name="trash-2" /> Delete
              </button>
            )}
          </div>
        )}
      </Popup>
    </div>
  );
}

function BalanceVisibilityButton({ revealed, secondsLeft, onToggle }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="inline-flex h-5 w-5 items-center justify-center rounded text-ink-3 hover:bg-[var(--ah-surface-3)]"
      title={revealed ? `Hide balance (${secondsLeft}s)` : "Show balance"}
      aria-label={revealed ? "Hide balance" : "Show balance"}
    >
      <Icon name={revealed ? "eye-off" : "eye"} className="text-[11px]" />
    </button>
  );
}
