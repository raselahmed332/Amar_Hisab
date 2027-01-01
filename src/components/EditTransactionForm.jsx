import { Icon } from "../ui/Icon.jsx";
import { useState } from "react";
import Select from "./Select.jsx";
import AccountSelect from "./AccountSelect.jsx";
import Popup from "./Popup.jsx";
import { useToast } from "./Toast.jsx";
import { AmountInput, AppDateField, SubmitButton, Input, Textarea } from "../ui/index.jsx";
import { AMOUNT_TOAST_MESSAGE, isMissingOrNonPositiveAmount } from "../utils/validation.js";

export default function EditTransactionForm({ transaction, onSave, onCancel }) {
  const [submitting, setSubmitting] = useState(false);
  const toast = useToast();
  const [form, setForm] = useState(transaction ? {
    date: transaction.Date, type: transaction.Type, currency: transaction.Currency, account: transaction.Account,
    sourceCategory: transaction.SourceCategory || 'Other', whereVendor: transaction.WhereVendor || '',
    description: transaction.Description || '', amount: transaction.Amount, note: transaction.Note || '',
  } : {});

  if (!transaction) return (
    <Popup open title="Edit Transaction" onClose={onCancel}>
      <div className="text-center text-ink-3 text-sm py-4">লেনদেন পাওয়া যায়নি।</div>
    </Popup>
  );

  const change = (key, value) => setForm({ ...form, [key]: value });

  const handleSubmit = (e) => {
    e.preventDefault();
    if (submitting) return;
    if (!form.account) return toast.error('একটি Account নির্বাচন করুন!');
    if (isMissingOrNonPositiveAmount(form.amount)) return toast.error(AMOUNT_TOAST_MESSAGE);
    setSubmitting(true);
    onSave({ id: transaction.ID, walletId: transaction.WalletID, ...form })
      .catch(() => {})
      .finally(() => setSubmitting(false));
  };

  return (
    <Popup open title="Edit Transaction" onClose={submitting ? undefined : onCancel}>
      <div className="card-inset px-3 py-2 text-xs text-ink-2 flex items-center gap-2">
        <Icon name="vault" /> Wallet: <span className="font-semibold text-ink">{transaction.WalletName || transaction.WalletID}</span>
      </div>
      <form onSubmit={handleSubmit} className="space-y-3">
        <AppDateField value={form.date || ''} onChange={(value) => change('date', value)} />
        <div className="grid grid-cols-2 gap-2"><Select value={form.type || 'Expense'} onChange={change.bind(null, 'type')}><option>Income</option><option>Expense</option></Select><input value={form.currency || ''} readOnly className="border border-[var(--ah-border)] bg-[var(--ah-surface-2)] rounded-xl px-3 py-2 text-sm text-ink-3" /></div>
        <AccountSelect walletId={transaction.WalletID} value={form.account || ''} onChange={change.bind(null, 'account')} />
        <Input value={form.sourceCategory || ''} onChange={(e) => change('sourceCategory', e.target.value)} placeholder="Category / Source" required />
        <Input value={form.whereVendor || ''} onChange={(e) => change('whereVendor', e.target.value)} placeholder="Where / Vendor" />
        <Input value={form.description || ''} onChange={(e) => change('description', e.target.value)} placeholder="Description" />
        <AmountInput currency={form.currency} value={form.amount || ''} onChange={(e) => change('amount', e.target.value)} required />
        <Textarea value={form.note || ''} onChange={(e) => change('note', e.target.value)} placeholder="Note" rows="2" />
        <SubmitButton busy={submitting} busyLabel="Updating..." disabled={submitting}>Update Transaction</SubmitButton>
      </form>
    </Popup>
  );
}