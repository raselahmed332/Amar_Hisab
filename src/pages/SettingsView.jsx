import { Icon } from "../ui/Icon.jsx";
import { useState, useEffect, useMemo, useRef } from "react";
import { api } from "../api.js";
import Select from "../components/Select.jsx";
import Popup from "../components/Popup.jsx";
import { useToast } from "../components/Toast.jsx";
import { useConfirm } from "../components/ConfirmDialog.jsx";
import { getAllCurrencies, getActiveCurrencies, refreshCurrencies, onCurrenciesChange, formatMoney, amountInputProps, currencyDecimals } from "../utils/currency.js";
import { loadAccounts } from "../utils/accounts.js";
import { parseOpeningBalanceCents, normalizeCurrencyDecimals } from "../utils/money.js";
import { SectionCard, InlineEmptyState, InlineLoading, EmptyState, ErrorState } from "../ui/index.jsx";

const INPUT_CLS = "input";
const LABEL_CLS = "label";

function CategoriesManager({ currentUser, can, showAlert }) {
  const [categories, setCategories] = useState(null);
  const [name, setName] = useState('');
  const [type, setType] = useState('Expense');
  const [adding, setAdding] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [addError, setAddError] = useState('');
  const [editingCategory, setEditingCategory] = useState(null);
  const [editName, setEditName] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [loadError, setLoadError] = useState('');
  const toast = useToast();
  const confirm = useConfirm();

  const load = () => {
    setLoadError('');
    api.getCategories(currentUser.username).then((res) => {
      if (res.status === 'ERROR') { setCategories([]); setLoadError(res.message || 'Failed to load categories.'); return; }
      if (res.status === 'SUCCESS') setCategories(res.categories || []);
    }).catch(() => { setCategories([]); setLoadError('Failed to load categories.'); });
  };

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleAdd = (e) => {
    e.preventDefault();
    if (adding) return;
    setAddError('');
    if (!name.trim()) { setAddError('Category name is required.'); return; }
    if (name.trim().length > 60) { setAddError('Category name must be at most 60 characters.'); return; }
    setAdding(true);
    api.addCategory(name.trim(), type, currentUser.username).then((res) => {
      if (res.status === 'SUCCESS') { setName(''); setAddOpen(false); load(); showAlert(res.message, 'success'); }
      else setAddError(res.message || 'Failed to add category.');
    }).catch(() => { setAddError('Network error. Please try again.'); showAlert('Network error. Please try again.', 'error'); })
      .finally(() => setAdding(false));
  };

  const handleDelete = async (categoryId) => {
    const ok = await confirm({ message: 'Delete this category? Existing history will remain unchanged.' });
    if (!ok) return;
    api.deleteCategory(categoryId, currentUser.username).then((res) => {
      showAlert(res.message, res.status === 'ERROR' ? 'error' : 'success');
      if (res.status === 'SUCCESS') load();
    }).catch(() => showAlert('Network error. Please try again.', 'error'));
  };

  const handleSaveEdit = () => {
    if (!editingCategory || savingEdit) return;
    const trimmed = editName.trim();
    if (!trimmed) return toast.error('Category name is required.');
    if (trimmed === editingCategory.Name) { setEditingCategory(null); return; }
    setSavingEdit(true);
    api.updateCategory(editingCategory.CategoryID, { name: trimmed }, currentUser.username).then((res) => {
      showAlert(res.message, res.status === 'ERROR' ? 'error' : 'success');
      if (res.status === 'SUCCESS') { setEditingCategory(null); load(); }
    }).catch(() => showAlert('Network error. Please try again.', 'error')).finally(() => setSavingEdit(false));
  };

  if (!can('MANAGE_CATEGORIES')) return null;
  const groups = ['Expense', 'Income'].map((t) => ({
    type: t,
    tone: t === 'Expense' ? 'bg-[var(--ah-danger-soft)] text-[var(--ah-danger)]' : 'bg-[var(--ah-success-soft)] text-[var(--ah-success)]',
    items: (categories || []).filter((c) => c.Type === t),
  }));

  return (
    <SectionCard icon="tags" tone="info" title="Categories" subtitle="Income and expense categories" count={categories ? categories.length : undefined}>
      <button type="button" onClick={() => { setAddError(''); setAddOpen(true); }} className="btn btn-secondary btn-sm w-full"><Icon name="plus" /> Add category</button>
      {categories === null && <InlineLoading />}
      {loadError && <ErrorState text={loadError} onRetry={load} />}
      {!loadError && categories && (
        <div className="grid grid-cols-2 gap-2.5 items-start">
          {groups.map(({ type: t, tone, items }) => (
            <div key={t} className="min-w-0">
              <div className="flex items-center gap-1.5 mb-1.5"><span className={`text-xs font-bold px-2 py-1 rounded-full ${tone}`}>{t}</span><span className="text-[13px] text-ink-3 tabular-nums">{items.length}</span></div>
              {items.length === 0 ? <div className="text-[13px] text-ink-3 py-1 px-1">No categories</div> : (
                <ul className="rounded-xl border border-[var(--ah-border)] overflow-hidden divide-y divide-[var(--ah-border)]">
                  {items.map((c) => (
                    <li key={c.CategoryID} className="flex items-center gap-1.5 px-2 py-1.5 text-xs bg-[var(--ah-surface)]">
                      <span className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 ${tone}`}><Icon name={t === 'Expense' ? 'arrow-up' : 'arrow-down'} className="text-[10px]" /></span>
                      <span className="flex-1 min-w-0 font-semibold text-ink truncate">{c.Name}</span>
                      <button onClick={() => { setEditingCategory(c); setEditName(c.Name); }} aria-label={`Edit ${c.Name}`} className="shrink-0 w-5 h-5 rounded text-ink-3 hover:text-[var(--ah-info)] hover:bg-[var(--ah-info-soft)] transition-colors flex items-center justify-center"><Icon name="pencil" className="text-[11px]" /></button>
                      <button onClick={() => handleDelete(c.CategoryID)} aria-label={`Delete ${c.Name}`} className="shrink-0 w-5 h-5 rounded text-ink-3 hover:text-[var(--ah-danger)] hover:bg-[var(--ah-danger-soft)] transition-colors flex items-center justify-center"><Icon name="trash-2" className="text-[11px]" /></button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}

      <Popup open={addOpen} onClose={() => { if (!adding) setAddOpen(false); }} title="Add category" maxWidth="max-w-xs">
        <form onSubmit={handleAdd} className="space-y-3">
          <div><label className={LABEL_CLS} htmlFor="cat-name">Category name</label><input id="cat-name" autoFocus maxLength={60} value={name} onChange={(e) => { setName(e.target.value); if (addError) setAddError(''); }} placeholder="Category name" className={INPUT_CLS} /></div>
          <div><label className={LABEL_CLS} htmlFor="cat-type">Type</label><Select value={type} onChange={setType}><option value="Expense">Expense</option><option value="Income">Income</option></Select></div>
          {addError ? <div className="err"><Icon name="circle-alert" />{addError}</div> : null}
          <div className="grid grid-cols-2 gap-2"><button type="button" className="btn btn-secondary" disabled={adding} onClick={() => setAddOpen(false)}>Cancel</button><button type="submit" className="btn btn-primary" disabled={adding}>{adding ? <Icon name="loader-circle" /> : <Icon name="plus" />} Add</button></div>
        </form>
      </Popup>

      <Popup open={editingCategory !== null} onClose={() => { if (!savingEdit) setEditingCategory(null); }} title={editingCategory ? `Edit ${editingCategory.Name}` : ''} maxWidth="max-w-xs">
        <div className="space-y-3">
          <div><label className={LABEL_CLS} htmlFor="edit-cat-name">Category name</label><input id="edit-cat-name" value={editName} onChange={(e) => setEditName(e.target.value)} maxLength={60} className={INPUT_CLS} /></div>
          <div className="rounded-xl bg-[var(--ah-surface-2)] border border-[var(--ah-border)] px-3 py-2.5 flex items-center justify-between gap-3"><span className="text-[13px] text-ink-2">Type</span><span className={`text-[12px] font-bold px-2 py-0.5 rounded-md ${editingCategory?.Type === 'Expense' ? 'bg-[var(--ah-danger-soft)] text-[var(--ah-danger)]' : 'bg-[var(--ah-success-soft)] text-[var(--ah-success)]'}`}>{editingCategory?.Type || ''}</span></div>
          <button onClick={handleSaveEdit} disabled={savingEdit} className="btn btn-primary w-full">{savingEdit ? <Icon name="loader-circle" /> : <Icon name="check" />} Save</button>
        </div>
      </Popup>
    </SectionCard>
  );
}

function CurrenciesManager({ currentUser, can, showAlert }) {
  const [currencies, setCurrencies] = useState(null);
  const [code, setCode] = useState('');
  const [symbol, setSymbol] = useState('');
  // Precision is configurable per currency: 0, 2 or 3 decimals
  // (JPY / BDT / KWD). 2 is the default for a new currency. The backend
  // blocks changing precision while the currency is in use.
  const CURRENCY_DECIMALS = 2;
  const [flag, setFlag] = useState('');
  const [editFlag, setEditFlag] = useState('');
  const [decimals, setDecimals] = useState(String(CURRENCY_DECIMALS));
  const [loanEnabled, setLoanEnabled] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [addError, setAddError] = useState('');
  const [editingCode, setEditingCode] = useState(null);
  const [editSymbol, setEditSymbol] = useState('');
  const [editDecimals, setEditDecimals] = useState(String(CURRENCY_DECIMALS));
  const [editActive, setEditActive] = useState(true);
  const [editLoan, setEditLoan] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [pendingToggle, setPendingToggle] = useState('');
  const toggleBusyRef = useRef(false);
  const toast = useToast();
  const confirm = useConfirm();

  useEffect(() => {
    if (!can('MANAGE_CURRENCIES')) return;
    return onCurrenciesChange((list) => { if (list) setCurrencies(list); });
  }, [can]);
  useEffect(() => { if (can('MANAGE_CURRENCIES')) { setCurrencies(getAllCurrencies()); refreshCurrencies(currentUser.username); } }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleAdd = (e) => {
    e.preventDefault();
    if (adding) return;
    setAddError('');
    const c = code.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) { setAddError('Code must be exactly 3 letters (e.g. BDT).'); return; }
    if (!symbol.trim()) { setAddError('Symbol is required.'); return; }
    const dp = normalizeCurrencyDecimals(decimals);
    if (dp === null) {
      setAddError('Decimals must be 0, 2 or 3 (e.g. JPY 0, BDT 2, KWD 3).');
      return;
    }
    setAdding(true);
    api.addCurrency({ code: c, symbol: symbol.trim(), decimals: dp, loanEnabled, flag: flag.trim() }, currentUser.username).then((res) => {
      if (res.status === 'SUCCESS') { setCode(''); setSymbol(''); setFlag(''); setDecimals(String(CURRENCY_DECIMALS)); setLoanEnabled(false); setAddOpen(false); refreshCurrencies(currentUser.username); showAlert(res.message, 'success'); }
      else setAddError(res.message || 'Failed to add currency.');
    }).catch(() => { setAddError('Network error. Please try again.'); showAlert('Network error. Please try again.', 'error'); }).finally(() => setAdding(false));
  };

  const handleDelete = async (currencyCode) => {
    const ok = await confirm({ message: `Delete ${currencyCode}? Existing wallets/transactions will remain unchanged.` });
    if (!ok) return;
    api.deleteCurrency(currencyCode, currentUser.username).then((res) => {
      showAlert(res.message, res.status === 'ERROR' ? 'error' : 'success');
      if (res.status === 'SUCCESS') refreshCurrencies(currentUser.username);
    }).catch(() => showAlert('Network error. Please try again.', 'error'));
  };

  const openEdit = (c) => {
    setEditingCode(c.code);
    setEditSymbol(c.symbol || '');
    setEditDecimals(String(c.decimals == null ? CURRENCY_DECIMALS : c.decimals));
    setEditFlag(c.flag || c.icon || '');
    setEditActive(c.status !== 'Inactive');
    setEditLoan(!!c.loanEnabled);
  };
  const handleSaveEdit = () => {
    if (!editingCode || savingEdit) return;
    if (!editSymbol.trim()) return toast.error('Symbol is required.');
    const current = (currencies || []).find((c) => c.code === editingCode);
    const currentDecimals = String(current && current.decimals != null ? current.decimals : CURRENCY_DECIMALS);
    const payload = {
      symbol: editSymbol.trim(),
      flag: editFlag.trim(),
      status: editActive ? 'Active' : 'Inactive',
      loanEnabled: editLoan,
    };
    // Only send decimals when actually changed, so editing a currency never
    // overwrites its stored precision with a hardcoded 2.
    if (editDecimals !== currentDecimals) {
      const dp = normalizeCurrencyDecimals(editDecimals);
      if (dp === null) {
        return toast.error('Decimals must be 0, 2 or 3 (e.g. JPY 0, BDT 2, KWD 3).');
      }
      payload.decimals = dp;
    }
    setSavingEdit(true);
    api.updateCurrency(editingCode, payload, currentUser.username).then((res) => {
      showAlert(res.message, res.status === 'ERROR' ? 'error' : 'success');
      if (res.status === 'SUCCESS') { setEditingCode(null); refreshCurrencies(currentUser.username); }
    }).catch(() => showAlert('Network error. Please try again.', 'error')).finally(() => setSavingEdit(false));
  };

  const toggleStatus = (c) => {
    if (toggleBusyRef.current) return;
    toggleBusyRef.current = true;
    setPendingToggle(c.code);
    api.updateCurrency(c.code, { status: c.status === 'Active' ? 'Inactive' : 'Active' }, currentUser.username).then((res) => {
      showAlert(res.message, res.status === 'ERROR' ? 'error' : 'success');
      if (res.status === 'SUCCESS') refreshCurrencies(currentUser.username);
    }).catch(() => showAlert('Network error. Please try again.', 'error')).finally(() => { toggleBusyRef.current = false; setPendingToggle(''); });
  };

  if (!can('MANAGE_CURRENCIES')) return null;
  return (
    <SectionCard icon="coins" tone="success" title="Currencies" subtitle="Active currencies for wallets and transactions" count={currencies ? currencies.length : undefined}>
      <button type="button" onClick={() => { setAddError(''); setAddOpen(true); }} className="btn btn-secondary btn-sm w-full"><Icon name="plus" /> Add currency</button>
      <Popup open={addOpen} onClose={() => { if (!adding) setAddOpen(false); }} title="Add currency" maxWidth="max-w-sm">
        <form onSubmit={handleAdd} className="space-y-3">
          <div className="grid grid-cols-[1fr_72px] gap-2">
            <div><label className={LABEL_CLS} htmlFor="cur-code">Code</label><input id="cur-code" autoFocus value={code} onChange={(e) => { setCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3)); if (addError) setAddError(''); }} placeholder="USD" maxLength={3} className={`${INPUT_CLS} uppercase tracking-wider`} /></div>
            <div><label className={LABEL_CLS} htmlFor="cur-symbol">Symbol</label><input id="cur-symbol" value={symbol} onChange={(e) => setSymbol(e.target.value.slice(0, 6))} placeholder="$" maxLength={6} className={`${INPUT_CLS} text-center text-base`} /></div>
            <div><label className={LABEL_CLS} htmlFor="cur-flag">Flag (optional)</label><input id="cur-flag" value={flag} onChange={(e) => setFlag(e.target.value.slice(0, 8))} placeholder="🏳️" maxLength={8} className={`${INPUT_CLS} text-center text-[28px] leading-none`} /></div>
          </div>
          <div className="grid grid-cols-[96px_1fr] items-center gap-2">
            <div><label className={LABEL_CLS} htmlFor="cur-decimals">Decimals</label><input id="cur-decimals" type="number" min="0" max="3" step="1" value={decimals} onChange={(e) => { setDecimals(e.target.value); if (addError) setAddError(''); }} className={`${INPUT_CLS} text-center`} /></div>
            <div className="text-[12px] text-ink-3 leading-tight pt-3">Decimals: 0, 2 or 3 (JPY 0, BDT 2, KWD 3).</div>
          </div>
          <label className="flex items-center justify-between gap-3 rounded-xl bg-[var(--ah-surface-2)] border border-[var(--ah-border)] px-3 py-2.5 cursor-pointer">
            <span className="text-xs text-ink-2">Loan enabled</span>
            <button type="button" role="switch" aria-checked={loanEnabled} onClick={() => setLoanEnabled((v) => !v)} className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${loanEnabled ? 'bg-[var(--ah-warning)]' : 'bg-[var(--ah-border-strong)]'}`}><span className={`block w-4 h-4 rounded-full bg-[var(--ah-surface)] shadow transition-transform ${loanEnabled ? 'translate-x-4' : ''}`}></span></button>
          </label>
          {addError ? <div className="err"><Icon name="circle-alert" />{addError}</div> : null}
          <div className="grid grid-cols-2 gap-2"><button type="button" className="btn btn-secondary" disabled={adding} onClick={() => setAddOpen(false)}>Cancel</button><button type="submit" className="btn btn-primary" disabled={adding}>{adding ? <Icon name="loader-circle" /> : <Icon name="plus" />} Add</button></div>
        </form>
      </Popup>
      {currencies === null && <InlineLoading />}
      {currencies && (currencies.length === 0 ? <InlineEmptyState icon="coins">No currencies configured.</InlineEmptyState> : (
        <ul className="rounded-xl border border-[var(--ah-border)] overflow-hidden divide-y divide-[var(--ah-border)]">
          {currencies.map((c) => {
            const active = c.status !== 'Inactive';
            return (
              <li key={c.code} className="flex items-center gap-2 px-3 py-1.5 bg-[var(--ah-surface)]">
                <span className={`w-8 h-8 rounded-full flex items-center justify-center text-[13px] font-black shrink-0 ${active ? 'bg-[var(--ah-success-soft)] text-[var(--ah-success)]' : 'bg-[var(--ah-surface-3)] text-ink-3'}`}>{(c.symbol || c.code).slice(0, 3)}</span>
                <div className="min-w-0 flex-1"><div className="text-xs font-bold text-ink leading-tight truncate">{c.code}</div><div className="text-[12px] text-ink-3 truncate">{c.decimals} decimals{c.loanEnabled ? ' • loan' : ''}</div></div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button type="button" disabled={pendingToggle === c.code} aria-pressed={active} onClick={() => toggleStatus(c)} className={`inline-flex items-center justify-center min-w-[46px] text-[12px] font-bold px-1.5 py-0.5 rounded-md transition-colors cursor-pointer disabled:cursor-wait disabled:opacity-60 ${active ? 'bg-[var(--ah-success-soft)] text-[var(--ah-success)]' : 'bg-[var(--ah-surface-3)] text-ink-3'}`}>{pendingToggle === c.code ? <Icon name="loader-circle" className="text-[12px]" /> : (active ? 'Active' : 'Inactive')}</button>
                  <button onClick={() => openEdit(c)} aria-label={`Edit ${c.code}`} className="w-6 h-6 rounded-lg text-ink-3 hover:text-[var(--ah-info)] hover:bg-[var(--ah-info-soft)] transition-colors flex items-center justify-center"><Icon name="pencil" className="text-[12px]" /></button>
                  <button onClick={() => handleDelete(c.code)} aria-label={`Delete ${c.code}`} className="w-6 h-6 rounded-lg text-ink-3 hover:text-[var(--ah-danger)] hover:bg-[var(--ah-danger-soft)] transition-colors flex items-center justify-center"><Icon name="trash-2" className="text-[12px]" /></button>
                </div>
              </li>
            );
          })}
        </ul>
      ))}
      <Popup open={editingCode !== null} onClose={() => { if (!savingEdit) setEditingCode(null); }} title={editingCode ? `${editingCode} settings` : ''} maxWidth="max-w-xs">
        <div className="space-y-3">
          <div className="grid grid-cols-[1fr_88px] gap-2">
            <div><label className={LABEL_CLS} htmlFor="edit-cur-symbol">Symbol</label><input id="edit-cur-symbol" value={editSymbol} onChange={(e) => setEditSymbol(e.target.value.slice(0, 6))} maxLength={6} placeholder="৳" className={`${INPUT_CLS} text-center text-base`} /></div>
            <div><label className={LABEL_CLS} htmlFor="edit-cur-flag">Flag (optional)</label><input id="edit-cur-flag" value={editFlag} onChange={(e) => setEditFlag(e.target.value.slice(0, 8))} placeholder="🏳️" maxLength={8} className={`${INPUT_CLS} text-center text-[28px] leading-none`} /></div>
            <div><label className={LABEL_CLS} htmlFor="edit-cur-decimals">Decimals</label><input id="edit-cur-decimals" type="number" min="0" max="3" step="1" value={editDecimals} onChange={(e) => setEditDecimals(e.target.value)} className={`${INPUT_CLS} text-center`} /></div>
          </div>
          <div className="rounded-xl bg-[var(--ah-surface-2)] border border-[var(--ah-border)] p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-3"><span className="text-[13px] text-ink-2">Active</span><button onClick={() => setEditActive(!editActive)} role="switch" aria-checked={editActive} className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${editActive ? 'bg-[var(--ah-success)]' : 'bg-[var(--ah-border-strong)]'}`}><span className={`block w-4 h-4 rounded-full bg-[var(--ah-surface)] shadow transition-transform ${editActive ? 'translate-x-4' : ''}`}></span></button></div>
            <div className="flex items-center justify-between gap-3"><span className="text-[13px] text-ink-2">Loan enabled</span><button onClick={() => setEditLoan(!editLoan)} role="switch" aria-checked={editLoan} className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${editLoan ? 'bg-[var(--ah-warning)]' : 'bg-[var(--ah-border-strong)]'}`}><span className={`block w-4 h-4 rounded-full bg-[var(--ah-surface)] shadow transition-transform ${editLoan ? 'translate-x-4' : ''}`}></span></button></div>
          </div>
          <button onClick={handleSaveEdit} disabled={savingEdit} className="w-full btn btn-primary">{savingEdit ? <Icon name="loader-circle" /> : <Icon name="check" />} Save</button>
        </div>
      </Popup>
    </SectionCard>
  );
}


function CurrencyToggles({ selected, onChange, disabled }) {
  const active = useMemo(() => getActiveCurrencies().map((c) => c.code), []);
  if (active.length === 0) return <div className="text-[13px] text-ink-3">No active currencies configured.</div>;
  const toggle = (code) => {
    if (disabled) return;
    const has = selected.includes(code);
    onChange(has ? selected.filter((x) => x !== code) : [...selected, code]);
  };
  return (
    <div className="flex flex-wrap gap-1.5 mt-1.5">
      {active.map((code) => {
        const on = selected.includes(code);
        return (
          <button key={code} type="button" onClick={() => toggle(code)} className={`px-2 py-1 rounded-md text-[12px] font-bold border transition-colors ${on ? 'bg-[var(--ah-brand-soft)] text-[var(--ah-brand)] border-[var(--ah-brand)]/20' : 'bg-[var(--ah-surface)] text-ink-3 border-[var(--ah-border)]'}`}>
            {code}
          </button>
        );
      })}
    </div>
  );
}

function AccountTypesManager({ currentUser, can, showAlert }) {
  const [types, setTypes] = useState(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [icon, setIcon] = useState('');
  const [applicable, setApplicable] = useState([]);
  const [addOpen, setAddOpen] = useState(false);
  const [addError, setAddError] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  const [editDraft, setEditDraft] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [pendingToggle, setPendingToggle] = useState('');
  const [loadError, setLoadError] = useState('');
  const toggleBusyRef = useRef(false);
  const toast = useToast();
  const confirm = useConfirm();

  const load = () => {
    setLoadError('');
    api.getAccountTypes(currentUser.username).then((res) => {
      if (res.status === 'ERROR') { setTypes([]); setLoadError(res.message || 'Failed to load account types.'); return; }
      if (res.status === 'SUCCESS') setTypes(res.accountTypes || []);
    }).catch(() => { setTypes([]); setLoadError('Failed to load account types.'); });
  };
  useEffect(() => { if (can('MANAGE_ACCOUNTS')) load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleAdd = (e) => {
    e.preventDefault();
    if (adding) return;
    setAddError('');
    const n = name.trim();
    const c = code.trim().toUpperCase();
    if (!n) { setAddError('Account type name is required.'); return; }
    if (c && !/^[A-Z0-9_]{2,20}$/.test(c)) { setAddError('Code must be 2-20 chars (A-Z, 0-9, _).'); return; }
    setAdding(true);
    api.addAccountType({ name: n, code: c, icon: icon.trim(), applicableCurrencies: applicable }, currentUser.username).then((res) => {
      if (res.status === 'SUCCESS') { setName(''); setCode(''); setIcon(''); setApplicable([]); setAddOpen(false); load(); showAlert(res.message, 'success'); }
      else setAddError(res.message || 'Failed to add account type.');
    }).catch(() => { setAddError('Network error. Please try again.'); showAlert('Network error. Please try again.', 'error'); })
      .finally(() => setAdding(false));
  };

  const handleDelete = async (t) => {
    const ok = await confirm({ message: `Delete account type "${t.Name}"? Existing accounts keep their saved type name.` });
    if (!ok) return;
    api.deleteAccountType(t.AccountTypeID, currentUser.username).then((res) => {
      showAlert(res.message, res.status === 'ERROR' ? 'error' : 'success');
      if (res.status === 'SUCCESS') load();
    }).catch(() => showAlert('Network error. Please try again.', 'error'));
  };

  const openEdit = (t) => { setEditing(t); setEditDraft({ name: t.Name || '', code: t.Code || '', icon: t.Icon || '', applicable: Array.isArray(t.ApplicableCurrencies) ? t.ApplicableCurrencies.slice() : [] }); };
  const handleSaveEdit = () => {
    if (!editing || !editDraft || savingEdit) return;
    const n = editDraft.name.trim();
    const c = (editDraft.code || '').trim().toUpperCase();
    if (!n) return toast.error('Account type name is required.');
    if (c && !/^[A-Z0-9_]{2,20}$/.test(c)) return toast.error('Code must be 2-20 chars (A-Z, 0-9, _).');
    setSavingEdit(true);
    api.updateAccountType(editing.AccountTypeID, { name: n, code: c, icon: (editDraft.icon || '').trim(), applicableCurrencies: editDraft.applicable || [] }, currentUser.username).then((res) => {
      showAlert(res.message, res.status === 'ERROR' ? 'error' : 'success');
      if (res.status === 'SUCCESS') { setEditing(null); setEditDraft(null); load(); }
    }).catch(() => showAlert('Network error. Please try again.', 'error')).finally(() => setSavingEdit(false));
  };

  const toggleStatus = (t) => {
    if (toggleBusyRef.current) return;
    toggleBusyRef.current = true;
    setPendingToggle(t.AccountTypeID);
    api.updateAccountType(t.AccountTypeID, { status: t.Status === 'Active' ? 'Inactive' : 'Active' }, currentUser.username).then((res) => {
      showAlert(res.message, res.status === 'ERROR' ? 'error' : 'success');
      if (res.status === 'SUCCESS') load();
    }).catch(() => showAlert('Network error. Please try again.', 'error')).finally(() => { toggleBusyRef.current = false; setPendingToggle(''); });
  };

  if (!can('MANAGE_ACCOUNTS')) return null;
  return (
    <SectionCard icon="layers" tone="brand" title="Account Types" subtitle="Configure which account types are available in wallets" count={types ? types.length : undefined}>
      <button type="button" onClick={() => { setAddError(''); setAddOpen(true); }} className="btn btn-secondary btn-sm w-full"><Icon name="plus" /> Add account type</button>
      <Popup open={addOpen} onClose={() => { if (!adding) setAddOpen(false); }} title="Add account type" maxWidth="max-w-sm">
        <form onSubmit={handleAdd} className="space-y-3">
          <div><label className={LABEL_CLS} htmlFor="at-name">Name</label><input id="at-name" autoFocus value={name} onChange={(e) => { setName(e.target.value); if (addError) setAddError(''); }} placeholder="e.g. Mobile Wallet" className={INPUT_CLS} /></div>
          <div className="grid grid-cols-2 gap-2">
            <div><label className={LABEL_CLS} htmlFor="at-code">Code</label><input id="at-code" value={code} onChange={(e) => { setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 20)); if (addError) setAddError(''); }} placeholder="WALLET" className={`${INPUT_CLS} uppercase`} /></div>
            <div><label className={LABEL_CLS} htmlFor="at-icon">Icon</label><input id="at-icon" value={icon} onChange={(e) => setIcon(e.target.value.slice(0, 40))} placeholder="wallet" className={INPUT_CLS} /></div>
          </div>
          <div><span className={LABEL_CLS}>Applicable currencies (empty = all)</span><CurrencyToggles selected={applicable} onChange={setApplicable} disabled={adding} /></div>
          {addError ? <div className="err"><Icon name="circle-alert" />{addError}</div> : null}
          <div className="grid grid-cols-2 gap-2"><button type="button" className="btn btn-secondary" disabled={adding} onClick={() => setAddOpen(false)}>Cancel</button><button type="submit" className="btn btn-primary" disabled={adding}>{adding ? <Icon name="loader-circle" /> : <Icon name="plus" />} Add</button></div>
        </form>
      </Popup>
      {types === null && <InlineLoading />}
      {loadError && <ErrorState text={loadError} onRetry={load} />}
      {!loadError && types && (types.length === 0 ? <InlineEmptyState icon="layers">No account types configured.</InlineEmptyState> : (
        <ul className="rounded-xl border border-[var(--ah-border)] overflow-hidden divide-y divide-[var(--ah-border)]">
          {types.map((t) => {
            const active = t.Status === 'Active';
            return (
              <li key={t.AccountTypeID} className="flex items-center gap-2 px-3 py-1.5 bg-[var(--ah-surface)]">
                <span className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${active ? 'bg-[var(--ah-brand-soft)] text-[var(--ah-brand)]' : 'bg-[var(--ah-surface-3)] text-ink-3'}`}><Icon name={t.Icon || 'wallet'} className="text-[13px]" /></span>
                <div className="min-w-0 flex-1"><div className="text-xs font-bold text-ink truncate">{t.Name}</div><div className="text-[12px] text-ink-3 truncate">{t.Code}{(t.ApplicableCurrencies || []).length ? ` • ${t.ApplicableCurrencies.join(', ')}` : ' • all currencies'}</div></div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button type="button" disabled={pendingToggle === t.AccountTypeID} aria-pressed={active} onClick={() => toggleStatus(t)} className={`inline-flex items-center justify-center min-w-[46px] text-[12px] font-bold px-1.5 py-0.5 rounded-md transition-colors cursor-pointer disabled:cursor-wait disabled:opacity-60 ${active ? 'bg-[var(--ah-success-soft)] text-[var(--ah-success)]' : 'bg-[var(--ah-surface-3)] text-ink-3'}`}>{pendingToggle === t.AccountTypeID ? <Icon name="loader-circle" className="text-[12px]" /> : (active ? 'Active' : 'Inactive')}</button>
                  <button onClick={() => openEdit(t)} aria-label={`Edit ${t.Name}`} className="w-6 h-6 rounded-lg text-ink-3 hover:text-[var(--ah-info)] hover:bg-[var(--ah-info-soft)] transition-colors flex items-center justify-center"><Icon name="pencil" className="text-[12px]" /></button>
                  <button onClick={() => handleDelete(t)} aria-label={`Delete ${t.Name}`} className="w-6 h-6 rounded-lg text-ink-3 hover:text-[var(--ah-danger)] hover:bg-[var(--ah-danger-soft)] transition-colors flex items-center justify-center"><Icon name="trash-2" className="text-[12px]" /></button>
                </div>
              </li>
            );
          })}
        </ul>
      ))}
      <Popup open={editing !== null} onClose={() => { if (!savingEdit) { setEditing(null); setEditDraft(null); } }} title={editing ? `Edit ${editing.Name}` : ''} maxWidth="max-w-sm">
        {editDraft && (
          <div className="space-y-3">
            <div><label className={LABEL_CLS}>Name</label><input value={editDraft.name} onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })} className={INPUT_CLS} /></div>
            <div className="grid grid-cols-2 gap-2">
              <div><label className={LABEL_CLS}>Code</label><input value={editDraft.code} onChange={(e) => setEditDraft({ ...editDraft, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 20) })} className={`${INPUT_CLS} uppercase`} /></div>
              <div><label className={LABEL_CLS}>Icon</label><input value={editDraft.icon} onChange={(e) => setEditDraft({ ...editDraft, icon: e.target.value.slice(0, 40) })} className={INPUT_CLS} /></div>
            </div>
            <div><span className={LABEL_CLS}>Applicable currencies (empty = all)</span><CurrencyToggles selected={editDraft.applicable || []} onChange={(v) => setEditDraft({ ...editDraft, applicable: v })} disabled={savingEdit} /></div>
            <button onClick={handleSaveEdit} disabled={savingEdit} className="btn btn-primary w-full">{savingEdit ? <Icon name="loader-circle" /> : <Icon name="check" />} Save</button>
          </div>
        )}
      </Popup>
    </SectionCard>
  );
}


function FinancialAccountsManager({ currentUser, can, showAlert, wallets }) {
  const [selectedWalletId, setSelectedWalletId] = useState('');
  const [accounts, setAccounts] = useState(null);
  const [types, setTypes] = useState([]);
  const [typeId, setTypeId] = useState('');
  const [name, setName] = useState('');
  const [opening, setOpening] = useState('');
  const [adding, setAdding] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [addError, setAddError] = useState('');
  const [editing, setEditing] = useState(null);
  const [editDraft, setEditDraft] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [pendingToggle, setPendingToggle] = useState('');
  const toggleBusyRef = useRef(false);
  const toast = useToast();
  const confirm = useConfirm();

  const walletList = (wallets || []).filter((w) => w && w.Status !== 'Deleted' && w.Status !== 'Archived');
  const selectedWallet = walletList.find((w) => String(w.WalletID) === String(selectedWalletId)) || null;
  const canAdd = !!selectedWallet && can('ADD_WALLET');
  const canEdit = !!selectedWallet && can('EDIT_WALLET');
  const canDelete = !!selectedWallet && can('MANAGE_WALLET_STATUS');

  const [loadError, setLoadError] = useState('');
  const loadTypes = () => {
    api.getAccountTypes(currentUser.username).then((res) => {
      if (res.status === 'SUCCESS') setTypes((res.accountTypes || []).filter((t) => t.Status === 'Active'));
      else showAlert(res.message || 'Failed to load account types.', 'error');
    }).catch(() => showAlert('Failed to load account types.', 'error'));
  };
  const load = (wid) => {
    if (!wid) { setAccounts([]); return; }
    setAccounts(null);
    setLoadError('');
    api.getFinancialAccounts(currentUser.username, wid).then((res) => {
      if (res.status === 'ERROR') { setLoadError(res.message || 'Failed to load accounts.'); setAccounts([]); return; }
      if (res.status === 'SUCCESS') setAccounts(res.accounts || []);
    }).catch(() => { setLoadError('Failed to load accounts.'); setAccounts([]); });
  };

  useEffect(() => { if (can('ADD_WALLET') || can('EDIT_WALLET') || can('MANAGE_WALLET_STATUS')) loadTypes(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!selectedWalletId && walletList.length) setSelectedWalletId(String(walletList[0].WalletID)); }, [walletList, selectedWalletId]);
  useEffect(() => { if (selectedWalletId) load(selectedWalletId); }, [selectedWalletId]); // eslint-disable-line react-hooks/exhaustive-deps

  const eligibleTypes = useMemo(() => {
    const cur = String(selectedWallet?.Currency || '').toUpperCase();
    return (types || []).filter((t) => {
      const list = Array.isArray(t.ApplicableCurrencies) ? t.ApplicableCurrencies.map((x) => String(x).toUpperCase()) : [];
      return !cur || list.length === 0 || list.includes(cur);
    });
  }, [types, selectedWallet?.Currency]);

  useEffect(() => {
    if (eligibleTypes.length && !eligibleTypes.some((t) => t.AccountTypeID === typeId)) setTypeId(eligibleTypes[0].AccountTypeID);
  }, [eligibleTypes, typeId]);

  const refreshBoth = () => { load(selectedWalletId); loadAccounts(currentUser.username, [selectedWalletId]); };

  const handleAdd = (e) => {
    e.preventDefault();
    if (adding) return;
    setAddError('');
    if (!selectedWalletId) { setAddError('Please select a wallet.'); return; }
    if (!typeId) { setAddError('Please select an account type.'); return; }
    const accountName = name.trim();
    if (!accountName || accountName.length > 60) { setAddError('Account name is required (max 60 chars).'); return; }
    if (parseOpeningBalanceCents(opening, currencyDecimals(selectedWallet?.Currency)) === null) { setAddError('Opening balance must be a valid non-negative number.'); return; }
    setAdding(true);
    api.addFinancialAccount({ walletId: selectedWalletId, accountTypeId: typeId, name: accountName, openingBalance: opening.trim() || '0' }, currentUser.username).then((res) => {
      if (res.status === 'SUCCESS') { setName(''); setOpening(''); setAddOpen(false); refreshBoth(); showAlert(res.message, 'success'); }
      else setAddError(res.message || 'Failed to add account.');
    }).catch(() => { setAddError('Network error. Please try again.'); showAlert('Network error. Please try again.', 'error'); })
      .finally(() => setAdding(false));
  };

  const handleSaveEdit = () => {
    if (!editing || !editDraft || savingEdit) return;
    const accountName = editDraft.name.trim();
    if (!accountName) return toast.error('Account name is required.');
    setSavingEdit(true);
    api.updateFinancialAccount(editing.AccountID, { walletId: selectedWalletId, name: accountName, status: editDraft.status }, currentUser.username).then((res) => {
      showAlert(res.message, res.status === 'ERROR' ? 'error' : 'success');
      if (res.status === 'SUCCESS') { setEditing(null); setEditDraft(null); refreshBoth(); }
    }).catch(() => showAlert('Network error. Please try again.', 'error')).finally(() => setSavingEdit(false));
  };

  const handleDelete = async (a) => {
    const ok = await confirm({ message: `Delete account "${a.Name}"? Existing transactions/loans remain unchanged.` });
    if (!ok) return;
    api.deleteFinancialAccount(a.AccountID, { walletId: selectedWalletId }, currentUser.username).then((res) => {
      showAlert(res.message, res.status === 'ERROR' ? 'error' : 'success');
      if (res.status === 'SUCCESS') refreshBoth();
    }).catch(() => showAlert('Network error. Please try again.', 'error'));
  };

  const toggleStatus = (a) => {
    if (toggleBusyRef.current) return;
    toggleBusyRef.current = true;
    setPendingToggle(a.AccountID);
    api.updateFinancialAccount(a.AccountID, { walletId: selectedWalletId, status: a.Status === 'Active' ? 'Inactive' : 'Active' }, currentUser.username).then((res) => {
      showAlert(res.message, res.status === 'ERROR' ? 'error' : 'success');
      if (res.status === 'SUCCESS') refreshBoth();
    }).catch(() => showAlert('Network error. Please try again.', 'error')).finally(() => { toggleBusyRef.current = false; setPendingToggle(''); });
  };

  if (!can('ADD_WALLET') && !can('EDIT_WALLET') && !can('MANAGE_WALLET_STATUS')) return null;
  return (
    <SectionCard icon="landmark" tone="info" title="Wallet Accounts" subtitle="Accounts in each wallet" count={accounts ? accounts.length : undefined}>
      <div>
        <label className={LABEL_CLS} htmlFor="wallet">Wallet</label>
        {walletList.length === 0 ? <div className="text-[13px] text-ink-3 py-1">No wallets available.</div> : (
          <Select value={selectedWalletId} onChange={setSelectedWalletId}>
            <option value="">Select wallet</option>
            {walletList.map((w) => <option key={w.WalletID} value={String(w.WalletID)}>{w.WalletName} ({w.Currency})</option>)}
          </Select>
        )}
      </div>

      {canAdd && walletList.length > 0 && (
        <>
          <button type="button" onClick={() => { setAddError(''); setAddOpen(true); }} className="btn btn-secondary btn-sm w-full"><Icon name="plus" /> Add account</button>
          <Popup open={addOpen} onClose={() => { if (!adding) setAddOpen(false); }} title="Add account" maxWidth="max-w-sm">
            <form onSubmit={handleAdd} className="space-y-3">
              <div><label className={LABEL_CLS}>Account type</label><Select value={typeId} onChange={setTypeId} disabled={!selectedWalletId}><option value="">{selectedWalletId ? 'Select type' : 'Select a wallet first'}</option>{eligibleTypes.map((t) => <option key={t.AccountTypeID} value={t.AccountTypeID}>{t.Name}</option>)}</Select></div>
              <div><label className={LABEL_CLS} htmlFor="fa-name">Name</label><input id="fa-name" value={name} onChange={(e) => { setName(e.target.value); if (addError) setAddError(''); }} placeholder="e.g. Islami Bank" className={INPUT_CLS} /></div>
              <div><label className={LABEL_CLS} htmlFor="fa-open">Opening balance</label><input id="fa-open" type="number" step={amountInputProps(selectedWallet?.Currency).step} min="0" inputMode="decimal" value={opening} onChange={(e) => { setOpening(e.target.value); if (addError) setAddError(''); }} placeholder="0.00" className={INPUT_CLS} /></div>
              {addError ? <div className="err"><Icon name="circle-alert" />{addError}</div> : null}
              <div className="grid grid-cols-2 gap-2"><button type="button" className="btn btn-secondary" disabled={adding} onClick={() => setAddOpen(false)}>Cancel</button><button type="submit" className="btn btn-primary" disabled={adding}>{adding ? <Icon name="loader-circle" /> : <Icon name="plus" />} Add</button></div>
            </form>
          </Popup>
        </>
      )}

      {accounts === null && <InlineLoading />}
      {loadError && <ErrorState text={loadError} onRetry={() => load(selectedWalletId)} />}
      {!loadError && accounts && (accounts.length === 0 ? <InlineEmptyState icon="landmark">No accounts in this wallet.</InlineEmptyState> : (
        <ul className="rounded-xl border border-[var(--ah-border)] overflow-hidden divide-y divide-[var(--ah-border)]">
          {accounts.map((a) => {
            const active = a.Status === 'Active';
            return (
              <li key={a.AccountID} className="flex items-center gap-2 px-3 py-1.5 bg-[var(--ah-surface)]">
                <span className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${active ? 'bg-[var(--ah-info-soft)] text-[var(--ah-info)]' : 'bg-[var(--ah-surface-3)] text-ink-3'}`}><Icon name={a.Icon || 'landmark'} className="text-[13px]" /></span>
                <div className="min-w-0 flex-1"><div className="text-xs font-bold text-ink truncate">{a.Name}</div><div className="text-[12px] text-ink-3 truncate">{a.AccountTypeName || a.AccountTypeID}{a.OpeningBalance ? ` • opening ${formatMoney(a.OpeningBalance, a.Currency || selectedWallet?.Currency || '')}` : ''}</div></div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {canEdit && <button type="button" disabled={pendingToggle === a.AccountID} aria-pressed={active} onClick={() => toggleStatus(a)} className={`inline-flex items-center justify-center min-w-[46px] text-[12px] font-bold px-1.5 py-0.5 rounded-md transition-colors cursor-pointer disabled:cursor-wait disabled:opacity-60 ${active ? 'bg-[var(--ah-success-soft)] text-[var(--ah-success)]' : 'bg-[var(--ah-surface-3)] text-ink-3'}`}>{pendingToggle === a.AccountID ? <Icon name="loader-circle" className="text-[12px]" /> : (active ? 'Active' : 'Inactive')}</button>}
                  {canEdit && <button onClick={() => { setEditing(a); setEditDraft({ name: a.Name || '', status: a.Status || 'Active' }); }} aria-label={`Edit ${a.Name}`} className="w-6 h-6 rounded-lg text-ink-3 hover:text-[var(--ah-info)] hover:bg-[var(--ah-info-soft)] transition-colors flex items-center justify-center"><Icon name="pencil" className="text-[12px]" /></button>}
                  {canDelete && <button onClick={() => handleDelete(a)} aria-label={`Delete ${a.Name}`} className="w-6 h-6 rounded-lg text-ink-3 hover:text-[var(--ah-danger)] hover:bg-[var(--ah-danger-soft)] transition-colors flex items-center justify-center"><Icon name="trash-2" className="text-[12px]" /></button>}
                </div>
              </li>
            );
          })}
        </ul>
      ))}

      <Popup open={editing !== null} onClose={() => { if (!savingEdit) { setEditing(null); setEditDraft(null); } }} title={editing ? `Edit ${editing.Name}` : ''} maxWidth="max-w-xs">
        {editDraft && (
          <div className="space-y-3">
            <div><label className={LABEL_CLS}>Name</label><input value={editDraft.name} onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })} className={INPUT_CLS} /></div>
            <div className="rounded-xl bg-[var(--ah-surface-2)] border border-[var(--ah-border)] px-3 py-2.5 flex items-center justify-between gap-3"><span className="text-[13px] text-ink-2">Active</span><button onClick={() => setEditDraft({ ...editDraft, status: editDraft.status === 'Active' ? 'Inactive' : 'Active' })} role="switch" aria-checked={editDraft.status === 'Active'} className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${editDraft.status === 'Active' ? 'bg-[var(--ah-success)]' : 'bg-[var(--ah-border-strong)]'}`}><span className={`block w-4 h-4 rounded-full bg-[var(--ah-surface)] shadow transition-transform ${editDraft.status === 'Active' ? 'translate-x-4' : ''}`}></span></button></div>
            <div className="text-[12px] text-ink-3">Opening balance is fixed at creation; edit name/status only.</div>
            <button onClick={handleSaveEdit} disabled={savingEdit} className="btn btn-primary w-full">{savingEdit ? <Icon name="loader-circle" /> : <Icon name="check" />} Save</button>
          </div>
        )}
      </Popup>
    </SectionCard>
  );
}

export default function SettingsView({ showAlert, currentUser, can, wallets }) {
  const hasAnyManager = can('MANAGE_CATEGORIES') || can('MANAGE_CURRENCIES') ||
    can('MANAGE_ACCOUNTS') || can('ADD_WALLET') || can('EDIT_WALLET') ||
    can('MANAGE_WALLET_STATUS');
  return (
    <div className="space-y-3">
      <CategoriesManager currentUser={currentUser} can={can} showAlert={showAlert} />
      <CurrenciesManager currentUser={currentUser} can={can} showAlert={showAlert} />
      <AccountTypesManager currentUser={currentUser} can={can} showAlert={showAlert} />
      <FinancialAccountsManager currentUser={currentUser} can={can} showAlert={showAlert} wallets={wallets} />
      {!hasAnyManager && (
        <div className="card">
          <EmptyState
            icon="settings"
            title="No settings available for your role"
            text={can('BACKUP_RESTORE')
              ? 'You can use Backup & Restore from the menu. Category, currency and account settings need additional permissions from an Admin.'
              : 'Category, currency and account settings need additional permissions from an Admin.'}
          />
        </div>
      )}
    </div>
  );
}
