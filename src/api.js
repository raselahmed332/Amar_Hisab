import { loadApiCache, saveApiCache } from "./utils/offlineDb.js";

// Backend URL configuration — exactly one source wins, never a silent
// fallback to a different endpoint:
//   1. VITE_API_URL (build-time; production / GitHub Actions repo variable)
//   2. localStorage "hisab_api_url" (explicit per-browser override, dev only
//      in practice; ignored — loudly, via setApiUrl — when VITE_API_URL is set)
// No legacy/hardcoded backend URL is bundled. If the winning value is missing
// or invalid, requests fail closed with a configuration error instead of
// silently trying the other source or a guessed endpoint. The URL is a public
// Apps Script /exec endpoint, not a secret; credentials travel in the request
// body over HTTPS and are never put in the URL.
const TOKEN_KEY = "hisab_token";
export const OFFLINE_SESSION_TOKEN = "offline-local-auth";
export function isOfflineSession() {
  try { return localStorage.getItem(TOKEN_KEY) === OFFLINE_SESSION_TOKEN; } catch { return false; }
}
const API_URL_KEY = "hisab_api_url";

export function isValidApiUrl(value) {
  const raw = String(value || "").trim();
  // Reject whitespace/control/backslash/quote injection and protocol-relative
  // or scheme-smuggled values before parsing (javascript:, data:, //evil).
  if (!raw || /[\s<>"'`\\\u0000-\u001f\u007f]/.test(raw)) return false;
  let parsed;
  try { parsed = new URL(raw); } catch { return false; }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  // No embedded credentials (phishing/authority confusion) and no fragment.
  if (parsed.username || parsed.password || parsed.hash) return false;
  const host = parsed.hostname.toLowerCase();
  if (!host) return false;
  const loopback = ["localhost", "127.0.0.1", "::1"].includes(host);
  if (parsed.protocol === "http:" && !loopback) return false;
  // https to a private/loopback/link-local address is never a real Apps
  // Script endpoint; refusing it blocks endpoint injection toward LAN
  // services from a tampered hisab_api_url. Local dev uses http://localhost.
  if (parsed.protocol === "https:" && (loopback || isPrivateHost_(host))) return false;
  return true;
}

function isPrivateHost_(host) {
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || a === 0 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127);
}

// True for genuine Google Apps Script endpoints. Custom https endpoints stay
// allowed (functionality preserved) but are flagged so UI/support can warn:
// CSP only permits non-Google origins when baked in via VITE_API_URL.
export function isAppsScriptApiUrl(value) {
  try {
    const u = new URL(String(value || "").trim());
    return u.protocol === "https:" &&
      (u.hostname === "script.google.com" || u.hostname === "script.googleusercontent.com");
  } catch { return false; }
}

function envApiUrl() {
  return String(
    (typeof import.meta !== "undefined" && import.meta.env && import.meta.env.VITE_API_URL) || "",
  ).trim();
}

function storedApiUrl() {
  return String(
    (typeof localStorage !== "undefined" ? localStorage.getItem(API_URL_KEY) : "") || "",
  ).trim();
}

// Which configuration source is in effect, for diagnostics/support. `source`
// is "env" (build-time VITE_API_URL), "localStorage" (explicit browser
// override), or "none". A stale localStorage value can never silently shadow
// a production build's endpoint, and an invalid winning value is reported
// as-is instead of falling back to the other source.
export function getApiConfig() {
  const env = envApiUrl();
  if (env) return { url: env, source: "env", valid: isValidApiUrl(env), appsScript: isAppsScriptApiUrl(env) };
  const stored = storedApiUrl();
  if (stored) return { url: stored, source: "localStorage", valid: isValidApiUrl(stored), appsScript: isAppsScriptApiUrl(stored) };
  return { url: "", source: "none", valid: false, appsScript: false };
}

// Explicit browser-side configuration mechanism (Admin can set this from the
// browser console without redeploying; VITE_API_URL remains the production
// build-time setting). Invalid values are rejected rather than stored, and
// storing an override that the build-time URL would silently ignore is
// refused so nobody believes they repointed the app when they did not.
export function setApiUrl(url) {
  const raw = String(url || "").trim();
  if (raw && !isValidApiUrl(raw)) {
    throw new Error("Invalid API URL. Use a full https:// Apps Script /exec URL.");
  }
  if (raw && envApiUrl()) {
    throw new Error(
      "VITE_API_URL is set at build time and takes precedence; a localStorage 'hisab_api_url' override would be ignored. Rebuild with the correct VITE_API_URL instead.",
    );
  }
  if (typeof localStorage === "undefined") return raw;
  if (raw) localStorage.setItem(API_URL_KEY, raw);
  else localStorage.removeItem(API_URL_KEY);
  return raw;
}

export function getApiUrl() {
  return getApiConfig().url;
}

function getApiUrl_() {
  const { url, source } = getApiConfig();
  if (!url) {
    throw new ApiError("Apps Script API URL is not configured. Set VITE_API_URL (build) or localStorage key 'hisab_api_url'.");
  }
  if (!isValidApiUrl(url)) {
    const where = source === "env" ? "VITE_API_URL" : "localStorage 'hisab_api_url'";
    throw new ApiError(
      `Apps Script API URL from ${where} is invalid. Set a full https://.../exec URL; no fallback endpoint will be used.`,
      "INVALID_API_URL",
    );
  }
  return url;
}

// The cache is namespaced per user. The signed-in username is held in memory
// only (the app deliberately does not persist the user object), and is set
// right after login so endpoints that derive the caller from the session token
// (shop ledgers) can still be cached per user.
let apiCacheUsername = "";

export function setApiCacheUser(username) {
  apiCacheUsername = typeof username === "string" ? username.trim() : "";
}

// Backend error codes that mean "this browser is no longer authenticated".
// Backend error codes that indicate the current session is no longer valid.
export const AUTH_FAILURE_CODES = ["SESSION_EXPIRED", "INVALID_SESSION", "AUTH_REQUIRED"];

// Notified whenever the backend reports the stored token is dead, so the app can
// drop the session and return to the login screen from one place.
const authFailureListeners = new Set();

export function onAuthFailure(listener) {
  authFailureListeners.add(listener);
  return () => authFailureListeners.delete(listener);
}

function notifyAuthFailure(code) {
  localStorage.removeItem(TOKEN_KEY);
  authFailureListeners.forEach((fn) => {
    try { fn(code); } catch (e) { /* a bad listener must not break the request */ }
  });
}

class ApiError extends Error {
  constructor(message, code, status = 0, transport = false) {
    super(message);
    this.name = "ApiError";
    this.code = code || null;
    // HTTP status when the server answered at all; 0 means no usable response.
    this.status = Number(status) || 0;
    // A transport/parse failure is a connectivity problem, not a rejection by
    // the backend, so an encrypted read cache may be used instead.
    this.transport = !!transport;
  }
}

// Username + password authentication replaces the UI's PIN concept. The server
// still accepts the legacy credential format while a safe migration is in place,
// but the app surface itself must not present a PIN-only login option.

// Credential policy - mirror of backend/Users.gs normalizePin_(). The server
// remains authoritative and re-checks each credential before accepting it.
// Keep the bounds in step with the server-side migration while the staged
// switch to password semantics is still in progress.
// Existing credentials may be as short as 4 (login / current-PIN checks must
// keep accepting them), but every NEW credential (create user, reset, change)
// must be at least 6. Backend enforces the same split.
const MIN_EXISTING_PASSWORD_LENGTH = 4;
const MIN_PASSWORD_LENGTH = 6;
const MAX_PASSWORD_LENGTH = 20;
export const MIN_PIN_LENGTH = MIN_PASSWORD_LENGTH;
export const MAX_PIN_LENGTH = MAX_PASSWORD_LENGTH;

// Returns the credential the server would actually store, or null when it would
// be refused. Trimming is important because the server trims before hashing, so
// a user can type the same credential with stray outer whitespace on different
// screens and the server still resolves it to the same value.
function normalizeCredential_(password, minLength) {
  if (typeof password !== 'string') return null;
  if (password.split('').some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 32 || code === 127;
  })) return null;
  const trimmed = password.trim();
  if (trimmed.length < minLength || trimmed.length > MAX_PASSWORD_LENGTH) return null;
  return trimmed;
}

// For setting a NEW credential: minimum 6.
function normalizePasswordInput(password) {
  return normalizeCredential_(password, MIN_PASSWORD_LENGTH);
}

export function normalizePinInput(pin) {
  return normalizePasswordInput(pin);
}

// For verifying an EXISTING credential (login, current-PIN check): legacy
// 4-5 character PINs remain acceptable so nobody is locked out by the raise.
function normalizeExistingPasswordInput(password) {
  return normalizeCredential_(password, MIN_EXISTING_PASSWORD_LENGTH);
}

export function normalizeExistingPinInput(pin) {
  return normalizeExistingPasswordInput(pin);
}

function resolveCacheUsername(options = {}, params = []) {
  const explicit = typeof options.username === "string" ? options.username.trim() : "";
  if (explicit) return explicit;
  if (apiCacheUsername) return apiCacheUsername;
  // Last resort: the first string argument is the caller on most read actions.
  for (const value of params) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

// Cache-first read for pages that render instantly from the encrypted cache
// and refresh in the background. Returns the cached response data or null;
// never touches the network and never throws.
export async function readApiCache(action, params = [], username) {
  const cacheUser = resolveCacheUsername({ username }, params);
  if (!cacheUser) return null;
  try {
    const cached = await loadApiCache(cacheUser, action, params);
    return cached ? { ...cached.data, offline: true, cachedAt: cached.cachedAt } : null;
  } catch { return null; }
}

// A cache fallback is only allowed for connectivity/transport problems. An
// explicit backend rejection (permission denied, invalid request, dead
// session, ...) must reach the caller so the backend stays authoritative.
function canUseOfflineCache(error) {
  if (!error) return false;
  if (AUTH_FAILURE_CODES.includes(error.code)) return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  if (error.name === "AbortError" || error.transport) return true;
  if (error instanceof ApiError) return !error.status || error.status >= 500;
  return error.name === "TypeError";
}

async function callApi(action, params = [], options = {}) {
  const usesCache = options && options.cache === true;
  const cacheUser = usesCache ? resolveCacheUsername(options, params) : "";
  // Offline-password session: the placeholder token is not a server session.
  // Sending it (e.g. getLoans/getSavingsPlans after offline login, or
  // validateSession when connectivity returns) returns AUTH_REQUIRED and
  // force-logged the user out. Serve encrypted cache instead; uncached
  // actions fail as offline/transport, never as an auth failure.
  if (action !== "login" && localStorage.getItem(TOKEN_KEY) === OFFLINE_SESSION_TOKEN) {
    if (usesCache && cacheUser) {
      try {
        const cached = await loadApiCache(cacheUser, action, params);
        if (cached) return { ...cached.data, offline: true, cachedAt: cached.cachedAt };
      } catch { /* fall through to offline error */ }
    }
    throw new ApiError("অফলাইন সেশনে সার্ভারের ডেটা পাওয়া যাবে না। অনলাইনে লগইন করুন।", "OFFLINE_SESSION", 0, true);
  }
  const apiUrl = getApiUrl_();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const res = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" }, // avoids CORS preflight
      // The server derives the signed-in user from this short-lived session token.
      // Never send a username as proof of identity.
      signal: controller.signal,
      body: JSON.stringify({ action, params, token: localStorage.getItem(TOKEN_KEY) || "" }),
    });
    if (!res.ok) throw new ApiError("Network error: " + res.status, null, res.status);
    let data;
    try {
      data = await res.json();
    } catch (parseError) {
      // Apps Script occasionally returns HTTP 200 with an HTML body
      // (login redirect / error page); surface a friendly error, not a raw
      // SyntaxError, so login screens don't print "Unexpected token...".
      throw new ApiError(
        "সার্ভার থেকে অজানা প্রতিক্রিয়া পেয়েছি। কিছুক্ষণ পর আবার চেষ্টা করুন।",
        null,
        0,
        true,
      );
    }
    // A dead session must not be left in localStorage, and every caller gets a
    // typed error carrying the code so it can react without string matching.
    if (data && data.status === "ERROR" && AUTH_FAILURE_CODES.includes(data.code)) {
      if (action !== "login") notifyAuthFailure(data.code);
      throw new ApiError(data.message || "সেশন শেষ হয়েছে। আবার লগইন করুন।", data.code);
    }
    if (usesCache && cacheUser && data && data.status === "SUCCESS") {
      // Await so the last-known-good response is durable before the screen
      // closes; a cache write failure must never fail the live request.
      try {
        await saveApiCache(cacheUser, action, params, data);
      } catch {
        // Read caching is best-effort.
      }
    }
    return data;
  } catch (err) {
    let normalized = err;
    if (err && err.name === "AbortError") {
      normalized = new ApiError(
        "সার্ভারে উত্তর দিতে অনেক সময় লাগছে। ইন্টারনেট সংযোগ ঠিক আছে কিনা দেখে আবার চেষ্টা করুন।",
        null,
        0,
        true,
      );
    }
    if (usesCache && cacheUser && canUseOfflineCache(normalized)) {
      try {
        const cached = await loadApiCache(cacheUser, action, params);
        if (cached) {
          // The caller can tell the data is not live and show a hint instead of
          // pretending the server answered.
          return { ...cached.data, offline: true, cachedAt: cached.cachedAt };
        }
      } catch {
        // A cache read failure falls through to the original error.
      }
    }
    throw normalized;
  } finally {
    clearTimeout(timer);
  }
}

// Used by the offline queue's single-operation fallback so it can send the
// exact same { action, params } pair the batched path would send. Not a public
// escape hatch for new features: normal modules keep using the typed methods
// below, which document their own argument order.
export function sendApiRequest(action, params = []) {
  return callApi(action, params);
}

export const api = {
  // Auth
  login: (username, pin) => callApi("login", [username, pin]),
  // Startup handshake: re-checks the stored token against the backend and
  // returns the authoritative user/permission payload.
  validateSession: () => callApi("validateSession", []),
  // Fast login: { months: 3 } returns recent transactions only plus
  // authoritative walletSummaries + transactionsMeta (older history paged).
  getInitialData: (username, options) =>
    callApi("getInitialData", options ? [username, options] : [username]),
  // Older transaction page for one wallet (cursor = oldest loaded row).
  // Accepts (username, opts) or a single opts object; caller is bound
  // server-side from the session token either way.
  getTransactionsPage: (username, opts) => {
    const o = username && typeof username === "object" ? username : (opts || {});
    const u = typeof username === "string" ? username : undefined;
    return callApi("getTransactionsPage", [u || null, o], { cache: true, username: u });
  },

  // Transactions
  addTransaction: (data) => callApi("addTransaction", [data]),
  updateTransaction: (data, adminUsername) => callApi("updateTransaction", [data, adminUsername]),
  // walletId is optional but recommended (faster + matches new backend signature)
  deleteTransaction: (id, walletId, adminUsername, requestId) => callApi("deleteTransaction", [id, walletId, adminUsername, requestId]),
  getTransferPair: (id, walletId, username) => callApi("getTransferPair", [id, walletId, username], { cache: true, username }),

  // Offline queue batch replay. `operations` is [{ id, action, params }].
  // The server executes them in order and returns one result per id; the caller
  // is derived from the session token, never from this payload.
  syncBatch: (operations) => callApi("syncBatch", [operations]),

  // Wallets
  getAllWallets: (username) => callApi("getAllWallets", [username], { cache: true, username }),
  addWallet: (walletName, currency, initialAccounts) =>
    callApi("addWallet", [walletName, currency, null, null, null, initialAccounts]),
  updateWallet: (walletId, newName, newStatus, adminUsername) =>
    callApi("updateWallet", [walletId, newName, newStatus, adminUsername]),
  deleteWallet: (walletId, adminUsername) => callApi("deleteWallet", [walletId, adminUsername]),
  // Admin-only on the backend; completes provisioning for Failed/Provisioning
  // wallets. initialAccounts may be omitted to reuse the recorded accounts.
  retryWalletProvisioning: (walletId, adminUsername, initialAccounts) =>
    callApi("retryWalletProvisioning", [walletId, adminUsername, initialAccounts || null]),
  checkWalletHasTransactions: (walletId, username) => callApi("checkWalletHasTransactions", [walletId, username]),

  // Reports
  getReport: (username, walletId, period, periodValue) => callApi("getReport", [username, walletId, period, periodValue], { cache: true, username }),

  // Loans / Hawlat
  getLoans: (username, type, opts) => callApi("getLoans", [username, type, opts], { cache: true, username }),
  getLoansCached: (username, type, opts) => readApiCache("getLoans", [username, type, opts], username),
  getLoanDetails: (username, loanId) => callApi("getLoanDetails", [username, loanId], { cache: true, username }),
  getPersonActiveLoans: (username, identity) => callApi("getPersonActiveLoans", [username, identity], { cache: true, username }),
  addLoan: (data) => callApi("addLoan", [data]),
  updateLoan: (data, adminUsername) => callApi("updateLoan", [data, adminUsername]),
  deleteLoan: (loanId, adminUsername) => callApi("deleteLoan", [loanId, adminUsername]),
  addLoanRepayment: (data) => callApi("addLoanRepayment", [data]),
  // Both require MANAGE_LOAN_TRANSACTIONS on the server. The repayment wallet is
  // locked to the wallet it was recorded in, so only amount/date/account may change.
  updateLoanRepayment: (data, adminUsername) => callApi("updateLoanPayment", [data, adminUsername]),
  deleteLoanRepayment: (paymentId, adminUsername) => callApi("deleteLoanPayment", [paymentId, adminUsername]),
  addLoanAddition: (data) => callApi("addLoanAddition", [data]),
  editLoanAddition: (data, adminUsername) => callApi("editLoanAddition", [data, adminUsername]),
  deleteLoanAddition: (additionId, adminUsername) => callApi("deleteLoanAddition", [additionId, adminUsername]),

  // Savings
  getSavingsPlans: (username, type, opts) => callApi("getSavingsPlans", [username, type, opts], { cache: true, username }),
  getSavingsPlansCached: (username, type, opts) => readApiCache("getSavingsPlans", [username, type, opts], username),
  getSavingsPlanDetails: (planId, username) => callApi("getSavingsPlanDetails", [planId, username], { cache: true, username }),
  createSavingsPlan: (data) => callApi("createSavingsPlan", [data]),
  updateSavingsPlan: (data, adminUsername) => callApi("updateSavingsPlan", [data, adminUsername]),
  deleteSavingsPlan: (planId, adminUsername) => callApi("deleteSavingsPlan", [planId, adminUsername]),
  addSavingsGroupMember: (data) => callApi("addSavingsGroupMember", [data]),
  updateSavingsGroupMember: (data, adminUsername) => callApi("updateSavingsGroupMember", [data, adminUsername]),
  removeSavingsGroupMember: (memberId, adminUsername) => callApi("removeSavingsGroupMember", [memberId, adminUsername]),
  setSavingsGroupRecipientOrder: (data) => callApi("setSavingsGroupRecipientOrder", [data]),
  recordSavingsGroupContribution: (data) => callApi("recordSavingsGroupContribution", [data]),
  recordSavingsGroupPayout: (data) => callApi("recordSavingsGroupPayout", [data]),
  generateSavingsFixedInstallments: (data) => callApi("generateSavingsFixedInstallments", [data]),
  addSavingsFixedPayment: (data) => callApi("addSavingsFixedPayment", [data]),
  closeSavingsFixedPlan: (data) => callApi("closeSavingsFixedPlan", [data]),
  addSavingsFlexDeposit: (data) => callApi("addSavingsFlexDeposit", [data]),
  closeSavingsFlexPlan: (data) => callApi("closeSavingsFlexPlan", [data]),
  addSavingsFlexWithdrawal: (data) => callApi("addSavingsFlexWithdrawal", [data]),
  deleteSavingsFlexTransaction: (txnId, type, adminUsername) => callApi("deleteSavingsFlexTransaction", [txnId, type, adminUsername]),

  // Shop credit ledger
  getShopLedgers: () => callApi("getShopLedgers", [null], { cache: true }),
  getShopLedgersCached: () => readApiCache("getShopLedgers", [null]),
  getShopLedgerDetails: (shopId) => callApi("getShopLedgerDetails", [shopId, null], { cache: true }),
  getShopLedgerReport: (shopId, month) => callApi("getShopLedgerReport", [shopId, month, null], { cache: true }),
  createShopLedger: (data) => callApi("createShopLedger", [data, null]),
  updateShopLedger: (shopId, data) => callApi("updateShopLedger", [shopId, data, null]),
  setShopLedgerStatus: (shopId, data) => callApi("setShopLedgerStatus", [shopId, data, null]),
  addShopMarket: (shopId, data) => callApi("addShopMarket", [shopId, data, null]),
  updateShopMarket: (marketId, data) => callApi("updateShopMarket", [marketId, data, null]),
  deleteShopMarket: (marketId, data) => callApi("deleteShopMarket", [marketId, data, null]),
  addShopPayment: (shopId, data) => callApi("addShopPayment", [shopId, data, null]),
  updateShopPayment: (paymentId, data) => callApi("updateShopPayment", [paymentId, data, null]),
  deleteShopPayment: (paymentId, data) => callApi("deleteShopPayment", [paymentId, data, null]),

  // Accounts (types + per-wallet financial accounts)
  getAccountTypes: (username) => callApi("getAccountTypes", [username], { cache: true, username }),
  getFinancialAccounts: (username, walletId) => callApi("getFinancialAccounts", [username, walletId], { cache: true, username }),
  addAccountType: (data, adminUsername) => callApi("addAccountType", [data, adminUsername]),
  updateAccountType: (accountTypeId, data, adminUsername) => callApi("updateAccountType", [accountTypeId, data, adminUsername]),
  deleteAccountType: (accountTypeId, adminUsername) => callApi("deleteAccountType", [accountTypeId, adminUsername]),
  addFinancialAccount: (data, adminUsername) => callApi("addFinancialAccount", [data, adminUsername]),
  updateFinancialAccount: (accountId, data, adminUsername) => callApi("updateFinancialAccount", [accountId, data, adminUsername]),
  deleteFinancialAccount: (accountId, data, adminUsername) => callApi("deleteFinancialAccount", [accountId, data, adminUsername]),

  // Currencies
  getCurrencies: (username) => callApi("getCurrencies", [username], { cache: true, username }),
  addCurrency: (data, adminUsername) => callApi("addCurrency", [data, adminUsername]),
  updateCurrency: (code, data, adminUsername) => callApi("updateCurrency", [code, data, adminUsername]),
  deleteCurrency: (code, adminUsername) => callApi("deleteCurrency", [code, adminUsername]),

  // Users
  addUser: (fullName, username, pin, role, permissions, walletAccess, adminUsername) =>
    callApi("addUser", [fullName, username, pin, role, permissions, walletAccess, adminUsername]),
  updateUser: (username, fullName, role, adminUsername) => callApi("updateUser", [username, fullName, role, adminUsername]),
  deleteUser: (username, adminUsername) => callApi("deleteUser", [username, adminUsername]),
  setUserStatus: (username, status, adminUsername) => callApi("setUserStatus", [username, status, adminUsername]),
  updateUserPermissions: (username, permissions, adminUsername) => callApi("updateUserPermissions", [username, permissions, adminUsername]),
  updateUserWalletAccess: (username, walletAccess, adminUsername) => callApi("updateUserWalletAccess", [username, walletAccess, adminUsername]),
  resetPin: (username, newPin, adminUsername) => callApi("resetPin", [username, newPin, adminUsername]),
  updateUserProfile: (data) => callApi("updateUserProfile", [data]),

  // Backup
  importBackup: (backup, adminUsername) => callApi("importBackup", [backup, adminUsername]),
  getBackupData: (username) => callApi("getBackupData", [username]),
  logout: () => callApi("logout", []),

  // Categories
  getCategories: (username) => callApi("getCategories", [username], { cache: true, username }),
  addCategory: (name, type, adminUsername) => callApi("addCategory", [name, type, adminUsername]),
  updateCategory: (categoryId, data, adminUsername) => callApi("updateCategory", [categoryId, data, adminUsername]),
  deleteCategory: (categoryId, adminUsername) => callApi("deleteCategory", [categoryId, adminUsername]),

  // Audit log
  getAuditLog: (username, opts) => callApi("getAuditLog", [username, opts]),
  runAuditCleanup: (username) => callApi("runAuditCleanup", [username]),
  findBrokenTransferPairs: (username) => callApi("findBrokenTransferPairs", [username]),
};

export const session = {
  save: (token) => localStorage.setItem(TOKEN_KEY, token),
  clear: () => localStorage.removeItem(TOKEN_KEY),
  exists: () => !!localStorage.getItem(TOKEN_KEY),
  get: () => localStorage.getItem(TOKEN_KEY),
};

// Actions automatically granted to any user who has access to at least one
// wallet. Never shown as grantable checkboxes.
export const DEFAULT_WALLET_ACTIONS = [
  "VIEW_DASHBOARD", "ADD_EXPENSE", "BANK_OPERATIONS",
  "VIEW_TRANSACTIONS", "VIEW_REPORTS", "VIEW_LOANS",
  "LOAN_GIVE", "LOAN_TAKE", "LOAN_PAYMENT",
  "VIEW_SAVINGS", "SAVINGS_GROUP", "SAVINGS_FIXED", "SAVINGS_FLEXIBLE",
  "VIEW_SHOP_LEDGER",
];

// Actions an Admin may additionally grant to a Sub-Admin/User.
const ADDITIONAL_PERMISSIONS = [
  "ADD_INCOME", "TRANSFER_MONEY", "MANAGE_TRANSACTIONS",
  "ADD_WALLET", "EDIT_WALLET", "MANAGE_WALLET_STATUS",
  "MANAGE_LOANS", "MANAGE_LOAN_TRANSACTIONS",
  "MANAGE_SAVINGS", "MANAGE_SAVINGS_TRANSACTIONS",
  "ADD_USER", "EDIT_USER", "DELETE_USER", "MANAGE_USER_PERMISSIONS",
  "BACKUP_RESTORE", "VIEW_AUDIT_LOG", "MANAGE_CATEGORIES",
  "MANAGE_SHOP_LEDGER", "ADD_MARKET_RECORD", "EDIT_MARKET_RECORD", "DELETE_MARKET_RECORD",
  "ADD_SHOP_PAYMENT", "EDIT_SHOP_PAYMENT", "DELETE_SHOP_PAYMENT", "VIEW_SHOP_REPORTS",
];

// Reserved for the Admin role — never grantable to non-Admins.
// MANAGE_CURRENCIES is here, not in ADDITIONAL_PERMISSIONS: a currency row
// decides what an entire wallet can hold, so it stays Admin-only. Mirrors
// ADMIN_ONLY_ACTIONS in backend/Database.gs.
const ADMIN_ONLY_ACTIONS = [
  "CHANGE_USER_ROLE", "CHANGE_USER_PASSWORD", "CREATE_ADMIN", "MANAGE_CURRENCIES",
  "MANAGE_ACCOUNTS",
];

export const GRANTABLE_PERMISSIONS = ADDITIONAL_PERMISSIONS;

export const PERMISSION_LABELS = {
  // Defaults (auto via wallet access)
  VIEW_DASHBOARD: "ড্যাশবোর্ড দেখা",
  ADD_EXPENSE: "খরচ যোগ করা",
  BANK_OPERATIONS: "ব্যাংক অপারেশন (একই Wallet-এর অ্যাকাউন্টে স্থানান্তর)",
  VIEW_TRANSACTIONS: "লেনদেন দেখা",
  VIEW_REPORTS: "রিপোর্ট দেখা",
  VIEW_LOANS: "হাওলাত দেখা",
  LOAN_GIVE: "হাওলাত দেয়া",
  LOAN_TAKE: "হাওলাত নেয়া",
  LOAN_PAYMENT: "হাওলাতের ফেরত",
  VIEW_SAVINGS: "সঞ্চয় দেখা",
  SAVINGS_GROUP: "গ্রুপ সঞ্চয়",
  SAVINGS_FIXED: "মেয়াদি সঞ্চয়",
  SAVINGS_FLEXIBLE: "নমনীয় সঞ্চয়",
  VIEW_SHOP_LEDGER: "দোকানের বাকির খাতা দেখা",
  // Grantable (additional)
  ADD_INCOME: "আয় যোগ করা",
  TRANSFER_MONEY: "ট্রান্সফার করা",
  MANAGE_TRANSACTIONS: "লেনদেন এডিট/ডিলিট করা",
  ADD_WALLET: "Wallet যোগ করা",
  EDIT_WALLET: "Wallet এডিট করা",
  MANAGE_WALLET_STATUS: "Wallet ডিলিট/ডিঅ্যাকটিভেট করা",
  MANAGE_LOANS: "হাওলাত এডিট/ডিলিট করা",
  MANAGE_LOAN_TRANSACTIONS: "হাওলাতের ফেরত এডিট/ডিলিট করা",
  MANAGE_SAVINGS: "সঞ্চয় এডিট/ডিলিট করা",
  MANAGE_SAVINGS_TRANSACTIONS: "সঞ্চয়ের লেনদেন এডিট/ডিলিট করা",
  ADD_USER: "ইউজার যোগ করা",
  EDIT_USER: "ইউজার এডিট করা",
  DELETE_USER: "ইউজার ডিলিট করা",
  MANAGE_USER_PERMISSIONS: "Permission ও Wallet Access ম্যানেজ করা",
  BACKUP_RESTORE: "ব্যাকআপ / রিস্টোর করা",
  VIEW_AUDIT_LOG: "Audit Log দেখা",
  MANAGE_CATEGORIES: "ক্যাটাগরি ম্যানেজ করা",
  MANAGE_SHOP_LEDGER: "দোকানের খাতা তৈরি/এডিট/বন্ধ করা",
  ADD_MARKET_RECORD: "বাজার রেকর্ড যোগ করা",
  EDIT_MARKET_RECORD: "বাজার রেকর্ড এডিট করা",
  DELETE_MARKET_RECORD: "বাজার রেকর্ড বাদ দেওয়া",
  ADD_SHOP_PAYMENT: "দোকানের পেমেন্ট যোগ করা",
  EDIT_SHOP_PAYMENT: "দোকানের পেমেন্ট এডিট করা",
  DELETE_SHOP_PAYMENT: "দোকানের পেমেন্ট বাদ দেওয়া",
  VIEW_SHOP_REPORTS: "দোকানের মাসিক রিপোর্ট দেখা",
  MANAGE_CURRENCIES: "কারেন্সি ম্যানেজ করা",
  MANAGE_ACCOUNTS: "অ্যাকাউন্ট ম্যানেজ করা",
  // Admin-only
  CHANGE_USER_ROLE: "ইউজার Role পরিবর্তন",
  CHANGE_USER_PASSWORD: "ইউজার PIN রিসেট",
  CREATE_ADMIN: "Admin তৈরি করা",
};
