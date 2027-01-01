import { amountToCentsOrZero, centsToAmount } from "../utils/money.js";
import { Icon } from "../ui/Icon.jsx";
import { useState, useRef, useEffect } from "react";
import { todayStr } from "../utils/dates.js";
import { formatMoney } from "../utils/currency.js";
import Select from "../components/Select.jsx";
import Popup from "../components/Popup.jsx";
import PinFields from "../components/PinFields.jsx";
import { useToast } from "../components/Toast.jsx";
import { PIN_CHANGE_ERRORS, PIN_LENGTH_TEXT, validatePinChange } from "../utils/pin.js";
import { Segmented } from "../ui/index.jsx";
import TransactionCard from "../components/TransactionCard.jsx";
import { compareNewestFirst } from "../utils/sortTransactions.js";
import { counterpartMap, findCounterpart } from "../utils/transferDisplay.js";
import { safeImageSrc } from "../utils/safeUrl.js";

const DEFAULT_WALLET_KEY = "hisab_default_wallet";

function DefaultAvatarIcon({ className }) {
  return (
    <svg viewBox="0 0 512 512" className={className}>
      <circle cx="256" cy="256" r="246" fill="none" stroke="#9ca3af" strokeWidth="20" />
      <path
        fill="#9ca3af"
        d="M256 96c-52 0-94 42-94 94 0 30 14 57 36 74-56 20-96 60-108 110-3 12 6 24 19 24h294c13 0 22-12 19-24-12-50-52-90-108-110 22-17 36-44 36-74 0-52-42-94-94-94z"
      />
      <path fill="#fff" d="M196 356c14 26 36 42 60 42s46-16 60-42c-18-8-38-12-60-12s-42 4-60 12z" />
    </svg>
  );
}

function MenuButton({ icon, label, sub, onClick, danger }) {
  return (
    <button
      onClick={onClick}
      className={`w-full flex items-center gap-2.5 px-3 py-2 text-left transition-colors ${danger ? "text-[var(--ah-danger)] hover:bg-[var(--ah-danger-soft)] dark:hover:bg-red-900/20" : "text-ink hover:bg-[var(--ah-surface-2)] dark:hover:bg-[var(--ah-surface-3)]"}`}
    >
      <Icon name={icon} className={`w-4 text-center ${danger ? "" : "text-ink-3 dark:text-ink-3"}`} />
      <span className="flex-1 min-w-0">
        <span className="block text-[13px] font-semibold">{label}</span>
        {sub && <span className="block text-[12px] text-ink-3">{sub}</span>}
      </span>
    </button>
  );
}

export default function UserProfileView({ currentUser, transactions, transactionBalances, wallets, darkMode, onSetDark, themeMode, onSetTheme, can, onSave, onCancel, onEditTxn, onDeleteTxn, onLogout, setActiveTab }) {
  const [activeCard, setActiveCard] = useState(null);
  const toast = useToast();
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [editName, setEditName] = useState(currentUser.fullName || currentUser.username || '');
  const [defaultWallet, setDefaultWallet] = useState(() => {
    const saved = localStorage.getItem(`${DEFAULT_WALLET_KEY}_${currentUser.username}`);
    if (saved) return saved;
    return wallets.length === 1 ? String(wallets[0].WalletID) : "";
  });
  const [page, setPage] = useState(1);
  // Which wallet the "আমার Access" pills are currently showing. There is
  // deliberately no "all wallets" option — the screen always scopes to exactly
  // one wallet, defaulting to the user's default so the first thing they see
  // is the wallet they actually use. Empty string means "not yet resolved",
  // which only happens before the effect below picks a real wallet.
  const [walletFilter, setWalletFilter] = useState("");
  const [profilePic, setProfilePic] = useState(() => safeImageSrc(currentUser.profilePic));
  const [menuOpen, setMenuOpen] = useState(false);
  const fileInputRef = useRef(null);
  const editFileInputRef = useRef(null);
  const menuRef = useRef(null);
  const PER_PAGE = 10;

  useEffect(() => {
    const handler = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const byId = counterpartMap(transactions);
  const ownTransactions = transactions.filter(t => t.User === currentUser.username).sort(compareNewestFirst);

  // Resolve the wallet to display: the active filter if it still exists, else
  // the user's default, else the first accessible wallet. This means revoking a
  // user's access to the filtered wallet silently falls back to something valid
  // rather than showing a permanently empty, unclickable screen.
  const walletList = wallets || [];
  const resolvedWalletId = (() => {
    const stillValid = walletList.some(w => String(w.WalletID) === walletFilter);
    if (walletFilter && stillValid) return walletFilter;
    const defaultValid = walletList.some(w => String(w.WalletID) === defaultWallet);
    if (defaultValid) return defaultWallet;
    return walletList.length ? String(walletList[0].WalletID) : "";
  })();
  const selectedWallet = walletList.find(w => String(w.WalletID) === resolvedWalletId) || null;

  // Scopes the entire screen. WalletID is compared as a string on both sides:
  // the pill carries the stringified id while t.WalletID can arrive from the
  // sheet as a number for rows written before ids were normalised.
  const scopedTransactions = resolvedWalletId
    ? ownTransactions.filter(t => String(t.WalletID) === resolvedWalletId)
    : [];

  const thisMonth = todayStr().slice(0, 7);
  const thisMonthCount = scopedTransactions.filter(t => (t.Date || '').startsWith(thisMonth)).length;

  // Lifetime totals for the selected wallet: every Income/Expense row the user
  // recorded there, with no date window. Transfers and loan rows are excluded,
  // matching the dashboard card and the reports sheet, so the same three screens
  // never disagree about what counts as income or expense.
  const lifetimeOf = (type) => centsToAmount(
    scopedTransactions
      .filter(t => t.Type === type)
      .reduce((s, t) => s + amountToCentsOrZero(t.Amount), 0));
  const lifetimeIncome = lifetimeOf('Income');
  const lifetimeExpense = lifetimeOf('Expense');
  const lifetimeNet = lifetimeIncome - lifetimeExpense;

  const fullName = currentUser.fullName || currentUser.username;
  const canEdit = currentUser?.role === 'Admin' || can?.('MANAGE_TRANSACTIONS');
  const canDelete = currentUser?.role === 'Admin' || can?.('MANAGE_TRANSACTIONS');

  const totalPages = Math.max(1, Math.ceil(scopedTransactions.length / PER_PAGE));
  const pageItems = scopedTransactions.slice((page - 1) * PER_PAGE, page * PER_PAGE);

  // Picking a wallet must return the reader to page 1, otherwise they stay on
  // (say) page 4 of a now one-page result and see an empty list. The clamp
  // effect below only fixes out-of-range pages after the fact, which would show
  // a blank page for a moment; resetting up front avoids the flash.
  // There is no "off" state — clicking the already-selected wallet is a no-op,
  // so the screen is never left in a state with nothing selected.
  const selectWallet = (id) => {
    setWalletFilter(id);
    setPage(1);
  };

  // Keep the page inside the valid range after a transaction is deleted.
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const handlePicChange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    // Stored as base64 in a single Google Sheets cell (~50,000 character limit),
    // and base64 inflates raw bytes by ~1.37x — 30KB is the safe ceiling that
    // actually fits, not the old 1MB figure which would have silently failed.
    if (!/^image\/(png|jpe?g|webp|gif)$/.test(file.type)) { toast.error('শুধু PNG/JPG/WEBP/GIF ছবি দেওয়া যাবে!'); return; }
    if (file.size > 30 * 1024) { toast.error('ছবির সাইজ ৩০ KB এর কম হতে হবে!'); return; }
    const reader = new FileReader();
    reader.onload = (ev) => {
      setProfilePic(safeImageSrc(ev.target.result));
      onSave({ username: currentUser.username, profilePic: ev.target.result });
    };
    reader.readAsDataURL(file);
  };

  const handlePwSave = () => {
    // Trimming/confirm rules live in utils/pin.js so this screen, the admin
    // reset and the create-user form accept exactly what the server accepts.
    const result = validatePinChange({ currentPin, newPin, confirmPin });
    if (!result.ok) {
      if (result.error === PIN_CHANGE_ERRORS.EMPTY) toast.error('সব তিনটি PIN লিখুন!');
      else if (result.error === PIN_CHANGE_ERRORS.INVALID_CURRENT) toast.error('বর্তমান PIN সঠিকভাবে লিখুন!');
      else if (result.error === PIN_CHANGE_ERRORS.INVALID_NEW) toast.error('PIN ' + PIN_LENGTH_TEXT + ' অক্ষরের হতে হবে!');
      else toast.error('নতুন PIN ও Confirm PIN মিলছে না!');
      return;
    }
    // Sending the normalized form is what the server will compare against.
    onSave({ username: currentUser.username, currentPin: result.currentPin, pin: result.pin });
    setActiveCard(null);
    setCurrentPin('');
    setNewPin('');
    setConfirmPin('');
  };

  const handleEditSave = () => {
    const name = editName.trim();
    if (!name) { toast.error('Full Name খালি রাখা যাবে না!'); return; }
    localStorage.setItem(`${DEFAULT_WALLET_KEY}_${currentUser.username}`, defaultWallet);
    // The profile is scoped to one wallet, and the default is what the screen
    // opens on. If the user changes their default here, immediately show that
    // wallet's data rather than continuing to display the previous selection.
    if (defaultWallet) selectWallet(String(defaultWallet));
    onSave({ username: currentUser.username, fullName: name });
    setActiveCard(null);
  };

  const handleLogout = () => {
    setMenuOpen(false);
    onLogout();
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <button onClick={onCancel} className="text-ink-3 hover:text-ink dark:hover:text-gray-200">
          <Icon name="arrow-left" className="text-lg" />
        </button>
        <h3 className="font-bold text-ink text-base">প্রোফাইল</h3>
        <div ref={menuRef} className="relative">
          <button onClick={() => setMenuOpen(o => !o)} className={`text-lg ${menuOpen ? "text-[var(--ah-success)]" : "text-ink-3 hover:text-ink dark:hover:text-gray-200"}`} title="Profile Settings">
            <Icon name="settings" />
          </button>
          {menuOpen && (
            <div className="absolute right-0 mt-1 w-60 bg-[var(--ah-surface)] border border-[var(--ah-border)] rounded-xl shadow-lg z-50 overflow-hidden">
              <div className="px-3 pt-2 pb-1 text-[12px] font-bold text-ink-3 uppercase border-b border-[var(--ah-border)]">Profile Settings</div>
              <div className="py-1.5">
                <div className="px-3 pb-1">
                  <div className="text-[12px] font-bold text-ink-3 mb-1">Theme Mode</div>
                  <Segmented
                    className="segment-shop"
                    value={themeMode || "system"}
                    onChange={(v) => onSetTheme && onSetTheme(v)}
                    options={[
                      { value: "system", label: "সিস্টেম", icon: "contrast" },
                      { value: "light", label: "লাইট", icon: "sun" },
                      { value: "dark", label: "ডার্ক", icon: "moon" },
                    ]}
                  />
                </div>
                <div className="border-t border-[var(--ah-border)] my-1"></div>
                <MenuButton icon="user-pen" label="Edit Profile" sub="নাম, ছবি, ডিফল্ট Wallet" onClick={() => { setEditName(currentUser.fullName || currentUser.username || ''); setActiveCard('edit'); setMenuOpen(false); }} />
                <MenuButton icon="key-round" label="Change Password" sub="PIN পরিবর্তন করুন" onClick={() => { setCurrentPin(''); setNewPin(''); setConfirmPin(''); setActiveCard('password'); setMenuOpen(false); }} />
                {can?.('BACKUP_RESTORE') && <MenuButton icon="download" label="Backup & Restore" sub="ব্যাকআপ ডাউনলোড/রিস্টোর" onClick={() => { setMenuOpen(false); setActiveTab('backup'); }} />}
                <div className="border-t border-[var(--ah-border)] my-1"></div>
                <MenuButton danger icon="log-out" label="Log Out" sub="সেশন শেষ করুন" onClick={handleLogout} />
              </div>
            </div>
          )}
        </div>
      </div>

      <Popup open={activeCard === 'edit' || activeCard === 'password'} title={activeCard === 'edit' ? 'Edit Profile' : 'Change Password'} onClose={() => setActiveCard(null)}>
        {activeCard === 'edit' ? (
          <>
            <div className="flex items-center gap-3">
              <div className="w-14 h-14 rounded-full overflow-hidden bg-[var(--ah-surface-3)] border border-[var(--ah-border)] flex-shrink-0">
                {profilePic ? <img src={profilePic} alt="Profile" className="w-full h-full object-cover" /> : <DefaultAvatarIcon className="w-full h-full" />}
              </div>
              <div className="flex-1">
                <button onClick={() => editFileInputRef.current.click()} className="bg-[var(--ah-header)] text-white text-xs font-bold px-3 py-2 rounded-xl">
                  <Icon name="camera" className="me-1" /> Change Profile Pic
                </button>
                <div className="text-[12px] text-ink-3 mt-1">ছবির সাইজ ৩০ KB এর কম হতে হবে</div>
                <input ref={editFileInputRef} type="file" accept="image/*" onChange={handlePicChange} className="hidden" />
              </div>
            </div>

            <div>
              <label className="text-[12px] font-bold text-ink-2 mb-1 block">Full Name</label>
              <input value={editName} onChange={(e) => setEditName(e.target.value)} className="w-full border border-[var(--ah-border-strong)] rounded-xl px-3 py-2 text-xs bg-[var(--ah-surface)] text-ink" />
            </div>

            <div>
              <label className="text-[12px] font-bold text-ink-2 mb-1 block">Username</label>
              <div className="w-full border border-[var(--ah-border)] rounded-xl px-3 py-2 text-xs bg-[var(--ah-surface-2)] text-ink-3">@{currentUser.username} — পরিবর্তন করা যাবে না</div>
            </div>

            {wallets.length > 1 ? (
              <div>
                <label className="text-[12px] font-bold text-ink-2 mb-1 block">Default Wallet</label>
                <Select value={defaultWallet} onChange={setDefaultWallet}>
                  <option value="">Select wallet</option>
                  {wallets.map(w => <option key={w.WalletID} value={String(w.WalletID)}>{w.WalletName} ({w.Currency})</option>)}
                </Select>
                <div className="text-[12px] text-ink-3 mt-1">এই Wallet টি নতুন লেনদেনে ডিফল্ট হিসেবে ব্যবহার হবে।</div>
              </div>
            ) : wallets.length === 1 ? (
              <div>
                <label className="text-[12px] font-bold text-ink-2 mb-1 block">Default Wallet</label>
                <div className="w-full border border-[var(--ah-border)] rounded-xl px-3 py-2 text-xs bg-[var(--ah-surface-2)] text-ink">{wallets[0].WalletName} ({wallets[0].Currency})</div>
              </div>
            ) : (
              <div className="text-[12px] text-ink-3">কোনো Wallet এক্সেস নেই, তাই Default Wallet নির্বাচন করা যাবে না।</div>
            )}

            <button onClick={handleEditSave} className="w-full bg-[var(--ah-brand)] hover:bg-[var(--ah-brand-strong)] text-white font-bold py-2.5 rounded-xl text-xs shadow-md">Save Profile</button>
          </>
        ) : (
          <>
            <PinFields
              currentPin={currentPin}
              newPin={newPin}
              confirmPin={confirmPin}
              onCurrentPinChange={setCurrentPin}
              onNewPinChange={setNewPin}
              onConfirmPinChange={setConfirmPin}
            />
            <button onClick={handlePwSave} className="w-full bg-[var(--ah-brand)] hover:bg-[var(--ah-brand-strong)] text-white font-bold py-2.5 rounded-xl text-xs shadow-md">Change Password</button>
          </>
        )}
      </Popup>

      {/* Avatar Card */}
      <div className="bg-[var(--ah-surface)] rounded-2xl overflow-hidden shadow-sm">
        <div className="bg-emerald-700 h-14"></div>
        <div className="text-center pb-5 -mt-10">
          <div className="relative w-20 h-20 mx-auto mb-3">
            <div className="w-20 h-20 rounded-full overflow-hidden bg-[var(--ah-surface-3)] ring-4 ring-white dark:ring-gray-900 shadow-md">
              {profilePic ? (
                <img src={profilePic} alt="Profile" className="w-full h-full object-cover" />
              ) : (
                <DefaultAvatarIcon className="w-full h-full" />
              )}
            </div>
            <button onClick={() => fileInputRef.current.click()} className="absolute bottom-0 right-0 w-7 h-7 rounded-full bg-[var(--ah-brand)] text-white flex items-center justify-center text-[13px] border-2 border-white dark:border-gray-900 shadow-sm">
              <Icon name="camera" />
            </button>
            <input ref={fileInputRef} type="file" accept="image/*" onChange={handlePicChange} className="hidden" />
          </div>
          <div className="text-ink font-bold text-base">{fullName}</div>
          <div className="inline-flex items-center gap-1.5 mt-1.5">
            <span className={`text-[12px] font-bold px-2 py-0.5 rounded-full ${currentUser.role === 'Admin' ? 'bg-[var(--ah-success-soft)] text-[var(--ah-success)]' : 'bg-[var(--ah-info-soft)] text-[var(--ah-info)]'}`}>
              {currentUser.role}
            </span>
            <span className="text-ink-3 text-xs">@{currentUser.username}</span>
          </div>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-2">
        <div className="bg-[var(--ah-surface)] border border-[var(--ah-border)] rounded-xl p-3 flex items-center gap-2.5 shadow-2xs">
          <div className="w-9 h-9 rounded-lg bg-purple-100 dark:bg-purple-900/40 text-[var(--ah-info)] flex items-center justify-center text-sm flex-shrink-0">
            <Icon name="receipt" />
          </div>
          <div>
            <div className="text-sm font-bold text-ink leading-tight">{scopedTransactions.length}</div>
            <div className="text-[12px] text-ink-3">{selectedWallet ? `${selectedWallet.WalletName} লেনদেন` : 'মোট লেনদেন'}</div>
          </div>
        </div>
        <div className="bg-[var(--ah-surface)] border border-[var(--ah-border)] rounded-xl p-3 flex items-center gap-2.5 shadow-2xs">
          <div className="w-9 h-9 rounded-lg bg-[var(--ah-warning-soft)] text-[var(--ah-warning)] flex items-center justify-center text-sm flex-shrink-0">
            <Icon name="calendar-check" />
          </div>
          <div>
            <div className="text-sm font-bold text-ink leading-tight">{thisMonthCount}</div>
            <div className="text-[12px] text-ink-3">এই মাসে এন্ট্রি</div>
          </div>
        </div>
      </div>

      {/* Lifetime income/expense for the selected wallet. */}
      <div className="bg-[var(--ah-surface)] border border-[var(--ah-border)] rounded-xl p-3.5 shadow-2xs">
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="text-xs font-bold text-ink">মোট আয় ও খরচ</div>
          <div className="text-[12px] text-ink-3">
            {selectedWallet ? `${selectedWallet.WalletName} · সর্বমোট` : 'সর্বমোট'}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg p-2.5 bg-[var(--ah-success-soft)]">
            <div className="text-[12px] text-[var(--ah-success)] font-medium">
              <Icon name="arrow-up" className="text-[11px] me-1" />মোট আয়
            </div>
            <div className="text-sm font-bold text-[var(--ah-success)] mt-0.5 break-all tabular-nums">
              {formatMoney(lifetimeIncome, selectedWallet?.Currency)}
            </div>
          </div>
          <div className="rounded-lg p-2.5 bg-[var(--ah-danger-soft)]">
            <div className="text-[12px] text-[var(--ah-danger)] font-medium">
              <Icon name="arrow-down" className="text-[11px] me-1" />মোট খরচ
            </div>
            <div className="text-sm font-bold text-[var(--ah-danger)] mt-0.5 break-all tabular-nums">
              {formatMoney(lifetimeExpense, selectedWallet?.Currency)}
            </div>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 mt-2 pt-2 border-t border-[var(--ah-border)]">
          <span className="text-[12px] text-ink-3">নিট (আয় − খরচ)</span>
          <span className={`text-xs font-bold tabular-nums ${lifetimeNet >= 0 ? 'text-[var(--ah-success)]' : 'text-[var(--ah-danger)]'}`}>
            {formatMoney(lifetimeNet, selectedWallet?.Currency)}
          </span>
        </div>
      </div>

      {/* Access Summary — doubles as the wallet filter for everything below. */}
      <div className="bg-[var(--ah-surface)] border border-[var(--ah-border)] rounded-xl p-3.5 shadow-2xs">
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="text-xs font-bold text-ink">আমার Access</div>
          {walletList.length > 0 && (
            <span className="text-[12px] text-ink-3">
              {selectedWallet ? `${selectedWallet.WalletName} দেখানো হচ্ছে` : ''}
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {walletList.length === 0 && <span className="text-[13px] text-ink-3">কোনো Wallet এক্সেস নেই</span>}
          {walletList.map(w => {
            const id = String(w.WalletID);
            const active = resolvedWalletId === id;
            const isDefault = id === defaultWallet;
            // Count only this user's own transactions in that wallet, so the
            // badge reflects what the list will actually show.
            const count = ownTransactions.filter(t => String(t.WalletID) === id).length;
            return (
              <button
                key={w.WalletID}
                type="button"
                onClick={() => selectWallet(id)}
                aria-pressed={active}
                className={`text-[12px] font-semibold px-2 py-1 rounded-full transition-colors ${
                  active
                    ? "bg-[var(--ah-brand)] text-white shadow-sm"
                    : isDefault
                    ? "bg-[var(--ah-success-soft)] text-[var(--ah-success)] hover:bg-[var(--ah-success-soft-2)] dark:hover:bg-emerald-900/60"
                    : "bg-[var(--ah-surface-3)] text-ink-2 hover:bg-[var(--ah-surface-3)] dark:hover:bg-[var(--ah-header-2)]"
                }`}
              >
                {w.WalletName} ({w.Currency}){isDefault ? ' • Default' : ''} · {count}
              </button>
            );
          })}
        </div>
      </div>

      {/* Transaction History */}
      <div>
        <div className="text-xs font-bold text-ink mb-2">লেনদেন ইতিহাস</div>
        <div className="space-y-2">
          {pageItems.length === 0 ? (
            <div className="text-center py-8 text-ink-3 text-xs">
              {selectedWallet ? `${selectedWallet.WalletName}-এ কোনো লেনদেন নেই।` : 'কোনো লেনদেন নেই।'}
            </div>
          ) : pageItems.map((t) => (
            <TransactionCard key={t.ID} t={t} counterpart={findCounterpart(byId, t)} balanceAfter={transactionBalances?.get(t)} canEdit={canEdit} canDelete={canDelete} onEdit={onEditTxn} onDelete={onDeleteTxn} />
          ))}
        </div>

        {totalPages > 1 && (
          <div className="flex justify-center items-center gap-1.5 mt-3">
            <button disabled={page === 1} onClick={() => setPage(page - 1)} className="w-7 h-7 rounded-lg text-xs font-semibold text-ink-3 disabled:opacity-30"><Icon name="chevron-left" /></button>
            {Array.from({ length: totalPages }, (_, i) => i + 1).map(n => (
              <button key={n} onClick={() => setPage(n)} className={`w-7 h-7 rounded-lg text-xs font-semibold ${page === n ? 'bg-[var(--ah-brand)] text-white' : 'bg-[var(--ah-surface-3)] text-ink-2'}`}>{n}</button>
            ))}
            <button disabled={page === totalPages} onClick={() => setPage(page + 1)} className="w-7 h-7 rounded-lg text-xs font-semibold text-ink-3 disabled:opacity-30"><Icon name="chevron-right" /></button>
          </div>
        )}
      </div>
    </div>
  );
}