import { Icon } from "../ui/Icon.jsx";
import { useState, useMemo, useEffect } from "react";
import Select from "../components/Select.jsx";
import Popup from "../components/Popup.jsx";
import TransactionCard from "../components/TransactionCard.jsx";
import { compareNewestFirst } from "../utils/sortTransactions.js";
import { counterpartMap, findCounterpart } from "../utils/transferDisplay.js";
import { DATE_CHOICES } from "../utils/loan.js";
import { dateInRange, todayStr } from "../utils/dates.js";
import { getWalletAccounts, onAccountsChange } from "../utils/accounts.js";
import { metaHasMoreOlder, isWindowed } from "../utils/fastLogin.js";
import { AppDateField, Chip, EmptyState, PageHeader, Segmented } from "../ui/index.jsx";

// Shows the active window so the applied filter is visible without reopening
// the sheet. "Custom" keeps the raw range because the two dates are the only
// honest description of it.
function dateRangeLabel(range) {
  if (!range || range.option === "all") return "সব সময়";
  if (range.option === "custom") {
    if (range.from && range.to) return `${range.from} থেকে ${range.to}`;
    if (range.from) return `${range.from} থেকে আজ`;
    if (range.to) return `শুরু থেকে ${range.to}`;
    return "Custom Date Range";
  }
  return (DATE_CHOICES.find((d) => d.value === range.option) || {}).label || "সব সময়";
}

export default function TransactionsView({ transactions, transactionBalances, wallets, onDelete, onEdit, canEdit, canDelete, searchTerm, setSearchTerm, filterType, setFilterType, filterWallet, setFilterWallet, filterUser, setFilterUser, filterAccount, setFilterAccount, canViewUsers, users, transactionsMeta, onLoadOlder, loadingOlder }) {
  const [page, setPage] = useState(1);
  const PER_PAGE = 15;

  // Date range is kept local to this view rather than lifted into App: it is
  // only ever read here, and lifting it would put filter state in two places.
  // draft* is what the open sheet is editing; dateRange is the applied value,
  // so closing the sheet without applying discards the edits.
  const [dateRange, setDateRange] = useState({ option: "all", from: "", to: "" });
  const [draft, setDraft] = useState({ option: "all", from: "", to: "" });
  const [dateSheetOpen, setDateSheetOpen] = useState(false);

  const userMap = useMemo(() => {
    const map = {};
    (users || []).forEach((u) => {
      map[u.Username] = u.FullName || u.Username;
    });
    return map;
  }, [users]);

  // Defense-in-depth: only ever render/export transactions belonging to a
  // wallet in the user's authorized wallet list. The backend already filters,
  // but this keeps a stray row from leaking into the UI or CSV export.
  const accessibleWalletIds = useMemo(() => new Set((wallets || []).map(w => String(w.WalletID))), [wallets]);

  // Account ids are only unique within a wallet, so the
  // account filter is only meaningful inside one wallet. The report-wide
  // "All wallets" option is gone: exactly one accessible wallet is selected,
  // falling back to the first one when the requested id is missing.
  const selectedWalletId = useMemo(() => {
    const ids = (wallets || []).map((w) => String(w.WalletID));
    return ids.includes(String(filterWallet)) ? String(filterWallet) : (ids[0] || "");
  }, [wallets, filterWallet]);

  // Keep filterWallet in sync so the rest of the app (and a reload) sees a
  // concrete wallet. Changing wallets also clears the account filter: an
  // account picked in the previous wallet may not exist in the new one.
  useEffect(() => {
    if (selectedWalletId && String(filterWallet) !== selectedWalletId) {
      setFilterWallet(selectedWalletId);
      setFilterAccount("All");
    }
  }, [selectedWalletId, filterWallet, setFilterWallet, setFilterAccount]);

  // Account chips follow the account registry for the selected wallet only,
  // one pill per distinct account id. Re-renders when accounts are (re)loaded.
  const [accountsVersion, forceAccounts] = useState(0);
  useEffect(() => onAccountsChange(() => forceAccounts((v) => v + 1)), []);

  const accountChips = useMemo(() => {
    const map = {};
    if (selectedWalletId) {
      getWalletAccounts(selectedWalletId, { activeOnly: false }).forEach((a) => {
        if (!map[a.AccountID]) map[a.AccountID] = { id: a.AccountID, name: a.Name };
      });
    }
    // V2: never fabricate Cash/Bank account chips — show only real accounts
    // configured for this wallet.
    return Object.values(map);
  }, [selectedWalletId, accountsVersion]);

  // A stale account id (from another wallet, or a deleted account) can never
  // match the selected wallet's rows, so fall back to "All" instead of showing
  // an empty list with no active chip.
  useEffect(() => {
    if (filterAccount === "All") return;
    const known = accountChips.some((a) => a.id === filterAccount);
    if (!known) setFilterAccount("All");
  }, [accountChips, filterAccount, setFilterAccount]);

  const filteredTxns = useMemo(
    () =>
      transactions
        .filter((t) => {
          const matchesWalletAccess = !accessibleWalletIds.size || accessibleWalletIds.has(String(t.WalletID));
          if (!matchesWalletAccess) return false;
          const matchesSearch =
            (t.Description || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
            (t.SourceCategory || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
            (t.WhereVendor || "").toLowerCase().includes(searchTerm.toLowerCase());
          const matchesType = filterType === "All" || t.Type.toLowerCase().includes(filterType.toLowerCase());
          const matchesWallet = !selectedWalletId || String(t.WalletID) === selectedWalletId;
          const matchesUser = !canViewUsers || filterUser === "All" || t.User === filterUser;
          const matchesAccount = filterAccount === "All" || (t.Account || "").toLowerCase() === filterAccount.toLowerCase();
          const matchesDate = dateInRange(t.Date, dateRange, todayStr());
          return matchesSearch && matchesType && matchesWallet && matchesUser && matchesAccount && matchesDate;
        })
        .sort(compareNewestFirst),
    [transactions, searchTerm, filterType, selectedWalletId, filterUser, filterAccount, dateRange, canViewUsers, accessibleWalletIds]
  );

  useEffect(() => {
    setPage(1);
  }, [searchTerm, filterType, filterWallet, filterUser, filterAccount, dateRange]);

  const byId = useMemo(() => counterpartMap(transactions), [transactions]);
  const totalPages = Math.max(1, Math.ceil(filteredTxns.length / PER_PAGE));
  const pageItems = filteredTxns.slice((page - 1) * PER_PAGE, page * PER_PAGE);

  // After deleting rows (or a filter reducing the list), page may point past
  // the last page; clamp it so the list and the "Showing X–Y" text stay valid.
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  return (
    <div className="space-y-3">
      <PageHeader
        title="Transactions"
        subtitle="হিসাবের তালিকা"
        icon="list-checks"
        right={
          <span
            className="badge"
            style={{ background: "var(--ah-brand-soft)", color: "var(--ah-brand-strong)" }}
          >
            {filteredTxns.length} টি
          </span>
        }
      />

      <div className="relative">
        <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-3 text-xs" />
        <input
          type="text"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          placeholder="Search..."
          className="input pl-9"
        />
      </div>

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[13px] text-ink-3 min-w-0">
          <Icon name="calendar-days" className="text-[12px] shrink-0" />
          <span className="truncate">{dateRangeLabel(dateRange)}</span>
        </div>
        <button
          onClick={() => { setDraft(dateRange); setDateSheetOpen(true); }}
          className="chip shrink-0"
          style={
            dateRange.option === "all"
              ? undefined
              : { background: "var(--ah-brand)", borderColor: "var(--ah-brand)", color: "var(--ah-brand-contrast)" }
          }
        >
          <Icon name="sliders-horizontal" className="text-[11px]" /> তারিখ
        </button>
      </div>

      <Popup open={dateSheetOpen} title="তারিখ ফিল্টার" onClose={() => setDateSheetOpen(false)}>
        <div className="flex flex-wrap gap-1.5">
          {DATE_CHOICES.map((d) => (
            <Chip
              key={d.value}
              active={draft.option === d.value}
              onClick={() => setDraft((p) => ({ ...p, option: d.value }))}
            >
              {d.label}
            </Chip>
          ))}
        </div>

        {draft.option === "custom" && (
          <div className="grid grid-cols-1 gap-2">
            <div>
              <AppDateField label="তারিখ (থেকে)" value={draft.from} onChange={(value) => setDraft((p) => ({ ...p, from: value }))} />
            </div>
            <div>
              <AppDateField label="তারিখ (পর্যন্ত)" value={draft.to} onChange={(value) => setDraft((p) => ({ ...p, to: value }))} />
            </div>
            {/* Catching the inverted case here beats silently returning nothing:
                a from later than to would otherwise filter out every row. */}
            {draft.from && draft.to && draft.from > draft.to && (
              <div className="err">
                <Icon name="circle-alert" />
                "থেকে" তারিখ "পর্যন্ত" তারিখের পরে হতে পারে না।
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={() => { setDateRange({ option: "all", from: "", to: "" }); setDateSheetOpen(false); }}
            className="btn btn-secondary"
          >
            রিসেট
          </button>
          <button
            disabled={draft.option === "custom" && draft.from && draft.to && draft.from > draft.to}
            onClick={() => { setDateRange(draft); setDateSheetOpen(false); }}
            className="btn btn-primary"
          >
            ফিল্টার করুন
          </button>
        </div>
      </Popup>

      <div className={canViewUsers ? "grid grid-cols-2 gap-2" : ""}>
        <div>
          <label className="label">Wallet</label>
          <Select
            value={selectedWalletId}
            onChange={(value) => {
              setFilterWallet(value);
              setFilterAccount("All");
            }}
          >
            {wallets.map((w) => (
              <option key={w.WalletID} value={w.WalletID}>
                {w.WalletName} ({w.Currency})
              </option>
            ))}
          </Select>
        </div>

        {canViewUsers && (
          <div>
            <label className="label">ব্যবহারকারী</label>
            <Select value={filterUser} onChange={setFilterUser}>
              <option value="All">সব ব্যবহারকারী</option>
              {[...new Set(transactions.map((t) => t.User).filter(Boolean))].map((user) => (
                <option key={user} value={user}>
                  {user}
                </option>
              ))}
            </Select>
          </div>
        )}
      </div>

      <Segmented
        className="segment-shop"
        value={filterType}
        onChange={setFilterType}
        options={["All", "Income", "Expense", "Transfer"]}
      />
      <div className="flex gap-1.5 overflow-x-auto pb-1 text-xs">
        {[{ id: "All", name: "All" }, ...accountChips].map((a) => (
          <Chip key={a.id} active={filterAccount === a.id} onClick={() => setFilterAccount(a.id)}>
            {a.name}
          </Chip>
        ))}
      </div>

      <div className="text-[13px] text-ink-3 px-1">
        {filteredTxns.length > 0
          ? `Showing ${(page - 1) * PER_PAGE + 1}–${Math.min(page * PER_PAGE, filteredTxns.length)} of ${filteredTxns.length}`
          : ""}
      </div>

      <div className="space-y-2">
        {pageItems.length === 0 ? (
          <div className="card">
            <EmptyState
              icon="inbox"
              title="কোনো লেনদেন পাওয়া যায়নি"
              text="নতুন লেনদেন যোগ করুন অথবা ফিল্টার পরিবর্তন করুন।"
            />
          </div>
        ) : (
          pageItems.map((t) => <TransactionCard key={t.ID} t={t} counterpart={findCounterpart(byId, t)} balanceAfter={transactionBalances?.get(t)} userMap={userMap} canEdit={canEdit} canDelete={canDelete} onEdit={onEdit} onDelete={onDelete} />)
        )}
      </div>

      {isWindowed(transactionsMeta) && (
        <div className="text-[13px] text-ink-3 px-1">
          সাম্প্রতিক লেনদেন লোড হয়েছে — সার্চ/ফিল্টার এখন লোড করা লেনদেনের মধ্যে চলবে।
          পুরোনো খুঁজতে নিচের বোতামে আরও লোড করুন।
        </div>
      )}
      {onLoadOlder && metaHasMoreOlder(transactionsMeta, selectedWalletId) && (
        <button
          onClick={() => onLoadOlder(selectedWalletId)}
          disabled={loadingOlder}
          className="btn btn-secondary w-full"
        >
          {loadingOlder ? "লোড হচ্ছে…" : "আরও পুরোনো লেনদেন"}
        </button>
      )}

      {totalPages > 1 && (
        <div className="flex justify-center items-center gap-1.5 pt-2 flex-wrap">
          <button
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
            className="icon-btn"
            aria-label="আগের পাতা"
          >
            <Icon name="chevron-left" className="text-xs" />
          </button>
          {Array.from({ length: totalPages }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              onClick={() => setPage(n)}
              className={`w-8 h-8 rounded-lg text-xs font-semibold transition-colors ${
                page === n
                  ? "bg-[var(--ah-brand)] text-[var(--ah-brand-contrast)]"
                  : "bg-[var(--ah-surface-3)] text-ink-2"
              }`}
            >
              {n}
            </button>
          ))}
          <button
            disabled={page === totalPages}
            onClick={() => setPage(page + 1)}
            className="icon-btn"
            aria-label="পরের পাতা"
          >
            <Icon name="chevron-right" className="text-xs" />
          </button>
        </div>
      )}
    </div>
  );
}
