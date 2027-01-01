import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => readFileSync(join(root, ...parts), "utf8");
const formSrc = read("src", "components", "TransactionEntryForm.jsx");
const accountSrc = read("src", "components", "AccountSelect.jsx");
const cardSrc = read("src", "components", "TransactionCard.jsx");

// Old UI entry form: wallet dropdown -> account dropdown -> category ->
// amount, old labels/order. No account cards, chips, remembered prefs,
// amount-first autofocus, or locked selected wallet.
test("old UI: entry form dropdowns and field order restored", () => {
  const order = [
    "Wallet (কোন হিসাবে)",
    "Account (অ্যাকাউন্ট)",
    "{meta.categoryLabel}",
    'label="Amount"',
    "Description (বিবরণ)",
    'label="Date"',
    "Note (নোট)",
  ].map((s) => formSrc.indexOf(s));
  assert.ok(order.every((i) => i >= 0), JSON.stringify(order));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(formSrc, /<WalletSelect wallets=\{wallets\} value=\{walletId\} onChange=\{changeWallet\}/);
  assert.match(formSrc, /<AccountSelect walletId=\{walletId\} value=\{account\} onChange=\{setAccount\} \/>/);
  assert.match(formSrc, /Save Income/);
  assert.match(formSrc, /Save Expense/);
  assert.doesNotMatch(formSrc, /variant="cards"|categoryIcon|readEntryPrefs|selectedWalletId|onVariantChange|walletSummaries/);
});

test("old UI: AccountSelect is dropdown-only again", () => {
  assert.doesNotMatch(accountSrc, /variant|radiogroup|balances/);
  assert.match(accountSrc, /<Select/);
});

test("old UI: transaction card original labels", () => {
  assert.match(cardSrc, /title="Transaction Details"/);
  assert.match(cardSrc, /Balance: \{/);
});

// V4 safety: validation, payload and precision wiring unchanged.
test("V4 safety: entry validation and payload identical", () => {
  assert.match(formSrc, /if \(!walletId\) return toast\.error/);
  assert.match(formSrc, /if \(!account\) return toast\.error/);
  assert.match(formSrc, /if \(isMissingOrNonPositiveAmount\(amount\)\) return toast\.error\(AMOUNT_TOAST_MESSAGE\)/);
  assert.match(formSrc, /buildTransactionEntryPayload\(variant, \{/);
  for (const field of ["walletId,", "currency: selectedWallet?.Currency,", "account,", "category,", "whereVendor,", "description,", "amount,", "date,", "note,", "clientId,"]) {
    assert.ok(formSrc.includes(field), field);
  }
  assert.match(formSrc, /const \[clientId\] = useState\(\(\) => createClientId\(\)\)/);
});

test("V4 safety: precision amount step/placeholder via AmountField currency", () => {
  assert.match(formSrc, /<AmountField[\s\S]*?currency=\{selectedWallet\?\.Currency\}/);
  const uiSrc = read("src", "ui", "index.jsx");
  assert.match(uiSrc, /amountInputProps\(currency\)/);
  assert.match(uiSrc, /step=\{amountProps\.step\}/);
  assert.match(uiSrc, /placeholder=\{placeholder \?\? amountProps\.placeholder\}/);
});

test("V4 safety: no hardcoded flag map in entry form", () => {
  assert.doesNotMatch(formSrc, /CURRENCY_FLAGS|SAR:\s*"/);
});
