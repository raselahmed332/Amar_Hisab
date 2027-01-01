import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// utils/currency.js imports api.js, which reads localStorage at module scope.
if (typeof globalThis.localStorage === "undefined") {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => readFileSync(join(root, ...parts), "utf8");

const { api } = await import("../src/api.js");
const currency = await import("../src/utils/currency.js");
const { walletFlag } = await import("../src/utils/currencyPresentation.js");
const { moneyStep, moneyPlaceholder } = await import("../src/utils/money.js");
const { isAdminUser, canRestoreMaster, buildRestoreBackup } = await import(
  "../src/utils/backupRestore.js"
);

// --- 3) amount input precision ----------------------------------------------

test("moneyStep/moneyPlaceholder pair per precision 0/2/3", () => {
  assert.equal(moneyStep(0), "1");
  assert.equal(moneyPlaceholder(0), "0");
  assert.equal(moneyStep(2), "0.01");
  assert.equal(moneyPlaceholder(2), "0.00");
  assert.equal(moneyStep(3), "0.001");
  assert.equal(moneyPlaceholder(3), "0.000");
  // Invalid precision keeps the historical 2dp.
  assert.equal(moneyPlaceholder(1), "0.00");
  assert.equal(moneyPlaceholder(undefined), "0.00");
});

test("amountInputProps: no currency yet -> step any, placeholder 0.00", () => {
  assert.deepEqual(currency.amountInputProps(""), { step: "any", placeholder: "0.00" });
  assert.deepEqual(currency.amountInputProps(null), { step: "any", placeholder: "0.00" });
  assert.deepEqual(currency.amountInputProps(undefined), { step: "any", placeholder: "0.00" });
});

// --- 2) registry flag/icon pass-through --------------------------------------
// One stubbed backend load drives both the flag and the precision tests:
// JPY 0dp with a flag, BDT 2dp with an icon, KWD 3dp with neither.

async function loadStubCurrencies() {
  const original = api.getCurrencies;
  api.getCurrencies = async () => ({
    status: "SUCCESS",
    currencies: [
      { code: "JPY", symbol: "¥", decimals: 0, loanEnabled: false, status: "Active", flag: "🇯🇵" },
      { code: "BDT", symbol: "৳", decimals: 2, loanEnabled: true, status: "Active", icon: "🇧🇩" },
      { code: "KWD", symbol: "KD", decimals: 3, loanEnabled: false, status: "Active" },
    ],
  });
  try {
    await currency.loadCurrencies("admin");
  } finally {
    api.getCurrencies = original;
  }
}

test("registry passes backend flag/icon through to walletFlag", async () => {
  await loadStubCurrencies();

  assert.equal(currency.getCurrency("JPY").flag, "🇯🇵");
  assert.equal(currency.getCurrency("JPY").icon, null);
  assert.equal(currency.getCurrency("BDT").icon, "🇧🇩");
  assert.equal(currency.getCurrency("KWD").flag, null);

  assert.equal(currency.currencyFlag("JPY"), "🇯🇵");
  assert.equal(currency.currencyFlag("BDT"), "🇧🇩");
  assert.equal(currency.currencyFlag("KWD"), null);
  assert.equal(currency.currencyFlag("ZZZ"), null);

  // The exact lookup WalletCard uses.
  assert.equal(walletFlag("JPY"), "🇯🇵");
  assert.equal(walletFlag("BDT"), "🇧🇩");
  assert.equal(walletFlag("KWD"), "KD", "no flag configured -> symbol");
  assert.equal(walletFlag("ZZZ"), "ZZZ", "unknown -> bare code");
});

test("normalizeCurrencyMeta trims and rejects blank/non-string flag/icon", () => {
  const meta = currency.normalizeCurrencyMeta({
    code: "usd", symbol: "$", decimals: 2, flag: "  🇺🇸 ", Icon: "ignored-casing-loses",
  });
  assert.equal(meta.code, "USD");
  assert.equal(meta.flag, "🇺🇸");
  assert.equal(meta.icon, "ignored-casing-loses");

  const blank = currency.normalizeCurrencyMeta({ code: "EUR", symbol: "€", flag: "   ", icon: 42 });
  assert.equal(blank.flag, null);
  assert.equal(blank.icon, null);
  assert.equal(currency.normalizeCurrencyMeta(null), null);
  assert.equal(currency.normalizeCurrencyMeta({}), null);
});

test("amountInputProps follows registry precision 0/2/3", async () => {
  await loadStubCurrencies();
  assert.deepEqual(currency.amountInputProps("JPY"), { step: "1", placeholder: "0" });
  assert.deepEqual(currency.amountInputProps("BDT"), { step: "0.01", placeholder: "0.00" });
  assert.deepEqual(currency.amountInputProps("KWD"), { step: "0.001", placeholder: "0.000" });
  assert.equal(currency.currencyDecimals("JPY"), 0);
  assert.equal(currency.currencyDecimals("KWD"), 3);
});

test("amount forms use AmountInput/amountInputProps; no hardcoded any/0.01 amount step remains", () => {
  const files = [
    ["src", "ui", "index.jsx"], // AmountField: entry form + savings amount
    ["src", "components", "LoanForm.jsx"],
    ["src", "components", "LoanAddForm.jsx"],
    ["src", "components", "LoanRepaymentForm.jsx"],
    ["src", "components", "SavingsForm.jsx"],
    ["src", "pages", "SavingsDetailsView.jsx"],
    ["src", "components", "ShopLedgerAllocationEditor.jsx"],
    ["src", "components", "ShopLedgerMarketForm.jsx"],
    ["src", "components", "ShopLedgerShopForm.jsx"],
    ["src", "components", "MoveMoneyForm.jsx"],
    ["src", "components", "EditTransactionForm.jsx"],
    ["src", "components", "EditTransferForm.jsx"],
  ];
  for (const file of files) {
    const src = read(...file);
    // ui/index.jsx is where AmountInput/AmountField derive step/placeholder
    // via amountInputProps; every form passes its currency to AmountInput.
    if (file[1] === "ui") {
      assert.match(src, /amountInputProps\(currency\)/, "ui must derive step/placeholder");
    } else {
      assert.match(src, /<AmountInput[^>]*currency=/, `${file.join("/")} must derive step/placeholder`);
    }
    assert.doesNotMatch(src, /step="0\.01"/, `${file.join("/")} hardcodes 2dp step`);
  }
  // Entry form passes the selected wallet currency into AmountField.
  const entry = read("src", "components", "TransactionEntryForm.jsx");
  assert.match(entry, /<AmountField[\s\S]*?currency=\{selectedWallet\?\.Currency\}/);
  const walletCard = read("src", "components", "WalletCard.jsx");
  assert.match(walletCard, /walletFlag\(wallet\.Currency\)/);
});

// --- 1) master restore opt-in -------------------------------------------------

const previewWithMaster = () => ({
  version: "2.0-v2",
  model: "master+per-wallet",
  masterBackup: { sheets: { Users: [] } },
  transactions: [],
});

test("isAdminUser accepts role conventions, rejects SUB_ADMIN and others", () => {
  assert.equal(isAdminUser({ role: "Admin" }), true);
  assert.equal(isAdminUser({ role: "ADMIN" }), true);
  assert.equal(isAdminUser({ Role: "admin" }), true);
  assert.equal(isAdminUser({ role: "SUB_ADMIN" }), false);
  assert.equal(isAdminUser({ role: "Sub-Admin" }), false);
  assert.equal(isAdminUser({ role: "USER" }), false);
  assert.equal(isAdminUser(null), false);
  assert.equal(isAdminUser({}), false);
});

test("master restore offered only to Admin with a master snapshot", () => {
  assert.equal(canRestoreMaster({ role: "Admin" }, previewWithMaster()), true);
  assert.equal(canRestoreMaster({ role: "USER" }, previewWithMaster()), false);
  assert.equal(canRestoreMaster({ role: "Admin" }, { masterBackup: null }), false);
  assert.equal(canRestoreMaster({ role: "Admin" }, null), false);
});

test("buildRestoreBackup sets restoreMaster only for explicit Admin opt-in", () => {
  const preview = previewWithMaster();
  const optedIn = buildRestoreBackup(preview, { role: "Admin" }, true);
  assert.equal(optedIn.restoreMaster, true);
  assert.equal(preview.restoreMaster, undefined, "preview object is not mutated");

  // Default (unchecked) Admin restore stays scoped.
  assert.equal("restoreMaster" in buildRestoreBackup(preview, { role: "Admin" }, false), false);
  // Non-admin can never set it, even if the checkbox state were somehow true.
  assert.equal("restoreMaster" in buildRestoreBackup(preview, { role: "USER" }, true), false);
  assert.equal("restoreMaster" in buildRestoreBackup(preview, { role: "SUB_ADMIN" }, true), false);
  // No master snapshot -> nothing to opt into.
  assert.equal(
    "restoreMaster" in buildRestoreBackup({ masterBackup: null }, { role: "Admin" }, true),
    false,
  );
});

test("buildRestoreBackup strips a restoreMaster smuggled inside the file", () => {
  const smuggled = { ...previewWithMaster(), restoreMaster: true };
  assert.equal("restoreMaster" in buildRestoreBackup(smuggled, { role: "USER" }, false), false);
  assert.equal("restoreMaster" in buildRestoreBackup(smuggled, { role: "Admin" }, false), false);
  // Only the explicit checkbox re-adds it.
  assert.equal(buildRestoreBackup(smuggled, { role: "Admin" }, true).restoreMaster, true);
});

test("BackupRestoreView: admin-only checkbox, default off, extra confirm before onImport", () => {
  const src = read("src", "pages", "BackupRestoreView.jsx");
  assert.match(src, /useState\(false\)/, "opt-in defaults unchecked");
  assert.match(src, /canRestoreMaster\(currentUser, preview\)/);
  assert.match(src, /\{masterRestoreOffered && \(/, "checkbox only when offered");
  assert.match(src, /type="checkbox"[\s\S]*?checked=\{restoreMasterChecked\}/);
  // Extra danger confirm gates the checked path, before onImport is called.
  const confirmAt = src.indexOf("মাস্টার ডেটাও রিস্টোর করবেন?");
  const importAt = src.indexOf("onImport(backup)");
  assert.ok(confirmAt > -1 && importAt > confirmAt, "confirm dialog precedes onImport");
  assert.match(src, /buildRestoreBackup\(preview, currentUser, restoreMasterChecked, remapChecked\)/);
  // A fresh preview resets the opt-in so it cannot carry between files.
  assert.match(src, /const showPreview = \(parsed\) => \{\s*setRestoreMasterChecked\(false\);/);
});
