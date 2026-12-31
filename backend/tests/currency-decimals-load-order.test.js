"use strict";

// Regression for the deployed error "Decimals must be undefined - the whole
// money layer stores integer cents." Apps Script evaluates top-level `var`
// initialisers once per file in project file order; `var MAX_CURRENCY_DECIMALS =
// MONEY_DECIMALS` in Currencies.gs became `undefined` whenever Currencies.gs was
// evaluated before Money.gs, so no currency could ever be added or edited.
// load-backend.js masks this with multi-pass evaluation; this test uses an
// exact single-pass alphabetical load like the real Apps Script runtime.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createSpreadsheet, baseGlobals } = require("./stubs.js");
const { FILES } = require("./load-backend.js");

function singlePassAlphabeticalContext() {
  const dir = path.resolve(__dirname, "..");
  const sources = FILES.map((file) => ({ file, code: fs.readFileSync(path.join(dir, file), "utf8") }));
  const sandbox = baseGlobals(createSpreadsheet([]));
  const context = vm.createContext(sandbox);

  // Functions are hoisted across all files in Apps Script; pre-seed forwarders
  // so top-level action maps in Code.gs/Security.gs resolve on call.
  for (const { code } of sources) {
    const re = /^function\s+([A-Za-z0-9_$]+)\s*\(/gm;
    let m;
    while ((m = re.exec(code)) !== null) {
      if (sandbox[m[1]]) continue;
      sandbox[m[1]] = function () {
        const real = context[m[1]];
        if (typeof real !== "function") throw new Error("unresolved backend function: " + m[1]);
        return real.apply(this, arguments);
      };
    }
  }
  for (const { file, code } of sources) {
    vm.runInContext(code, context, { filename: file });
  }
  return context;
}

test("currency decimals resolve under a single alphabetical script load", () => {
  const ctx = singlePassAlphabeticalContext();
  assert.equal(ctx.MONEY_DECIMALS, 3);
  assert.equal(ctx.maxCurrencyDecimals_(), 3);
  assert.equal(ctx.isValidCurrencyDecimals_(2), true);
  assert.equal(ctx.isValidCurrencyDecimals_(3), true);
  assert.equal(ctx.isValidCurrencyDecimals_(0), true);
  assert.equal(ctx.isValidCurrencyDecimals_(1), false);
  assert.equal(ctx.isValidCurrencyDecimals_(4), false);
  assert.equal(ctx.isValidCurrencyDecimals_("2.5"), false);
  assert.equal(ctx.isValidCurrencyDecimals_(undefined), false);
});

test("no backend top-level var initialiser reads a non-function global from another .gs file", () => {
  const dir = path.resolve(__dirname, "..");
  const sources = FILES.map((file) => ({ file, code: fs.readFileSync(path.join(dir, file), "utf8") }));
  const varOwners = new Map();
  const functions = new Set();
  for (const { file, code } of sources) {
    for (const m of code.matchAll(/^var\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=/gm)) varOwners.set(m[1], file);
    for (const m of code.matchAll(/^function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/gm)) functions.add(m[1]);
  }
  const violations = [];
  for (const { file, code } of sources) {
    for (const m of code.matchAll(/^var\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*([^;]+);/gm)) {
      for (const id of m[2].match(/\b[A-Za-z_$][A-Za-z0-9_$]*\b/g) || []) {
        const owner = varOwners.get(id);
        if (owner && owner !== file && !functions.has(id)) {
          violations.push(`${file}: var ${m[1]} reads ${id} from ${owner}`);
        }
      }
    }
  }
  assert.deepEqual(violations, [], "cross-file top-level var dependencies are load-order hazards in Apps Script");
});
