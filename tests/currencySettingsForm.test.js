import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const settings = readFileSync(join(root, "src", "pages", "SettingsView.jsx"), "utf8");

test("Add currency form exposes an editable Decimals field and validates 0/2/3-decimal precision", () => {
  assert.match(settings, /id="cur-decimals"/);
  assert.match(settings, /type="number"/);
  assert.match(settings, /value=\{decimals\}/);
  assert.match(settings, /setDecimals\(String\(CURRENCY_DECIMALS\)\)/);
  assert.match(settings, /Decimals must be 0, 2 or 3/);
  assert.match(settings, /normalizeCurrencyDecimals\(decimals\)/);
  assert.match(settings, /api\.addCurrency\(\{ code: c, symbol: symbol\.trim\(\), decimals: dp, loanEnabled, flag: flag\.trim\(\) \}/);
});

test("Edit currency form preserves stored decimals unless explicitly changed", () => {
  assert.match(settings, /id="edit-cur-decimals"/);
  assert.match(settings, /setEditDecimals\(String\(c\.decimals == null \? CURRENCY_DECIMALS : c\.decimals\)\)/);
  assert.match(settings, /if \(editDecimals !== currentDecimals\)/);
  assert.match(settings, /payload\.decimals = dp/);
  assert.match(settings, /api\.updateCurrency\(editingCode, payload, currentUser\.username\)/);
});
