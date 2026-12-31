// ============================================================
// মাই হিসাব — BACKEND ROUTER
// ============================================================
// All business logic is split across:
//   Auth.gs, Database.gs, Cache.gs, Wallets.gs, Users.gs,
//   Transactions.gs, Reports.gs, Audit.gs, Backup.gs
// This file contains ONLY the doPost/doGet router, the ALLOWED_ACTIONS
// mapping, and bindCallerToParams_ (the parameter-injection layer that
// enforces server-side identity — the browser-supplied username is
// never trusted).
// ============================================================

var ALLOWED_ACTIONS = {
  login: loginUserAction,
  logout: revokeSession_,
  // Startup handshake: re-checks the stored token and returns the
  // authoritative user/permission payload from the backend.
  validateSession: validateSession,
  getInitialData: getInitialData,

  addTransaction: addTransaction,
  updateTransaction: updateTransaction,
  deleteTransaction: deleteTransaction,
  getTransactions: getTransactionsAction,
  getTransactionsPage: getTransactionsPage,
  getTransferPair: getTransferPair,
  // Durable offline queue replay: several already-authorized mutations in one
  // request, each with its own result. See syncBatchAction below.
  syncBatch: syncBatchAction,

  getWallets: getWalletsAction,
  getAllWallets: getAllWalletsAction,
  addWallet: addWallet,
  retryWalletProvisioning: retryWalletProvisioning,
  updateWallet: updateWallet,
  deleteWallet: deleteWallet,
  checkWalletHasTransactions: checkWalletHasTransactions,

  getReport: getReport,

  getCategories: getCategories,
  addCategory: addCategory,
  updateCategory: updateCategory,
  deleteCategory: deleteCategory,

  getCurrencies: getCurrencies,
  addCurrency: addCurrency,
  updateCurrency: updateCurrency,
  deleteCurrency: deleteCurrency,

  getAccountTypes: getAccountTypes,
  addAccountType: addAccountType,
  updateAccountType: updateAccountType,
  deleteAccountType: deleteAccountType,
  getFinancialAccounts: getFinancialAccounts,
  addFinancialAccount: addFinancialAccount,
  updateFinancialAccount: updateFinancialAccount,
  deleteFinancialAccount: deleteFinancialAccount,

  getAuditLog: getAuditLogAction,
  // runAuditCleanupAction manages its own shared script lock.
  runAuditCleanup: runAuditCleanupAction,
  findBrokenTransferPairs: findBrokenTransferPairs,

  addUser: addUser,
  updateUser: updateUser,
  deleteUser: deleteUser,
  setUserStatus: setUserStatus,
  changeUserRole: changeUserRole,
  updateUserPermissions: updateUserPermissions,
  updateUserWalletAccess: updateUserWalletAccess,
  updateUserProfile: updateUserProfile,
  resetPin: resetPin,

  importBackup: importBackup,
  getBackupData: getBackupData,

  getLoans: getLoans,
  getLoanDetails: getLoanDetails,
  getPersonActiveLoans: getPersonActiveLoans,
  addLoan: addLoan,
  updateLoan: updateLoan,
  deleteLoan: deleteLoan,
  addLoanRepayment: addLoanRepayment,
  updateLoanPayment: updateLoanPayment,
  deleteLoanPayment: deleteLoanPayment,
  addLoanAddition: addLoanAddition,
  editLoanAddition: editLoanAddition,
  deleteLoanAddition: deleteLoanAddition,

  // Savings
  getSavingsPlans: getSavingsPlans,
  getSavingsPlanDetails: getSavingsPlanDetails,
  createSavingsPlan: createSavingsPlan,
  updateSavingsPlan: updateSavingsPlan,
  deleteSavingsPlan: deleteSavingsPlan,
  addSavingsGroupMember: addSavingsGroupMember,
  updateSavingsGroupMember: updateSavingsGroupMember,
  removeSavingsGroupMember: removeSavingsGroupMember,
  setSavingsGroupRecipientOrder: setSavingsGroupRecipientOrder,
  recordSavingsGroupContribution: recordSavingsGroupContribution,
  recordSavingsGroupPayout: recordSavingsGroupPayout,
  generateSavingsFixedInstallments: generateSavingsFixedInstallments,
  addSavingsFixedPayment: addSavingsFixedPayment,
  closeSavingsFixedPlan: closeSavingsFixedPlan,
  addSavingsFlexDeposit: addSavingsFlexDeposit,
  addSavingsFlexWithdrawal: addSavingsFlexWithdrawal,
  closeSavingsFlexPlan: closeSavingsFlexPlan,
  deleteSavingsFlexTransaction: deleteSavingsFlexTransaction,

  getShopLedgers: getShopLedgers,
  getShopLedgerDetails: getShopLedgerDetails,
  getShopLedgerReport: getShopLedgerReport,
  createShopLedger: createShopLedger,
  updateShopLedger: updateShopLedger,
  setShopLedgerStatus: setShopLedgerStatus,
  addShopMarket: addShopMarket,
  updateShopMarket: updateShopMarket,
  deleteShopMarket: deleteShopMarket,
  addShopPayment: addShopPayment,
  updateShopPayment: updateShopPayment,
  deleteShopPayment: deleteShopPayment,
};

function loginUserAction(username, password) {
  return loginUser(username, password);
}
function getTransactionsAction(username, opts) {
  return getTransactions(username, opts || {});
}
function getWalletsAction(username) {
  return { status: "SUCCESS", wallets: getWallets(username) };
}
function getAllWalletsAction(username) {
  return getAllWallets(username);
}

// ------------------------------------------------------------
// OFFLINE QUEUE REPLAY (BATCH)
// ------------------------------------------------------------
// The client drains its durable queue through this action. Each operation is
// re-validated and re-authorized exactly like a direct call:
//   * the action must be in the replay allow-list below,
//   * its params must match that action's schema,
//   * the caller is bound from the session token, never from the request,
//   * the business function performs its own permission/wallet checks.
// A failure in one operation is reported for that operation only; the rest of
// the batch still runs. Response shape:
//   { status: "SUCCESS", results: [{ id, status, result | code, message }] }
// Idempotency stays in the individual handlers (requestId/clientId), so a
// retried batch cannot duplicate a transaction, loan payment or savings entry.
// Verified: no user-management, PIN, backup, currency, category, account-type
// or audit action is in SYNC_BATCH_ACTIONS, and each replayed op is
// re-authorized by its handler under the session-bound caller.
// Administrative actions (users, currencies, categories, account types, backup,
// audit) are intentionally NOT batchable: they are not part of the offline
// finance queue and must stay deliberate, online-only operations.
var SYNC_BATCH_MAX_OPS = 40;

var SYNC_BATCH_ACTIONS = {
  addTransaction: true, updateTransaction: true, deleteTransaction: true,
  addWallet: true, retryWalletProvisioning: true, updateWallet: true, deleteWallet: true,
  addLoan: true, updateLoan: true, deleteLoan: true,
  addLoanRepayment: true, updateLoanPayment: true, deleteLoanPayment: true,
  addLoanAddition: true, editLoanAddition: true, deleteLoanAddition: true,
  createSavingsPlan: true, updateSavingsPlan: true, deleteSavingsPlan: true,
  addSavingsGroupMember: true, updateSavingsGroupMember: true, removeSavingsGroupMember: true,
  setSavingsGroupRecipientOrder: true, recordSavingsGroupContribution: true, recordSavingsGroupPayout: true,
  generateSavingsFixedInstallments: true, addSavingsFixedPayment: true, closeSavingsFixedPlan: true,
  addSavingsFlexDeposit: true, addSavingsFlexWithdrawal: true, closeSavingsFlexPlan: true,
  deleteSavingsFlexTransaction: true,
  createShopLedger: true, updateShopLedger: true, setShopLedgerStatus: true,
  addShopMarket: true, updateShopMarket: true, deleteShopMarket: true,
  addShopPayment: true, updateShopPayment: true, deleteShopPayment: true,
};

function syncBatchAction(operations, caller) {
  if (!Array.isArray(operations) || !operations.length) {
    return errCode_(ERR.INVALID_PARAMS, "syncBatch requires a non-empty operations array.");
  }
  if (operations.length > SYNC_BATCH_MAX_OPS) {
    return errCode_(ERR.INVALID_PARAMS, "syncBatch accepts at most " + SYNC_BATCH_MAX_OPS + " operations.");
  }
  if (!caller) return errCode_(ERR.AUTH_REQUIRED, "A session is required to replay queued operations.");

  var seenIds = {};
  var results = [];

  for (var i = 0; i < operations.length; i++) {
    var op = operations[i];
    var id = op && op.id !== undefined && op.id !== null ? String(op.id) : "";
    var item = { id: id };

    if (!id) {
      item.status = "ERROR";
      item.code = ERR.INVALID_PARAMS;
      item.message = "Each batch operation needs an id.";
      results.push(item);
      continue;
    }
    var idKey = "k:" + id;
    if (Object.prototype.hasOwnProperty.call(seenIds, idKey)) {
      item.status = "ERROR";
      item.code = ERR.INVALID_PARAMS;
      item.message = "Duplicate operation id in this batch: " + id;
      results.push(item);
      continue;
    }
    seenIds[idKey] = true;

    var action = op ? op.action : null;
    var fn = typeof action === "string" && Object.prototype.hasOwnProperty.call(SYNC_BATCH_ACTIONS, action)
      ? ALLOWED_ACTIONS[action]
      : null;
    var schema = typeof action === "string" ? ACTION_PARAM_SCHEMAS[action] : null;
    if (typeof fn !== "function" || !schema) {
      item.status = "ERROR";
      item.code = ERR.UNKNOWN_ACTION;
      item.message = "This operation is not allowed in a sync batch: " + String(action);
      results.push(item);
      continue;
    }

    var params = op.params;
    if (params === undefined || params === null) params = [];
    var paramError = validateActionParams_(action, params, schema);
    if (paramError) {
      item.status = "ERROR";
      item.code = paramError.code || ERR.INVALID_PARAMS;
      item.message = paramError.message || "Invalid params.";
      results.push(item);
      continue;
    }

    var result;
    try {
      var bound = bindCallerToParams_(action, params, caller);
      result = fn.apply(null, bound);
    } catch (err) {
      // Never echo arguments: a payload may contain a note or a name.
      console.error("syncBatch operation failed [" + action + "]: " + (err && err.message ? err.message : "unknown"));
      result = errCode_(ERR.INVALID_REQUEST, "The queued operation could not be processed.");
    }

    if (result && result.status === "SUCCESS") {
      item.status = "SUCCESS";
      item.result = result;
    } else {
      item.status = "ERROR";
      item.code = result && result.code ? result.code : ERR.INVALID_REQUEST;
      item.message = result && result.message ? result.message : "The queued operation was rejected.";
    }
    results.push(item);
  }

  return { status: "SUCCESS", results: results };
}

var MUTATING_ACTIONS = {
  addTransaction: true, updateTransaction: true, deleteTransaction: true,
  addWallet: true, retryWalletProvisioning: true, updateWallet: true, deleteWallet: true,
  addUser: true, updateUser: true, deleteUser: true, setUserStatus: true,
  changeUserRole: true, updateUserPermissions: true, updateUserWalletAccess: true,
  updateUserProfile: true, resetPin: true,
  importBackup: true,
  addLoan: true, updateLoan: true, deleteLoan: true,
  addLoanRepayment: true, updateLoanPayment: true, deleteLoanPayment: true,
  addLoanAddition: true, editLoanAddition: true, deleteLoanAddition: true,
  addCategory: true, updateCategory: true, deleteCategory: true,
  addCurrency: true, updateCurrency: true, deleteCurrency: true,
  addAccountType: true, updateAccountType: true, deleteAccountType: true,
  addFinancialAccount: true, updateFinancialAccount: true, deleteFinancialAccount: true,
  createSavingsPlan: true, updateSavingsPlan: true, deleteSavingsPlan: true,
  addSavingsGroupMember: true, updateSavingsGroupMember: true, removeSavingsGroupMember: true,
  setSavingsGroupRecipientOrder: true, recordSavingsGroupContribution: true, recordSavingsGroupPayout: true,
  generateSavingsFixedInstallments: true, addSavingsFixedPayment: true, closeSavingsFixedPlan: true,
  addSavingsFlexDeposit: true, addSavingsFlexWithdrawal: true, closeSavingsFlexPlan: true, deleteSavingsFlexTransaction: true,
  createShopLedger: true, updateShopLedger: true, setShopLedgerStatus: true,
  addShopMarket: true, updateShopMarket: true, deleteShopMarket: true,
  addShopPayment: true, updateShopPayment: true, deleteShopPayment: true,
  // A batch holds the script lock for its whole run, so every inner mutation is
  // serialized against other writers exactly like a direct call would be.
  syncBatch: true,
};

function doPost(e) {
  var result;
  var lock = null;

  // 1) Shape/type/size validation of the raw request. Nothing below runs for a
  //    body that is absent, is not JSON, is not an object, names no/ an
  //    unknown/ a prototype-polluting action, or whose params are malformed.
  var parsed = parseAndValidateRequest_(e);
  if (parsed.error) {
    return jsonOutput_(parsed.error);
  }
  var action = parsed.action;
  var params = parsed.params;
  var fn = ALLOWED_ACTIONS[action];

  try {
    if (action === "login") {
      result = fn.apply(null, params);
    } else if (action === "logout" || action === "validateSession") {
      // These two are driven by the token itself, not by params. The token
      // format was already validated in parseAndValidateRequest_.
      //
      // logout is intentionally idempotent: signing out with an already-dead
      // session must still succeed rather than strand the client. validateSession
      // must NOT be — that is the startup handshake whose whole job is to report
      // a dead session, so it validates the session itself and returns the
      // matching SESSION_EXPIRED / INVALID_SESSION / AUTH_REQUIRED code.
      result = fn.call(null, parsed.body.token);
    } else {
      // 2) Server-side identity. The browser-supplied username is NEVER
      //    trusted; the only credential read from the request is the token,
      //    and it is checked against the live user record + session version.
      var session = resolveSession_(parsed.body.token);
      if (!session.ok) {
        return jsonOutput_(errCode_(session.code, session.message));
      }
      var caller = session.username;

      params = bindCallerToParams_(action, params, caller);
      if (MUTATING_ACTIONS[action]) {
        lock = LockService.getScriptLock();
        if (!lock.tryLock(30000)) {
          return jsonOutput_(errCode_(ERR.INVALID_REQUEST, "Please try again."));
        }
      }
      result = fn.apply(null, params);
    }
  } catch (err) {
    // Never log the request body or any argument: login params carry the PIN.
    // err.message is the only thing written, and Apps Script service errors
    // never echo request arguments.
    console.error("doPost error [" + action + "]: " + (err && err.message ? err.message : "unknown"));
    result = errCode_(ERR.INVALID_REQUEST, "একটি ত্রুটি ঘটেছে। আবার চেষ্টা করুন।");
  } finally {
    if (lock && lock.hasLock()) lock.releaseLock();
  }
  return jsonOutput_(result);
}

function jsonOutput_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

function bindCallerToParams_(action, params, caller) {
  var p = params.slice();
  // Batch replay: params[0] is the operation list (validated by the action's
  // own schema) and params[1] is the server-derived caller. A client-sent
  // caller in slot 1 is always overwritten.
  if (action === "syncBatch") p[1] = caller;
  else if (action === "getInitialData" || action === "getWallets" || action === "getAllWallets" ||
      action === "getTransactions" || action === "getTransactionsPage" || action === "getBackupData") p[0] = caller;
  else if (action === "getReport") p[0] = caller;
  else if (action === "getCategories") p[0] = caller;
  else if (action === "addCategory") p[2] = caller;
  else if (action === "updateCategory") p[2] = caller;
  else if (action === "deleteCategory") p[1] = caller;
  else if (action === "getAuditLog") p[0] = caller;
  else if (action === "runAuditCleanup") p[0] = caller;
  else if (action === "findBrokenTransferPairs") p[0] = caller;
  else if (action === "getTransferPair") p[2] = caller;
  else if (action === "addTransaction") { p[0] = p[0] || {}; p[0].user = caller; }
  else if (action === "updateTransaction") p[1] = caller;
  else if (action === "deleteTransaction") p[2] = caller;
  else if (action === "addWallet") p[4] = caller;
  else if (action === "retryWalletProvisioning") p[1] = caller;
  else if (action === "updateWallet") p[3] = caller;
  else if (action === "deleteWallet") p[1] = caller;
  else if (action === "checkWalletHasTransactions") p[1] = caller;
  else if (action === "addUser") p[6] = caller;
  else if (action === "updateUser") p[3] = caller;
  else if (action === "changeUserRole") p[2] = caller;
  else if (action === "deleteUser") p[1] = caller;
  else if (action === "setUserStatus" || action === "updateUserPermissions" || action === "updateUserWalletAccess") p[2] = caller;
  else if (action === "updateUserProfile") { p[0] = p[0] || {}; p[0].username = caller; }
  else if (action === "importBackup") p[1] = caller;
  else if (action === "resetPin") p[2] = caller;
  else if (action === "getLoans" || action === "getLoanDetails" || action === "getPersonActiveLoans") p[0] = caller;
  else if (action === "addLoan" || action === "addLoanRepayment") { p[0] = p[0] || {}; p[0].user = caller; }
  else if (action === "updateLoan" || action === "updateLoanPayment" || action === "deleteLoan" || action === "deleteLoanPayment") p[1] = caller;
  else if (action === "addLoanAddition") { p[0] = p[0] || {}; p[0].user = caller; }
  else if (action === "editLoanAddition" || action === "deleteLoanAddition") p[1] = caller;
  else if (action === "getCurrencies") p[0] = caller;
  else if (action === "addCurrency") p[1] = caller;
  else if (action === "updateCurrency") p[2] = caller;
  else if (action === "deleteCurrency") p[1] = caller;
  else if (action === "getAccountTypes" || action === "getFinancialAccounts") p[0] = caller;
  else if (action === "addAccountType" || action === "addFinancialAccount") p[1] = caller;
  else if (action === "updateAccountType" || action === "updateFinancialAccount" ||
      action === "deleteFinancialAccount") p[2] = caller;
  else if (action === "deleteAccountType") p[1] = caller;
  else if (action === "getSavingsPlans") p[0] = caller;
  else if (action === "getSavingsPlanDetails" || action === "deleteSavingsPlan" ||
      action === "removeSavingsGroupMember") p[1] = caller;
  else if (action === "updateSavingsPlan" || action === "updateSavingsGroupMember") { p[0] = p[0] || {}; p[0].user = caller; p[1] = caller; }
  else if (action === "deleteSavingsFlexTransaction") p[2] = caller;
  else if (action === "createSavingsPlan" || action === "addSavingsGroupMember" ||
      action === "setSavingsGroupRecipientOrder" || action === "recordSavingsGroupContribution" ||
      action === "recordSavingsGroupPayout" || action === "generateSavingsFixedInstallments" ||
      action === "addSavingsFixedPayment" || action === "closeSavingsFixedPlan" ||
      action === "addSavingsFlexDeposit" || action === "addSavingsFlexWithdrawal" ||
      action === "closeSavingsFlexPlan") {
    p[0] = p[0] || {}; p[0].user = caller;
  }
  else if (action === "getShopLedgers") p[0] = caller;
  else if (action === "getShopLedgerDetails") p[1] = caller;
  else if (action === "getShopLedgerReport") p[2] = caller;
  else if (action === "createShopLedger") p[1] = caller;
  else if (action === "updateShopLedger" || action === "setShopLedgerStatus" ||
      action === "addShopMarket" || action === "updateShopMarket" ||
      action === "deleteShopMarket" || action === "addShopPayment" ||
      action === "updateShopPayment" || action === "deleteShopPayment") p[2] = caller;
  return p;
}

function doGet() {
  return ContentService.createTextOutput(
    JSON.stringify({ status: "OK", message: "মাই হিসাব API is running." }),
  ).setMimeType(ContentService.MimeType.JSON);
}
