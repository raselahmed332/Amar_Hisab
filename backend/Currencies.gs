// ---------------- CURRENCIES ----------------
//
// Single source of truth for which currencies exist, how each one is rendered,
// and whether the loan module may use it.
//
// The wallet allowlist used to be a hardcoded VALID_CURRENCIES array in
// Database.gs with a second copy in the frontend dropdown and a third symbol map
// in utils/loan.js. Adding a currency meant editing three places and the symbol
// silently degraded to "XYZ 100.00" if one of them was missed. The backend owns
// the list now and the frontend fetches it, so a new currency is a single row.
//
// DECIMALS ARE CONFIGURABLE PER CURRENCY: 0, 2 or 3 (JPY / BDT / KWD).
// The money layer (Money.gs) accumulates in universal milliunits, so every
// precision is exact and historical 2-decimal amounts are unchanged. A
// currency's precision may only change while the currency is not in use;
// changing it under existing money would silently reinterpret history.

var CURRENCY_HEADERS = ["Code", "Symbol", "Decimals", "LoanEnabled", "Status", "CreatedAt", "UpdatedAt", "Flag"];

var CURRENCY_STATUS_ACTIVE = "Active";
var CURRENCY_STATUS_INACTIVE = "Inactive";
var VALID_CURRENCY_STATUSES = [CURRENCY_STATUS_ACTIVE, CURRENCY_STATUS_INACTIVE];

// Money.gs maximum precision, resolved at CALL time rather than at
// file-evaluation time (Apps Script evaluates top-level `var` initialisers
// in project file order, so capturing MONEY_DECIMALS here could read
// `undefined` when Currencies.gs loads before Money.gs).
function maxCurrencyDecimals_() {
  return MONEY_DECIMALS;
}

// V2: no hardcoded default business currencies. Configure via Settings/UI.

// ISO 4217 codes are 3 uppercase letters. Anything looser would let a wallet be
// created with a typo that can never be fixed (wallet currency is immutable).
var CURRENCY_CODE_RE_ = /^[A-Z]{3}$/;

// A symbol is 1-6 printable characters, no control characters. Kept permissive
// on purpose: real currencies use ৳, $, €, £ and plain 3-letter codes, and
// Apps Script's regex support is limited.
function normalizeCurrencySymbol_(symbol) {
  var s = String(symbol === undefined || symbol === null ? "" : symbol).trim();
  if (!s || s.length > 6) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(s)) return null;
  return s;
}

// Optional presentation flag/icon (e.g. a flag emoji) configured per currency
// in Settings — never hardcoded in code. Blank is valid (UI falls back to
// symbol/code). Short printable text only, no control characters.
function normalizeCurrencyFlag_(flag) {
  if (flag === undefined || flag === null) return "";
  var f = String(flag).trim();
  if (!f) return "";
  if (f.length > 8 || /[\u0000-\u001f\u007f]/.test(f)) return null;
  return f;
}

function normalizeCurrencyCode_(code) {
  var s = String(code === undefined || code === null ? "" : code).trim().toUpperCase();
  if (!CURRENCY_CODE_RE_.test(s)) return null;
  return s;
}

// Valid precisions are exactly 0, 2 or 3 (number or exact string form).
// 1 and 4+ are refused: no supported currency uses them and accepting a
// precision the money layer cannot represent exactly would mis-render money.
function isValidCurrencyDecimals_(decimals) {
  return normalizeCurrencyDecimals_(decimals) !== null;
}

function isValidCurrencyStatus_(status) {
  return VALID_CURRENCY_STATUSES.indexOf(status) !== -1;
}

// Reads the Currencies sheet. Cached under the "currencies" namespace for the
// same 5-minute window as other slow-changing data, because it is read on every
// wallet create/update and every loan create. Seeded on first read so an
// existing spreadsheet upgrades without a manual migration step.
function currencyRows_() {
  var cached = cacheGet_("currencies", "all");
  if (cached !== undefined) return cached;

  var sheet = getCurrenciesSheet_();
  var lastRow = sheet.getLastRow();
  // V2: no hardcoded business currency seeding. Configure currencies in sheet/UI.

  var rows = [];
  if (lastRow >= 2) {
    var values = sheet.getRange(2, 1, lastRow - 1, CURRENCY_HEADERS.length).getValues();
    values.forEach(function (r) {
      var code = String(r[0] || "").trim().toUpperCase();
      if (!code) return;
      rows.push({
        code: code,
        symbol: String(r[1] === undefined || r[1] === null ? "" : r[1]).trim() || code,
        decimals: normalizeCurrencyDecimals_(r[2]) !== null ? normalizeCurrencyDecimals_(r[2]) : DEFAULT_CURRENCY_DECIMALS_, // hand-edited invalid values fall back to historical 2
        loanEnabled: String(r[3]).toLowerCase() === "true",
        status: isValidCurrencyStatus_(String(r[4])) ? String(r[4]) : CURRENCY_STATUS_ACTIVE,
        createdAt: String(r[5] || ""),
        updatedAt: String(r[6] || ""),
        flag: normalizeCurrencyFlag_(r[7]) || "",
      });
    });
  }
  cachePut_("currencies", "all", rows, CACHE_TTL);
  return rows;
}


function getCurrenciesSheet_() {
  var sheet = getOrCreateSheet_("Currencies", CURRENCY_HEADERS);
  ensureHeaderColumns_(sheet, CURRENCY_HEADERS); // adds Flag to pre-V4 sheets
  return sheet;
}

// Called from setupDatabase so the sheet exists. V2 does not auto-seed business currencies.
function ensureCurrenciesSeeded_() {
  getCurrenciesSheet_();
  currencyRows_();
}

// Every invalidation path must clear this namespace or a new currency stays
// invisible for up to CACHE_TTL.
function invalidateCurrencies_() {
  // currencies only caches under "all"; remove it explicitly so a cold
  // execution can still reach the script-cache entry (cacheClear_ cannot).
  cacheRemove_("currencies", "all");
  cacheClear_("currencies");
  cacheRemove_("schema", "v2");
}

function findCurrency_(code) {
  var target = normalizeCurrencyCode_(code);
  if (!target) return null;
  var rows = currencyRows_();
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].code === target) return rows[i];
  }
  return null;
}

// Replaces the old hardcoded VALID_CURRENCIES check. Active only: a deactivated
// currency is hidden from new wallets but must keep validating existing rows,
// so callers that read a stored wallet/loan go through findCurrency_ instead.
function isValidCurrency_(currency) {
  var found = findCurrency_(currency);
  return !!found && found.status === CURRENCY_STATUS_ACTIVE;
}

// Replaces the old LOAN_ALLOWED_CURRENCIES check. Requires the currency to be
// active AND have LoanEnabled, so retiring a currency also closes the loan door
// without touching any code.
function isLoanCurrency_(currency) {
  var found = findCurrency_(currency);
  return !!found && found.status === CURRENCY_STATUS_ACTIVE && found.loanEnabled;
}

function findCurrencyRowIndex_(code) {
  var target = normalizeCurrencyCode_(code);
  if (!target) return -1;
  var sheet = getCurrenciesSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  var codes = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (var i = 0; i < codes.length; i++) {
    if (String(codes[i][0] || "").trim().toUpperCase() === target) return i + 2;
  }
  return -1;
}

// Is this currency referenced by a wallet or any financial record? Used to
// refuse deleting a currency that money depends on - retiring
// (Status=Inactive) stays available.
// V2: financial records are spread across one spreadsheet PER wallet, so every
// wallet's spreadsheet must be inspected with its own WalletID context.
function currencyInUse_(code) {
  var target = normalizeCurrencyCode_(code);
  if (!target) return false;
  var inWallets = walletsRows_().some(function (r) { return String(r[2]).toUpperCase() === target; });
  if (inWallets) return true;
  var sheetSpecs = [
    ["Transactions", TRANSACTION_HEADERS],
    ["Accounts", FINANCIAL_ACCOUNT_HEADERS],
    ["Loans", LOAN_HEADERS],
    ["LoanPayments", LOAN_PAYMENT_HEADERS],
    ["LoanAdditions", LOAN_ADDITION_HEADERS],
    ["SavingsPlans", SAVINGS_PLAN_HEADERS],
  ];
  var ids = getAllWalletIds_();
  for (var w = 0; w < ids.length; w++) {
    var resolved = null;
    // Fail closed: an uninspectable registered wallet may still use this
    // currency, so deletion/retirement must be refused, not assumed safe.
    try { resolved = resolveWalletSheet_(ids[w]); } catch (e) { return true; }
    if (!resolved || !resolved.spreadsheet) return true;
    var ss = resolved.spreadsheet;
    for (var s = 0; s < sheetSpecs.length; s++) {
      var name = sheetSpecs[s][0], headers = sheetSpecs[s][1];
      if (!ss.getSheetByName(name)) continue;
      try {
        var col = headerColumn_(headers, "Currency");
        var sheet = ss.getSheetByName(name);
        if (sheet.getLastRow() < 2) continue;
        var vals = sheet.getRange(2, col, sheet.getLastRow() - 1, 1).getValues();
        for (var i = 0; i < vals.length; i++) {
          if (String(vals[i][0] || "").trim().toUpperCase() === target) return true;
        }
      } catch (e) { return true; /* uninspectable sheet: fail closed */ }
    }
  }
  return false;
}

// ---------------- ACTIONS ----------------

function getCurrencies(username) {
  setupDatabase();
  var list = currencyRows_().map(function (c) {
    return { code: c.code, symbol: c.symbol, decimals: c.decimals, loanEnabled: c.loanEnabled, status: c.status, flag: c.flag || "", icon: c.flag || "" };
  });
  // Every signed-in user needs the list to render and pick a wallet currency,
  // so this is NOT permission gated the way the mutation actions are.
  return { status: "SUCCESS", currencies: list };
}

function addCurrency(data, adminUsername) {
  setupDatabase();
  var perm = requirePermission_(adminUsername, "MANAGE_CURRENCIES");
  if (perm) return perm;

  var code = normalizeCurrencyCode_(data && data.code);
  if (!code) return err_("Currency code must be 3 letters (e.g. BDT, USD).", "INVALID_CURRENCY_CODE");
  var symbol = normalizeCurrencySymbol_(data && data.symbol);
  if (!symbol) return err_("Symbol must be 1-6 characters.", "INVALID_CURRENCY_SYMBOL");
  var decimals = normalizeCurrencyDecimals_(data && data.decimals);
  if (decimals === null) {
    return err_("Decimals must be 0, 2 or 3 (e.g. JPY 0, BDT 2, KWD 3).", "INVALID_CURRENCY_DECIMALS");
  }
  if (findCurrencyRowIndex_(code) !== -1) {
    return err_("'" + code + "' currency already exists.", "CURRENCY_EXISTS");
  }

  var flag = normalizeCurrencyFlag_(data && (data.flag !== undefined ? data.flag : data.icon));
  if (flag === null) return err_("Flag must be at most 8 characters.", "INVALID_CURRENCY_FLAG");
  var ts = nowStr();
  var loanEnabled = !!(data && data.loanEnabled);

  getCurrenciesSheet_().appendRow([
    code, spreadsheetSafeText_(symbol), decimals, loanEnabled,
    CURRENCY_STATUS_ACTIVE, ts, ts, spreadsheetSafeText_(flag),
  ]);
  invalidateCurrencies_();
  logAudit(adminUsername, "Currency added", code, symbol + " decimals:" + decimals + " loan:" + loanEnabled);
  return { status: "SUCCESS", message: code + " currency added." };
}

function updateCurrency(code, data, adminUsername) {
  setupDatabase();
  var perm = requirePermission_(adminUsername, "MANAGE_CURRENCIES");
  if (perm) return perm;

  var target = normalizeCurrencyCode_(code);
  if (!target) return validationError_("Invalid currency code.", "INVALID_CURRENCY_CODE");
  var rowIdx = findCurrencyRowIndex_(target);
  if (rowIdx === -1) return err_("Currency পাওয়া যায়নি!", "CURRENCY_NOT_FOUND");

  var current = currencyRows_().filter(function (c) { return c.code === target; })[0];
  if (!current) return err_("Currency পাওয়া যায়নি!", "CURRENCY_NOT_FOUND");

  var next = {
    symbol: current.symbol,
    decimals: current.decimals,
    loanEnabled: current.loanEnabled,
    status: current.status,
    flag: current.flag || "",
  };

  if (data.symbol !== undefined) {
    var symbol = normalizeCurrencySymbol_(data.symbol);
    if (!symbol) return err_("Symbol must be 1-6 characters.", "INVALID_CURRENCY_SYMBOL");
    next.symbol = symbol;
  }
  if (data.decimals !== undefined) {
    var nextDecimals = normalizeCurrencyDecimals_(data.decimals);
    if (nextDecimals === null) {
      return err_("Decimals must be 0, 2 or 3 (e.g. JPY 0, BDT 2, KWD 3).", "INVALID_CURRENCY_DECIMALS");
    }
    // Precision is part of how every stored amount in this currency is
    // read. Changing it while wallets/records use the currency would
    // silently reinterpret historical money, so it is blocked outright;
    // create a new currency or retire this one instead.
    if (nextDecimals !== current.decimals && currencyInUse_(target)) {
      return err_("এই কারেন্সি ব্যবহারে আছে — এর দশমিক (decimals) বদলানো যাবে না।", "CURRENCY_DECIMALS_IN_USE");
    }
    next.decimals = nextDecimals;
  }
  if (data.loanEnabled !== undefined) next.loanEnabled = !!data.loanEnabled;
  if (data.flag !== undefined || data.icon !== undefined) {
    var nextFlag = normalizeCurrencyFlag_(data.flag !== undefined ? data.flag : data.icon);
    if (nextFlag === null) return err_("Flag must be at most 8 characters.", "INVALID_CURRENCY_FLAG");
    next.flag = nextFlag;
  }
  if (data.status !== undefined) {
    if (!isValidCurrencyStatus_(data.status)) return err_("Invalid status.", "INVALID_STATUS");
    // Retiring a currency that a wallet or loan already uses would break every
    // screen that formats its money, so it is refused outright.
    if (data.status === CURRENCY_STATUS_INACTIVE && next.status === CURRENCY_STATUS_ACTIVE && currencyInUse_(target)) {
      return err_("এই কারেন্সি ব্যবহার করে আছে Wallet বা হাওলাত — মুছে ফেলা যাবে না।", "CURRENCY_IN_USE");
    }
    next.status = data.status;
  }

  var sheet = getCurrenciesSheet_();
  sheet.getRange(rowIdx, 2, 1, 4).setValues([[spreadsheetSafeText_(next.symbol), next.decimals, next.loanEnabled, next.status]]);
  sheet.getRange(rowIdx, 7, 1, 1).setValue(nowStr());
  sheet.getRange(rowIdx, 8, 1, 1).setValue(spreadsheetSafeText_(next.flag));
  invalidateCurrencies_();
  logAudit(adminUsername, "Currency updated", target, JSON.stringify(next));
  return { status: "SUCCESS", message: target + " currency updated." };
}

// Deleting is only safe when no money references the currency. Otherwise the
// row is retired (deactivated) so existing wallets/loans keep formatting.
function deleteCurrency(code, adminUsername) {
  setupDatabase();
  var perm = requirePermission_(adminUsername, "MANAGE_CURRENCIES");
  if (perm) return perm;

  var target = normalizeCurrencyCode_(code);
  if (!target) return validationError_("Invalid currency code.", "INVALID_CURRENCY_CODE");
  var rowIdx = findCurrencyRowIndex_(target);
  if (rowIdx === -1) return err_("Currency পাওয়া যায়নি!", "CURRENCY_NOT_FOUND");

  if (currencyInUse_(target)) {
    return err_("এই কারেন্সি ব্যবহার করে আছে Wallet বা হাওলাত — মুছে ফেলা যাবে না।", "CURRENCY_IN_USE");
  }

  getCurrenciesSheet_().deleteRow(rowIdx);
  invalidateCurrencies_();
  logAudit(adminUsername, "Currency deleted", target, "");
  return { status: "SUCCESS", message: target + " currency deleted." };
}
