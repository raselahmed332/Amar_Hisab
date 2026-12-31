import { Icon } from "../ui/Icon.jsx";
import { useEffect, useState } from "react";
import Select from "./Select.jsx";
import AccountSelect from "./AccountSelect.jsx";
import { useToast } from "./Toast.jsx";
import { FormHeader, AmountField, AppDateField } from "../ui/index.jsx";
import { todayStr } from "../utils/dates.js";
import { createClientId } from "../utils/ids.js";
import { buildTransactionEntryPayload } from "../utils/transactionEntry.js";

// Income and expense entry are the same form with different copy, colour and
// one extra "where" field on the expense side. The two used to be separate
// components that had to be kept in sync by hand; this config keeps the real
// differences visible in one place.
//
// wrapper/form spacing differs between the two on purpose: the expense sheet is
// deliberately a little tighter, and preserving that keeps the design unchanged.
const VARIANTS = {
  income: {
    title: "Income (আয় যোগ করুন)",
    icon: "arrow-down",
    tone: "success",
    categoryType: "Income",
    categoryLabel: "Income Source (কোথা থেকে এসেছে)",
    descriptionPlaceholder: "যেমন: May Salary",
    buttonClass: "btn btn-primary btn-block mt-2",
    buttonLabel: "Save Income",
    wrapperClass: "space-y-4",
    formClass: "space-y-3.5",
    hasVendor: false,
  },
  expense: {
    title: "Expense (খরচ যোগ করুন)",
    icon: "arrow-up",
    tone: "danger",
    categoryType: "Expense",
    categoryLabel: "Category (খরচের ধরন)",
    descriptionPlaceholder: "যেমন: Lunch",
    buttonClass: "btn btn-danger btn-block mt-2",
    buttonLabel: "Save Expense",
    wrapperClass: "space-y-3",
    formClass: "space-y-3",
    hasVendor: true,
  },
};

export default function TransactionEntryForm({
  variant = "income",
  wallets = [],
  categories = [],
  categoriesLoading = false,
  onSave,
  onCancel,
  embedded,
}) {
  const meta = VARIANTS[variant];
  // V2: categories come only from the database registry. Filter by type and
  // active status; never invent fallback business categories when the list is
  // empty or still loading.
  const listedCategories = (Array.isArray(categories) ? categories : [])
    .filter((c) => c && c.Type === meta.categoryType && String(c.Status || "Active") !== "Inactive");
  const categoryNames = listedCategories.map((c) => c.Name);

  const [walletId, setWalletId] = useState("");
  const [account, setAccount] = useState("");
  const [category, setCategory] = useState(listedCategories[0]?.Name || "");
  const [whereVendor, setWhereVendor] = useState("");
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayStr());
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const toast = useToast();
  // Stable per-form-instance ID: if the same click is retried (double-click,
  // flaky network), the backend recognizes it and won't create a duplicate.
  const [clientId] = useState(() => createClientId());

  // Keep the selected category synchronized with the loaded registry (including
  // async category loads, wallet switches and variant changes). A stale ID/name
  // can never survive a category list refresh.
  useEffect(() => {
    setCategory((current) => (categoryNames.includes(current) ? current : (categoryNames[0] || "")));
  }, [categoryNames.join("\u0000")]);

  const selectedWallet = wallets.find((w) => w.WalletID === walletId);

  const changeWallet = (id) => {
    setWalletId(id);
    setAccount("");
    setAmount("");
    setCategory(categoryNames[0] || "");
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (submitting) return;
    if (!walletId) return toast.error("একটি Wallet নির্বাচন করুন!");
    if (!account) return toast.error("একটি Account নির্বাচন করুন!");
    if (categoriesLoading) return toast.error("ক্যাটাগরি লোড হচ্ছে — একটু অপেক্ষা করুন!");
    if (!listedCategories.length) {
      return toast.error("কোনো ক্যাটাগরি সেট করা নেই — Settings থেকে ক্যাটাগরি যোগ করুন!");
    }
    if (!categoryNames.includes(category)) {
      return toast.error("একটি বৈধ ক্যাটাগরি নির্বাচন করুন!");
    }
    if (!amount || amount <= 0) return toast.error("সঠিক পরিমাণ লিখুন!");
    setSubmitting(true);
    const payload = buildTransactionEntryPayload(variant, {
      walletId,
      currency: selectedWallet?.Currency,
      account,
      category,
      whereVendor,
      description,
      amount,
      date,
      note,
      clientId,
    });
    // Disabled for exactly as long as the real request takes — no artificial
    // wait. The error itself is already shown via showAlert inside onSave; here
    // we only need to know when to re-enable the button.
    onSave(payload).catch(() => {}).finally(() => setSubmitting(false));
  };

  return (
    <div className={embedded ? meta.wrapperClass : "card p-4 space-y-4"}>
      {!embedded && (
        <FormHeader
          title={meta.title}
          icon={meta.icon}
          tone={meta.tone}
          onCancel={onCancel}
        />
      )}

      <form onSubmit={handleSubmit} className={meta.formClass}>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="label">Wallet (কোন হিসাবে)</label>
            <Select value={walletId} onChange={changeWallet} required>
              <option value="">Select wallet</option>
              {wallets.map((w) => (
                <option key={w.WalletID} value={w.WalletID}>
                  {w.WalletName} ({w.Currency})
                </option>
              ))}
            </Select>
          </div>

          <div>
            <label className="label">Account (অ্যাকাউন্ট)</label>
            <AccountSelect walletId={walletId} value={account} onChange={setAccount} />
          </div>
        </div>

        <div>
          <label className="label">{meta.categoryLabel}</label>
          <Select value={category} onChange={setCategory} required={listedCategories.length > 0}>
            {listedCategories.length > 0 ? (
              listedCategories.map((c) => (
                <option key={c.CategoryID} value={c.Name}>{c.Name}</option>
              ))
            ) : (
              <option value="" disabled>
                {categoriesLoading
                  ? "ক্যাটাগরি লোড হচ্ছে..."
                  : "কোনো ক্যাটাগরি নেই — Settings থেকে যোগ করুন"}
              </option>
            )}
          </Select>
        </div>

        <div>
          <label className="label">Amount</label>
          <AmountField
            value={amount}
            onChange={setAmount}
            currency={selectedWallet?.Currency}
            tone={meta.tone}
          />
        </div>

        {meta.hasVendor && (
          <div>
            <label className="label">Where (কোথায় খরচ হয়েছে)</label>
            <input
              type="text"
              value={whereVendor}
              onChange={(e) => setWhereVendor(e.target.value)}
              placeholder="যেমন: Restaurant, Supermarket"
              className="input"
            />
          </div>
        )}

        <div>
          <label className="label">Description (বিবরণ)</label>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={meta.descriptionPlaceholder}
            className="input"
          />
        </div>

        <div>
          <AppDateField label="Date" value={date} onChange={setDate} />
        </div>

        <div>
          <label className="label">Note (নোট)</label>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="নোট লিখুন..."
            rows="2"
            className="textarea"
          ></textarea>
        </div>

        <button type="submit" disabled={submitting} className={meta.buttonClass}>
          <Icon name={submitting ? "loader-circle" : "save"} />{" "}
          {submitting ? "Saving..." : meta.buttonLabel}
        </button>
      </form>
    </div>
  );
}
