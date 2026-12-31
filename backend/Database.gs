// ---------------- CONSTANTS ----------------

var TRANSACTION_HEADERS = [
  "ID", "Date", "Type", "Currency", "Account", "SourceCategory",
  "WhereVendor", "Description", "Amount", "Note", "User", "Timestamp",
];

var USER_HEADERS = [
  "Username", "FullName", "PIN", "Role", "Status", "Permissions",
  "WalletAccess", "ProfilePic", "DefaultCurrency", "DefaultAccount",
  "CreatedAt", "UpdatedAt", "SessionVersion",
];

// 1-based column indexes on the Users sheet. Referenced by the security code
// (PIN hashing, session version) so those writes can never drift out of sync
// with the header layout above.
var USER_COL_USERNAME = 1;
var USER_COL_FULLNAME = 2;
var USER_COL_PIN = 3;
var USER_COL_ROLE = 4;
var USER_COL_STATUS = 5;
var USER_COL_PERMISSIONS = 6;
var USER_COL_WALLET_ACCESS = 7;
var USER_COL_UPDATED_AT = 12;
var USER_COL_SESSION_VERSION = 13;

// V2 master WalletRegistry columns (one spreadsheet per wallet; never expose
// SpreadsheetID/DriveFileID/FolderID to the client).
var WALLET_HEADERS = [
  "WalletID", "WalletName", "Currency", "SpreadsheetID", "DriveFileID", "FolderID",
  "Status", "SchemaVersion", "CreatedBy", "CreatedAt", "UpdatedAt", "ArchivedAt",
];

var AUDIT_HEADERS = ["Date", "User", "Action", "Target", "Details"];
var CATEGORY_HEADERS = ["CategoryID", "Name", "Type", "Status", "CreatedAt"];

var LOAN_HEADERS = [
  "LoanID", "User", "Type", "PersonID", "PersonName", "Phone", "Amount", "Currency",
  "LoanDate", "WalletID", "Account", "DueDate", "ReminderDate", "Note",
  "TotalRepaid", "RemainingAmount", "Status", "CreatedBy", "CreatedAt", "UpdatedAt", "RequestID",
];

var LOAN_PAYMENT_HEADERS = [
  "PaymentID", "LoanID", "User", "Type", "Amount", "Currency", "WalletID", "Account",
  "PaymentDate", "Note", "CreatedBy", "CreatedAt", "RequestID",
];

// Extra money lent/borrowed on an EXISTING loan, kept as independent records so
// the original amount + every addition + every repayment can be shown separately.
// PersonID preserves the identity of whom the extra money belongs to.
var LOAN_ADDITION_HEADERS = [
  "AdditionID", "LoanID", "User", "Amount", "Currency", "Date", "WalletID", "Account",
  "Note", "CreatedBy", "CreatedAt", "UpdatedAt", "RequestID", "PersonID",
];

// Savings module headers
var SAVINGS_PLAN_HEADERS = [
  "PlanID", "Type", "Name", "WalletID", "Account", "Currency", "StartDate",
  "Status", "User", "CreatedBy", "CreatedAt", "UpdatedAt", "RequestID",
  // Group fields
  "Group_MemberCount", "Group_Contribution", "Group_Frequency", "Group_Rounds", "Group_RecipientOrder", "Group_Note",
  // Fixed fields
  "Fixed_Amount", "Fixed_DurationMonths", "Fixed_DueDay", "Fixed_Note", "ClosedDate", "ClosureAmount", "ClosureNote",
  // Flexible fields
  "Flex_Note"
];

// IsSelf ("TRUE"/"") marks the one member whose contributions/payouts actually
// move the owning wallet; other members are recorded without any wallet effect.
var SAVINGS_GROUP_MEMBER_HEADERS = [
  "MemberID", "PlanID", "MemberName", "OrderIndex", "Status", "CreatedAt", "IsSelf"
];

var SAVINGS_GROUP_OBLIGATION_HEADERS = [
  "ObligationID", "PlanID", "Round", "MemberID", "DueDate", "RequiredAmount", "PaidAmount", "Balance", "Status",
  "PaidDate", "Note", "UpdatedAt", "RequestID"
];

var SAVINGS_GROUP_ROUND_HEADERS = [
  "RoundID", "PlanID", "Round", "RecipientMemberID", "ExpectedAmount", "CollectedAmount", "CollectionDate",
  "PayoutAmount", "PayoutDate", "Status", "Note", "UpdatedAt", "RequestID"
];

var SAVINGS_FIXED_INSTALLMENT_HEADERS = [
  "InstallmentID", "PlanID", "InstallmentNo", "DueDate", "RequiredAmount", "ActualAmount", "PaidDate",
  "Status", "TransactionRef", "Note", "UpdatedAt", "RequestID"
];

var SAVINGS_FLEX_DEPOSIT_HEADERS = [
  "DepositID", "PlanID", "Amount", "Date", "WalletID", "Account", "Description", "TransactionRef",
  "CreatedBy", "CreatedAt", "RequestID"
];

var SAVINGS_FLEX_WITHDRAWAL_HEADERS = [
  "WithdrawalID", "PlanID", "Amount", "Date", "WalletID", "Account", "Description", "TransactionRef",
  "CreatedBy", "CreatedAt", "RequestID"
];

// ---------------- PERMISSIONS (ROLE + WALLET-ACCESS MODEL) ----------------
//
// Admin: implicit full access (stored Permissions/WalletAccess are ignored).
// Sub-Admin / User: usable permissions REQUIRE at least one wallet in
// WalletAccess ("no wallet access = no usable permissions = deny everything").
//   - With wallet access they automatically get DEFAULT_WALLET_ACTIONS.
//   - Admin-granted extras live in ADDITIONAL_PERMISSIONS (stored in the
//     Permissions column); only these may be granted to a non-Admin user.
//   - ADMIN_ONLY_ACTIONS can never be granted to a non-Admin — the backend
//     strips/normalizes them out of effective permissions.

var DEFAULT_WALLET_ACTIONS = [
  "VIEW_DASHBOARD", "ADD_EXPENSE", "BANK_OPERATIONS",
  "VIEW_TRANSACTIONS", "VIEW_REPORTS", "VIEW_LOANS",
  "LOAN_GIVE", "LOAN_TAKE", "LOAN_PAYMENT",
  "VIEW_SAVINGS", "SAVINGS_GROUP", "SAVINGS_FIXED", "SAVINGS_FLEXIBLE",
  "VIEW_SHOP_LEDGER",
];

// Admin-grantable additional permissions (Sub-Admin/User).
var ADDITIONAL_PERMISSIONS = [
  "ADD_INCOME", "TRANSFER_MONEY", "MANAGE_TRANSACTIONS",
  "ADD_WALLET", "EDIT_WALLET", "MANAGE_WALLET_STATUS",
  "MANAGE_LOANS", "MANAGE_LOAN_TRANSACTIONS",
  "MANAGE_SAVINGS", "MANAGE_SAVINGS_TRANSACTIONS",
  "ADD_USER", "EDIT_USER", "DELETE_USER", "MANAGE_USER_PERMISSIONS",
  "BACKUP_RESTORE", "VIEW_AUDIT_LOG", "MANAGE_CATEGORIES",
  "MANAGE_SHOP_LEDGER", "ADD_MARKET_RECORD", "EDIT_MARKET_RECORD", "DELETE_MARKET_RECORD",
  "ADD_SHOP_PAYMENT", "EDIT_SHOP_PAYMENT", "DELETE_SHOP_PAYMENT", "VIEW_SHOP_REPORTS",
];

// Reserved for the Admin role — never stored/granted on non-Admin users.
// MANAGE_CURRENCIES lives here rather than in ADDITIONAL_PERMISSIONS: a currency
// row decides what a whole wallet can hold, so only an Admin may add one, and the
// existing sanitizer already strips this list out of every non-Admin's effective
// permissions. No new grant path is introduced.
var ADMIN_ONLY_ACTIONS = [
  "CHANGE_USER_ROLE", "CHANGE_USER_PASSWORD", "CREATE_ADMIN", "MANAGE_CURRENCIES",
  "MANAGE_ACCOUNTS",
];

var GRANTABLE_PERMISSIONS = ADDITIONAL_PERMISSIONS;

var ALL_PERMISSIONS = DEFAULT_WALLET_ACTIONS
  .concat(ADDITIONAL_PERMISSIONS)
  .concat(ADMIN_ONLY_ACTIONS);

// Old snake_case keys from deployments before the wallet-access model.
// Unmapped legacy keys (view_wallets, view_users, manage_settings) are dropped
// when normalized.
var LEGACY_TO_NEW = {
  "view_dashboard": "VIEW_DASHBOARD",
  "view_transactions": "VIEW_TRANSACTIONS",
  "add_expense": "ADD_EXPENSE",
  "manage_bank": "BANK_OPERATIONS",
  "view_reports": "VIEW_REPORTS",
  "add_income": "ADD_INCOME",
  "add_transfer": "TRANSFER_MONEY",
  "edit_transaction": "MANAGE_TRANSACTIONS",
  "delete_transaction": "MANAGE_TRANSACTIONS",
  "add_wallet": "ADD_WALLET",
  "edit_wallet": "EDIT_WALLET",
  "delete_wallet": "MANAGE_WALLET_STATUS",
  "manage_loan": "MANAGE_LOANS",
  "add_user": "ADD_USER",
  "edit_user": "EDIT_USER",
  "delete_user": "DELETE_USER",
  "change_user_role": "CHANGE_USER_ROLE",
  "manage_user_permissions": "MANAGE_USER_PERMISSIONS",
  "manage_user_wallet_access": "MANAGE_USER_PERMISSIONS",
  "create_backup": "BACKUP_RESTORE",
  "restore_backup": "BACKUP_RESTORE",
  "manage_categories": "MANAGE_CATEGORIES",
  "view_audit_log": "VIEW_AUDIT_LOG",
  "manage_currencies": "MANAGE_CURRENCIES",
  "manage_accounts": "MANAGE_ACCOUNTS",
};

// Seed for brand-new non-Admin users. Defaults are now IMPLICIT via wallet
// access, so nothing needs to be written at creation time.
var DEFAULT_PERMISSIONS_BY_ROLE = {
  "Sub-Admin": [],
  "User": [],
};

var WALLET_DATA_START_ROW = 8;
// Legacy technical IDs retained only for backward-compatible historical rows; no new hardcoded business defaults.
var LEGACY_ACCOUNT_IDS = ["Cash", "Bank"];
var VALID_STORED_TXN_TYPES = ["Income", "Expense", "Transfer In", "Transfer Out",
  "Loan Out", "Loan In", "Loan Repaid", "Loan Payment",
  "Savings Deposit", "Savings Withdrawal", "Savings Contribution", "Savings Payout", "Savings Payment",
  "Shop Credit Payment", "Shop Credit Payment Reversal"];
var VALID_INCOMING_OPERATION_TYPES = ["Income", "Expense", "Transfer", "Bank Withdraw", "Bank Deposit", "Bank Operation"];

// Currency codes used to be hardcoded as VALID_CURRENCIES /
// LOAN_ALLOWED_CURRENCIES below. The list now lives in the Currencies sheet and
// is read through Currencies.gs (isValidCurrency_ / isLoanCurrency_), so a new
// currency is one row an Admin can add instead of a redeploy. Keep the legacy
// arrays ONLY as the seed order for a brand-new spreadsheet.

// Loan money lives in the wallet's transaction sheet under dedicated types.
// These types move wallet balances (see getAccountBalance_) but are NEVER
// counted as Income/Expense in reports or dashboard totals.
var LOAN_TXN_EFFECT = {
  "Loan Out": -1,      // GIVEN loan created (money leaves the user)
  "Loan Repaid": 1,    // GIVEN loan repayment (money returns to the user)
  "Loan In": 1,        // TAKEN loan created (money received)
  "Loan Payment": -1,  // TAKEN loan repayment (money paid back)
};

// Dynamic global account gate (registered financial accounts). Legacy IDs are accepted only when
// they exist as registered records for backward compatibility.
function isValidAccount_(account) {
  return typeof isKnownAccountId_ === "function" && isKnownAccountId_(account);
}

var VALID_WALLET_STATUSES = ["Active", "Archived", "Inactive"];

// isValidCurrency_ and isLoanCurrency_ are defined in Currencies.gs against the
// Currencies sheet. They are intentionally NOT cached as a bare array here: the
// sheet read already goes through the 5-minute "currencies" cache, and a second
// copy of the allowlist in this file is exactly the drift that made the currency
// list hardcoded in the first place.

function isValidWalletStatus_(status) { return VALID_WALLET_STATUSES.indexOf(status) !== -1; }

function normalizeWalletName_(name) {
  var trimmed = String(name || "").trim();
  if (!trimmed || trimmed.length > 60) return null;
  return trimmed;
}

var MAX_TRANSACTION_AMOUNT = 999999999.99;

// Amounts are validated in integer minor units (see Money.gs): a plain
// number or plain decimal string, greater than zero, within
// MAX_TRANSACTION_AMOUNT. The optional second argument is the currency
// precision (0/2/3) or currency code; when supplied, fractional digits
// beyond that currency's precision are rejected (100.5 JPY, 1.234 BDT).
// Booleans, arrays, objects, hex/exponent literals and sub-minor-unit
// values are rejected instead of being coerced by Number().
function isValidAmount_(amount, decimalsOrCurrency) {
  return isValidAmountCents_(amount, decimalsOrCurrency);
}

function isValidTransactionDate_(dateStr) {
  if (typeof dateStr !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  var parts = dateStr.split("-").map(Number);
  var y = parts[0], m = parts[1], d = parts[2];
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  var date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

// Normalize any date-ish cell value to a clean "yyyy-MM-dd" string so string
// comparisons are always reliable. Google Sheets stores date-formatted cells as
// real Date objects even when the original value was "2026-09-22"; String(Date)
// yields a long non-comparable text, which is why loan date checks must never
// compare the raw cell value. Falls back to the leading 10 chars on unknowns.
function normDateStr_(v) {
  if (v === undefined || v === null) return "";
  if (v instanceof Date && !isNaN(v.getTime())) {
    return Utilities.formatDate(v, Session.getScriptTimeZone(), "yyyy-MM-dd");
  }
  var s = String(v).trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  var dmy = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/.exec(s);
  if (dmy) return dmy[3] + "-" + ("0" + dmy[2]).slice(-2) + "-" + ("0" + dmy[1]).slice(-2);
  var d = new Date(s);
  if (!isNaN(d.getTime())) return Utilities.formatDate(d, Session.getScriptTimeZone(), "yyyy-MM-dd");
  return s.slice(0, 10);
}

function getAccountBalance_(walletId, account, excludeTxnId) {
  var resolved = resolveWalletSheet_(walletId);
  if (!resolved) return 0;
  // Opening balance now lives on the financial account row; V2 has no
  // Cash/Bank opening-balance fallback.
  var opening = openingBalanceCentsFor_(walletId, account);
  var txns = readWalletTransactions_(resolved.sheet, resolved.wallet);
  // Accumulate in integer minor units so a long ledger cannot drift by fractions of a
  // minor unit; the caller still receives a normal decimal number.
  var balanceCents = opening;
  txns.forEach(function (t) {
    if (t.Account !== account) return;
    if (excludeTxnId && String(t.ID) === String(excludeTxnId)) return;
    var amt = centsOf_(t.Amount);
    if (t.Type === "Income" || t.Type === "Transfer In" || t.Type === "Loan In" || t.Type === "Loan Repaid" || t.Type === "Savings Withdrawal" || t.Type === "Savings Payout" || t.Type === "Shop Credit Payment Reversal") balanceCents += amt;
    else if (t.Type === "Expense" || t.Type === "Transfer Out" || t.Type === "Loan Out" || t.Type === "Loan Payment" || t.Type === "Savings Deposit" || t.Type === "Savings Contribution" || t.Type === "Savings Payment" || t.Type === "Shop Credit Payment") balanceCents -= amt;
  });
  return amountOf_(balanceCents);
}

function requireSufficientBalance_(walletId, account, amount, excludeTxnId) {
  var requested = toCents_(amount);
  if (isNaN(requested)) return null; // amount validity is reported by the caller
  var available = getAccountBalance_(walletId, account, excludeTxnId);
  if (requested > toCents_(available)) {
    return err_("অপর্যাপ্ত ব্যালেন্স। " + account + " এ উপলব্ধ: " + moneyStr_(available, walletCurrencyDecimals_(walletId)), "INSUFFICIENT_BALANCE");
  }
  return null;
}

function nowStr() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd-MMM-yyyy HH:mm");
}

// Month-name lookup shared by the timestamp parser below.
var MONTH_INDEX_ = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

// Parse a stored cell to epoch milliseconds so records can be ordered by
// recency. nowStr() writes "dd-MMM-yyyy HH:mm"; normDateStr_() writes
// "yyyy-MM-dd". Returns NaN for missing/unrecognised values so callers can sort
// those last instead of guessing at an order.
function parseServerTimestamp_(v) {
  if (v instanceof Date && !isNaN(v.getTime())) return v.getTime();
  var s = String(v === undefined || v === null ? "" : v).trim();
  if (!s) return NaN;
  var dmy = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/.exec(s);
  if (dmy) {
    var mi = MONTH_INDEX_[dmy[2].toLowerCase()];
    if (mi === undefined) return NaN;
    return new Date(Number(dmy[3]), mi, Number(dmy[1]), Number(dmy[4] || 0), Number(dmy[5] || 0)).getTime();
  }
  var ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (ymd) return new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])).getTime();
  var d = new Date(s);
  return isNaN(d.getTime()) ? NaN : d.getTime();
}

function err_(message, code) {
  var out = { status: "ERROR", message: message };
  if (code) out.code = code;
  return out;
}

// ---------------- LOW-LEVEL SHEET HELPERS ----------------

function ss_() {
  // V2: master spreadsheet (control plane). Do NOT use active spreadsheet.
  return masterSpreadsheet_();
}

function getOrCreateSheet_(name, headerRow) {
  // V2 default: master/control-plane sheets.
  var sheet = ss_().getSheetByName(name);
  if (!sheet) {
    sheet = ss_().insertSheet(name);
    if (headerRow) sheet.appendRow(headerRow);
  }
  return sheet;
}

function getMasterOrCreateSheet_(name, headerRow){ return getOrCreateSheet_(name, headerRow); }

function getWalletDataSheet_(walletOrId, name, headerRow) {
  // V2: wallet data plane sheet inside the wallet spreadsheet.
  return getWalletSheet_(walletOrId, name, headerRow);
}

function getUsersSheet_() { return getOrCreateSheet_("Users", USER_HEADERS); }
function getWalletsSheet_() { return getOrCreateSheet_("WalletRegistry", WALLET_HEADERS); }
function getAuditSheet_() { return getOrCreateSheet_("AuditLog", AUDIT_HEADERS); }
function getCategoriesSheet_() { return getOrCreateSheet_("Categories", CATEGORY_HEADERS); }
// V2: context-aware wallet-scoped loan sheets.
var V2_WALLET_CONTEXT_ = '';

function currentV2WalletContext_() { return V2_WALLET_CONTEXT_; }

function resolveV2WalletArg_(walletOrId) {
  var w = (walletOrId && typeof walletOrId === 'object') ? walletOrId.WalletID : walletOrId;
  return String(w || V2_WALLET_CONTEXT_ || '');
}

// Appends any header columns added by a newer build onto an EXISTING sheet
// (e.g. LoanAdditions gained PersonID), so old spreadsheets stay compatible
// without a manual schema migration. No-ops when the headers already exist.
function ensureHeaderColumns_(sheet, headers) {
  var cols = Math.max(sheet.getLastColumn(), 1);
  var existing = sheet.getLastRow() >= 1 ? sheet.getRange(1, 1, 1, cols).getValues()[0] || [] : [];
  var present = {};
  for (var i = 0; i < existing.length; i++) present[String(existing[i])] = true;
  var add = [];
  for (var j = 0; j < headers.length; j++) {
    if (!present[String(headers[j])]) add.push([headers[j]]);
  }
  if (add.length) sheet.getRange(1, existing.length + 1, add.length, 1).setValues(add);
}

// Keep date cells as plain "yyyy-MM-dd" text: unless the column is formatted as
// text, Google Sheets silently converts a date-like string into a Date value
// and String(Date) becomes an unusable long text on read. Existing Date-valued
// cells are still normalized at read time by normDateStr_().
function setDateColumnsAsText_(sheet, columns) {
  try {
    for (var i = 0; i < columns.length; i++) {
      sheet.getRange(1, columns[i], sheet.getMaxRows(), 1).setNumberFormat("@");
    }
  } catch (e) { /* best effort */ }
}

function logAudit(username, action, target, details) {
  try {
    // Every field is formula-escaped: usernames/targets/details can carry
    // user-controlled text, and the audit sheet must never evaluate it.
    getAuditSheet_().appendRow([nowStr(),
      formulaSafeText_(String(username || "system")),
      formulaSafeText_(String(action || "")),
      formulaSafeText_(String(target || "")),
      formulaSafeText_(String(details || ""))]);
  } catch (e) { /* never let audit logging break a real action */ }
}

// ---------------- MIGRATION / SETUP (idempotent) ----------------

var DATABASE_READY_ = false;

// Legacy sheet names embed a currency code ("BDT_Personal_Transactions"), so
// the migration has to match a name against a currency code. It now reads the
// Currencies sheet rather than a hardcoded array, so a wallet sheet created
// before this change still migrates even if its code was later added.

function setupDatabase() {
  if (DATABASE_READY_) return;
  // V2: master control-plane setup only. Wallet sheets are initialized when
  // each wallet spreadsheet is provisioned (Wallets.gs ensureWalletSpreadsheet_).
  var ss = ss_();
  getUsersSheet_();
  getWalletsSheet_();
  getAuditSheet_();
  getCategoriesSheet_();
  getCurrenciesSheet_();
  getAccountTypesSheet_();
  ensureCurrenciesSeeded_();
  ensureAccountsSeeded_();
  getMasterOrCreateSheet_('WalletAccess', ['AccessID','Username','WalletID','CanAccess','GrantedBy','CreatedAt','UpdatedAt']);
  getMasterOrCreateSheet_('GlobalSettings', ['Key','Scope','ValueJSON','UpdatedBy','UpdatedAt']);
  getMasterOrCreateSheet_('SchemaMeta', ['Key','Value','UpdatedAt']);
  getMasterOrCreateSheet_('ProvisioningLog', ['OperationID','WalletID','Action','Status','Actor','Message','SpreadsheetID','DriveFileID','CreatedAt','UpdatedAt']);

  // V2: no hardcoded default categories. Admin configures categories via Settings/UI.
  getCategoriesSheet_();
  // Initial admin seeding (V2) - explicit, no silent swallow
  ensureInitialAdmin_(getUsersSheet_());
  DATABASE_READY_ = true;
  cachePut_("schema", "v2", "READY", CACHE_TTL);
}

// Cheap existence-ONLY check + rebuild for the 4 base sheets (fast path).
// Called from setupDatabase_ when schema/v2 is already READY (first 5-min
// window). Deliberately does NOT re-compare the full header arrays again
// (that is the whole point of the fast path) - but it MUST still recreate a
// genuinely-missing base sheet with fresh headers, because restore drops
// sheets and we never want a missing Users/Wallets to wedge every login.
// NOTE: this uses getOrCreateBaseSheetOnly_ (full headers), NOT
// ensureBaseSheetsExistOnly_ - both names appear in the audit; keep them
// in sync. Invalidation on any restore path is handled by the caller
// (Backup.gs) via cacheRemove_("schema","v2").
function ensureBaseSheetsExistOnly_(ss) {
  if (!ss) ss = ss_();
  // V2 master control-plane sheets only. Wallet data lives in per-wallet spreadsheets.
  var base = [
    ["Users", USER_HEADERS],
    ["WalletRegistry", WALLET_HEADERS],
    ["AuditLog", AUDIT_HEADERS],
    ["Categories", CATEGORY_HEADERS],
    ["Currencies", CURRENCY_HEADERS],
    ["AccountTypes", ACCOUNT_TYPE_HEADERS],
    ["WalletAccess", ['AccessID','Username','WalletID','CanAccess','GrantedBy','CreatedAt','UpdatedAt']],
    ["GlobalSettings", ['Key','Scope','ValueJSON','UpdatedBy','UpdatedAt']],
    ["SchemaMeta", ['Key','Value','UpdatedAt']],
  ];
  base.forEach(function (d) {
    if (!ss.getSheetByName(d[0])) {
      var sh = ss.insertSheet(d[0]);
      sh.appendRow(d[1]);
    }
  });
}
