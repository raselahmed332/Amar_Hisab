"use strict";

// V2 two-layer Apps Script test fixture.
//
// The V2 backend has a Master control-plane spreadsheet (Users, WalletRegistry,
// Categories, Currencies, AccountTypes, AuditLog, ...) plus one separate
// data-plane spreadsheet per wallet (Transactions, Accounts, Loans, ...).
// The legacy test harness only created a single master spreadsheet, so sheet
// lookups for wallet data returned null. These helpers build a realistic V2
// environment while leaving every business assertion in the tests untouched.

const { loadBackend } = require("./load-backend.js");
const { createSheet, createSpreadsheet } = require("./stubs.js");

let nextWalletSs = 1;

function persistentCache() {
  const data = new Map();
  return {
    get: (k) => (data.has(k) ? data.get(k) : null),
    put: (k, v) => { data.set(k, String(v)); },
    remove: (k) => { data.delete(k); },
    removeAll: () => { data.clear(); },
  };
}

function createV2Context(options = {}) {
  const cache = options.cache || (options.sharedCache ? persistentCache() : undefined);
  const ctx = loadBackend(cache ? { globals: { CacheService: { getScriptCache: () => cache } } } : {});
  ctx.setupDatabase();
  const master = ctx.ss_();
  if (!master.__byId) master.__byId = new Map();
  ctx.__walletSpreadsheets = master.__byId;
  ctx.__registerWalletSpreadsheet = function (id, sheets) {
    const ss = createSpreadsheet(sheets || []);
    ss.getId = () => String(id);
    ss.getName = () => "Wallet " + id;
    master.__byId.set(String(id), ss);
    return ss;
  };
  return ctx;
}

function addAdmin(ctx, username = "admin") {
  const sheet = ctx.getUsersSheet_();
  sheet.appendRow([username, "Admin", "x", "Admin", "Active", "[]", "[]", "", "", "", "", "", 0]);
  ctx.cacheClear_("user");
  return username;
}

function addCurrency(ctx, code = "BDT", opts = {}) {
  const res = ctx.addCurrency({
    code,
    symbol: opts.symbol || "৳",
    decimals: opts.decimals == null ? 2 : opts.decimals,
    loanEnabled: opts.loanEnabled !== false,
  }, opts.by || "admin");
  if (res.status !== "SUCCESS") throw new Error("addCurrency failed: " + res.message);
  return res;
}

function addAccountType(ctx, name, code, currencies = ["BDT"], opts = {}) {
  const res = ctx.addAccountType({
    name,
    code,
    icon: "",
    description: "",
    applicableCurrencies: currencies,
  }, opts.by || "admin");
  if (res.status !== "SUCCESS") throw new Error("addAccountType failed: " + res.message);
  return res;
}

// Registers a wallet in the Master WalletRegistry AND creates/attaches its
// dedicated wallet spreadsheet with all required V2 sheets.
function registerWallet(ctx, opts = {}) {
  const walletId = opts.walletId || "W001";
  const currency = opts.currency || "BDT";
  const spreadsheetId = opts.spreadsheetId || "WSS_" + walletId + "_" + (nextWalletSs++);
  const status = opts.status || "Active";
  const sheet = ctx.getWalletsSheet_();
  sheet.appendRow([
    walletId,
    opts.name || "Main " + walletId,
    currency,
    spreadsheetId,
    "DRIVE_" + walletId,
    "FOLDER_" + walletId,
    status,
    "2.0",
    opts.createdBy || "admin",
    "01-Jan-2026 00:00",
    "01-Jan-2026 00:00",
    opts.archivedAt || "",
  ]);
  const ss = ctx.__registerWalletSpreadsheet(spreadsheetId, opts.sheets || []);
  ctx.getOrCreateSheet_("Categories", ctx.CATEGORY_HEADERS);
  ctx.cacheClear_("wallets");
  ctx.cacheClear_("walletAccess");
  if (opts.initialize !== false) {
    ctx.ensureWalletSpreadsheet_(ctx.getWalletById_(walletId), false);
  }
  return { walletId, spreadsheetId, spreadsheet: ss, wallet: ctx.getWalletById_(walletId) };
}

// Writes a ledger row directly into a wallet's Accounts sheet.
function addAccountRow(ctx, walletId, row) {
  const ss = ctx.getWalletSpreadsheet_(walletId);
  let sheet = ss.getSheetByName("Accounts");
  if (!sheet) sheet = ctx.getWalletSheet_(walletId, "Accounts", ctx.FINANCIAL_ACCOUNT_HEADERS);
  sheet.appendRow(row);
  ctx.cacheClear_("accounts");
  ctx.invalidateAccounts_();
  return sheet;
}

function seedAdminCurrencyTypes(ctx, opts = {}) {
  addAdmin(ctx, opts.admin || "admin");
  addCurrency(ctx, opts.currency || "BDT");
  addAccountType(ctx, "Cash", "CASH", [opts.currency || "BDT"]);
  addAccountType(ctx, "Bank", "BANK", [opts.currency || "BDT"]);
  // Legacy test IDs expected by migrated fixtures.
  const typeSheet = ctx.getAccountTypesSheet_();
  typeSheet._rows().forEach((r) => {
    if (String(r[2]) === "CASH") r[0] = "AT-CASH";
    if (String(r[2]) === "BANK") r[0] = "AT-BANK";
  });
  ctx.cacheClear_("accountTypes");
  return ctx;
}

// Returns a sheet from a wallet's dedicated V2 spreadsheet.
function walletSheet(ctx, walletId, name) {
  return ctx.getWalletSpreadsheet_(walletId).getSheetByName(name);
}

function appendWalletRows(ctx, walletId, name, rows) {
  const ss = ctx.getWalletSpreadsheet_(walletId);
  const sh = ss.getSheetByName(name) || ctx.getWalletSheet_(walletId, name, []);
  rows.forEach((r) => sh.appendRow(r));
  return sh;
}

function addUser(ctx, username, role = "User", walletAccess = ["W001"], permissions = "[]") {
  ctx.getUsersSheet_().appendRow([
    username, username, "x", role, "Active", permissions,
    JSON.stringify(walletAccess), "", "", "", "", "", 0,
  ]);
  ctx.cacheClear_("user");
  return username;
}

// V2 equivalent of the old single-spreadsheet test fixture:
// Admin + BDT + AT-CASH/AT-BANK + W001/W002, each with its own spreadsheet and
// real Accounts rows carrying the legacy opening balances. Tests keep their
// business assertions while exercising the actual two-layer V2 architecture.
function seedV2LegacyContext(opts = {}) {
  const ctx = createV2Context({ sharedCache: !!opts.sharedCache });
  seedAdminCurrencyTypes(ctx, { currency: opts.currency || "BDT" });
  const w1 = registerWallet(ctx, {
    walletId: "W001",
    name: "Main",
    currency: "BDT",
    status: "Active",
  });
  const w2 = registerWallet(ctx, {
    walletId: "W002",
    name: "Second",
    currency: "BDT",
    status: "Active",
  });
  const openings = opts.openings || {
    W001: { Cash: 1000, Bank: opts.w1Bank == null ? 5000 : opts.w1Bank },
    W002: { Cash: 0, Bank: 0 },
  };
  [w1, w2].forEach((w) => {
    const o = openings[w.walletId] || { Cash: 0, Bank: 0 };
    const ts = "01-Jan-2026 00:00";
    if (o.Cash != null) {
      addAccountRow(ctx, w.walletId, ["Cash", w.walletId, "AT-CASH", "Cash", "BDT", o.Cash, "Active", ts, ts]);
    }
    if (o.Bank != null) {
      addAccountRow(ctx, w.walletId, ["Bank", w.walletId, "AT-BANK", "Bank", "BDT", o.Bank, "Active", ts, ts]);
    }
  });
  if (opts.users) {
    opts.users.forEach((u) => addUser(ctx, u.username, u.role, u.walletAccess, u.permissions));
  }
  ctx.cacheClear_("wallets");
  ctx.cacheClear_("walletAccess");
  ctx.cacheClear_("user");
  return ctx;
}

module.exports = {
  createV2Context,
  addAdmin,
  addCurrency,
  addAccountType,
  addUser,
  registerWallet,
  addAccountRow,
  walletSheet,
  appendWalletRows,
  seedAdminCurrencyTypes,
  seedV2LegacyContext,
  createSheet,
  createSpreadsheet,
};
