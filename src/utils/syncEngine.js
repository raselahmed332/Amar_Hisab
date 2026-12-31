import {
  enqueueSyncOp,
  getPendingSyncOps,
  markSyncOpDone,
  markSyncOpFailed,
  markSyncOpRetry,
  clearStoreEntries,
} from "./offlineDb.js";
import { isEntryDue } from "./syncBackoff.js";

export function isNetworkOfflineError(error) {
  if (!error) return false;
  // An offline-password session has no server token, so api.js refuses server
  // calls with OFFLINE_SESSION even when the device is back online. That is a
  // "queue it / keep it pending" condition, never a rejection: without this,
  // a write made after connectivity returned was not queued, and the auto
  // sync drain marked already-queued entries as failed.
  const code = String((error && (error.code || error.result?.code || error.body?.code)) || "");
  if (code === "OFFLINE_SESSION") return true;
  const message = String(error && error.message ? error.message : error).toLowerCase();
  const normalizedName = String(error && error.name ? error.name : "").toLowerCase();
  return (
    typeof navigator !== "undefined" && navigator.onLine === false ||
    normalizedName === "aborterror" ||
    normalizedName === "typeerror" && /failed to fetch|networkerror|fetch/.test(message) ||
    /offline|network error|failed to fetch|load failed|connection|fetch/.test(message)
  );
}

// Operations that mutate an EXISTING record. Their requestId must be fresh
// per queued operation and must never be the record's own id: the add already
// journaled that id on the server, so reusing it makes the edit/delete come
// back DUPLICATE_REQUEST and vanish.
export function isExistingRecordMutation(operation) {
  return /^(update|delete|edit|remove|set)/.test(String(operation || ""));
}

function mintQueuedRequestId() {
  const seed = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `queued-${seed}`;
}

function getQueuedRequestId(operation, payload, metadata = {}) {
  const entityIds = [payload?.id, payload?.loanId, payload?.paymentId, payload?.additionId, payload?.planId, payload?.shopId, payload?.marketId]
    .filter((v) => v !== undefined && v !== null && v !== "")
    .map(String);
  const candidates = [metadata.requestId, metadata.clientId, payload?.requestId, payload?.clientId];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null || candidate === "") continue;
    // For an existing-record mutation, a candidate equal to the record id is
    // the bug, not an idempotency key: mint a fresh one instead. (For adds,
    // clientId IS the new record id and is kept.)
    if (isExistingRecordMutation(operation) && entityIds.includes(String(candidate))) continue;
    return String(candidate);
  }
  return mintQueuedRequestId();
}

function buildQueueSignature(payload = {}) {
  const clone = { ...(payload || {}) };
  delete clone.requestId;
  delete clone.clientId;
  delete clone.id;
  const keys = Object.keys(clone).sort();
  return JSON.stringify(keys.reduce((out, key) => {
    out[key] = clone[key];
    return out;
  }, {}));
}

function buildQueueConflictKey(operation, payload = {}, metadata = {}) {
  const walletId = metadata.walletId || payload?.walletId || payload?.fromWalletId || payload?.toWalletId || payload?.id || "global";
  const actor = metadata.username || metadata.user || payload?.username || payload?.user || payload?.adminUsername || "system";
  const signature = buildQueueSignature(payload);
  return `${operation}:${String(walletId)}:${String(actor)}:${signature}`;
}

function isDuplicateRequestError(error) {
  if (!error) return false;
  const code = error && (error.code || error.result?.code || error.body?.code || error.details?.code);
  if (code === "DUPLICATE_REQUEST") return true;
  const message = String(error.message || error).toLowerCase();
  return /same request|duplicate request|already used|request id/.test(message);
}

const AUTH_FAILURE_CODES = new Set(["SESSION_EXPIRED", "INVALID_SESSION", "AUTH_REQUIRED"]);
const RETRYABLE_CODES = new Set([
  "NETWORK", "NETWORK_ERROR", "OFFLINE", "OFFLINE_SESSION", "TIMEOUT", "RATE_LIMITED",
  "SERVER_ERROR", "SERVICE_UNAVAILABLE", "UNAVAILABLE", "INTERNAL_ERROR",
]);

// Each entry lists the permissions that satisfy ONE requirement; every listed
// requirement must be met. A single inner array therefore means "any of".
// These are client-side safety checks only. The backend re-checks the real
// permission (and wallet access) for every replayed request.
function permissionGroupsFor(operation, payload = {}) {
  switch (operation) {
    case "addTransaction": {
      const type = String(payload?.type || "");
      const specific = type === "Transfer"
        ? ["TRANSFER_MONEY"]
        : /^Bank /.test(type)
          ? ["BANK_OPERATIONS"]
          : type === "Income"
            ? ["ADD_INCOME"]
            : ["ADD_EXPENSE"];
      return [[...specific, "MANAGE_TRANSACTIONS"]];
    }
    case "updateTransaction":
    case "deleteTransaction":
      return [["MANAGE_TRANSACTIONS"]];
    case "addWallet":
      // Legacy replay only: new offline wallet creation is refused by
      // offlineWrites.js, but a queue written by an older build may still drain.
      return [["ADD_WALLET"]];
    case "updateWallet":
      return [["EDIT_WALLET", "MANAGE_WALLET_STATUS"]];
    case "deleteWallet":
      return [["MANAGE_WALLET_STATUS"]];
    case "addLoan":
      return [["LOAN_GIVE", "LOAN_TAKE", "MANAGE_LOANS"]];
    case "updateLoan":
    case "deleteLoan":
      return [["MANAGE_LOANS"]];
    case "addLoanRepayment":
    case "addLoanAddition":
      return [["LOAN_PAYMENT", "MANAGE_LOAN_TRANSACTIONS", "MANAGE_LOANS"]];
    case "updateLoanRepayment":
    case "deleteLoanRepayment":
      return [["MANAGE_LOAN_TRANSACTIONS"]];
    case "editLoanAddition":
    case "deleteLoanAddition":
      return [["MANAGE_LOANS"]];
    case "createSavingsPlan":
      return [["MANAGE_SAVINGS", "SAVINGS_GROUP", "SAVINGS_FIXED", "SAVINGS_FLEXIBLE"]];
    case "updateSavingsPlan":
    case "deleteSavingsPlan":
      return [["MANAGE_SAVINGS"]];
    case "recordSavingsGroupContribution":
      return [["SAVINGS_GROUP", "MANAGE_SAVINGS", "MANAGE_SAVINGS_TRANSACTIONS"]];
    case "addSavingsFixedPayment":
      return [["SAVINGS_FIXED", "MANAGE_SAVINGS", "MANAGE_SAVINGS_TRANSACTIONS"]];
    case "addSavingsFlexDeposit":
    case "addSavingsFlexWithdrawal":
      return [["SAVINGS_FLEXIBLE", "MANAGE_SAVINGS", "MANAGE_SAVINGS_TRANSACTIONS"]];
    case "recordSavingsGroupPayout":
    case "addSavingsGroupMember":
    case "updateSavingsGroupMember":
    case "removeSavingsGroupMember":
    case "setSavingsGroupRecipientOrder":
    case "generateSavingsFixedInstallments":
    case "closeSavingsFixedPlan":
    case "closeSavingsFlexPlan":
    case "deleteSavingsFlexTransaction":
      return [["MANAGE_SAVINGS", "MANAGE_SAVINGS_TRANSACTIONS", "SAVINGS_GROUP", "SAVINGS_FIXED", "SAVINGS_FLEXIBLE"]];
    case "createShopLedger":
    case "updateShopLedger":
    case "setShopLedgerStatus":
      return [["MANAGE_SHOP_LEDGER"]];
    case "addShopMarket":
      return [["ADD_MARKET_RECORD"]];
    case "updateShopMarket":
      return [["EDIT_MARKET_RECORD"]];
    case "deleteShopMarket":
      return [["DELETE_MARKET_RECORD"]];
    case "addShopPayment":
      return [["ADD_SHOP_PAYMENT"]];
    case "updateShopPayment":
      return [["EDIT_SHOP_PAYMENT"]];
    case "deleteShopPayment":
      return [["DELETE_SHOP_PAYMENT"]];
    default:
      return null;
  }
}

export function getRequiredPermissionsForQueuedOperation(operation, payload = {}) {
  const groups = permissionGroupsFor(operation, payload);
  if (!groups) return [];
  return Array.from(new Set(groups.reduce((all, group) => all.concat(group), [])));
}

export function canReplayQueuedOperation(operation, user, payload = {}) {
  if (!operation) return false;
  const groups = permissionGroupsFor(operation, payload);
  // Unknown/unmapped operations are rejected by default. Replaying them would
  // mean guessing a handler, which is exactly what the queue must never do.
  if (!groups) return false;

  const permissions = Array.isArray(user?.permissions) ? user.permissions : [];
  const currentUsername = typeof user?.username === "string" ? user.username.trim() : "";
  const payloadUsername = typeof payload?.username === "string" ? payload.username.trim() : "";
  const payloadAdminUsername = typeof payload?.adminUsername === "string" ? payload.adminUsername.trim() : "";
  const payloadUser = typeof payload?.user === "string" ? payload.user.trim() : "";
  const walletIds = new Set(
    (Array.isArray(user?.walletAccess) ? user.walletAccess : [])
      .concat(Array.isArray(user?.wallets) ? user.wallets : [])
      .map((entry) => String(entry && typeof entry === "object" ? (entry.id ?? entry.walletId ?? entry.walletID ?? "") : entry))
      .filter(Boolean),
  );
  const hasDeclaredWalletAccess = Array.isArray(user?.walletAccess) || Array.isArray(user?.wallets);
  // A transfer/bank operation touches more than one wallet; every wallet the
  // queued write would modify must still be accessible.
  const walletIdsInPayload = [
    payload?.walletId,
    payload?.fromWalletId,
    payload?.toWalletId,
    payload?.targetWalletId,
  ]
    .filter((id) => id !== undefined && id !== null && id !== "")
    .map(String);
  const matchesActor = !currentUsername || currentUsername === payloadUsername || currentUsername === payloadAdminUsername || currentUsername === payloadUser;

  if (!matchesActor) return false;

  const isAdmin = String(user?.role || "").toUpperCase() === "ADMIN";
  // ADMIN is defined as full access by role, including when an older offline
  // snapshot carries an empty permissions list.
  if (isAdmin) return true;

  if (walletIdsInPayload.length) {
    // A non-admin may only replay into a wallet they still have. An explicitly
    // empty wallet list means "no wallet access", not "all wallets".
    if (walletIds.size > 0 && walletIdsInPayload.some((id) => !walletIds.has(id))) return false;
    if (walletIds.size === 0 && hasDeclaredWalletAccess) return false;
  }

  return groups.every((group) => group.some((permission) => permissions.includes(permission)));
}

export async function queueOfflineMutation(operation, payload = {}, metadata = {}) {
  const requestId = getQueuedRequestId(operation, payload, metadata);
  const queuedPayload = {
    ...(payload || {}),
    requestId,
    // Existing-record mutations carry the fresh requestId as clientId too, so
    // no replay path can fall back to the record id.
    clientId: isExistingRecordMutation(operation) ? requestId : (payload?.clientId || requestId),
  };
  const signature = buildQueueSignature(queuedPayload);

  // A double-click or a retried save reuses the same clientId. Return the
  // existing pending entry instead of appending a second operation that the
  // server would only reject as a duplicate request.
  const queueActor = metadata.username || metadata.user || payload?.username || payload?.user || payload?.adminUsername || null;
  const existing = (await getPendingSyncOps(queueActor)).find((entry) => (
    entry.operation === operation &&
    entry.payloadSignature === signature &&
    // A repeated identical edit/delete (double-click) is the same queued op
    // even though each attempt mints a fresh requestId; adds still require a
    // matching clientId so two identical new records are not merged.
    (isExistingRecordMutation(operation) ||
      String(entry.clientId || entry.payload?.clientId || "") === String(queuedPayload.clientId))
  ));
  if (existing) {
    notifyQueueChanged();
    return { ...existing, requestId: existing.requestId || existing.payload?.requestId || requestId, clientId: existing.clientId || existing.payload?.clientId || queuedPayload.clientId, deduped: true };
  }

  const queueMeta = {
    ...metadata,
    requestId,
    clientId: queuedPayload.clientId,
    payloadSignature: signature,
    conflictKey: buildQueueConflictKey(operation, queuedPayload, metadata),
    walletId: metadata.walletId || payload?.walletId || payload?.fromWalletId || payload?.toWalletId,
    actor: metadata.username || metadata.user || payload?.username || payload?.user || payload?.adminUsername,
  };
  const entry = await enqueueSyncOp(operation, queuedPayload, queueMeta);
  notifyQueueChanged();
  return { ...entry, requestId, clientId: queuedPayload.clientId };
}

// Lets the UI refresh its pending/failed counters immediately after any module
// queues a write, without every call site having to know about the status bar.
function notifyQueueChanged() {
  try {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new Event("hisab:sync-queue-changed"));
    }
  } catch {
    // Non-browser environments (node tests) simply skip the notification.
  }
}

export async function getQueuedMutations(username = null) {
  return await getPendingSyncOps(username);
}

function classifyResult(result) {
  if (!result) return "retryable";
  if (result.status === "SUCCESS") return "success";
  if (result.status === "QUEUED") return "queued";
  const code = String(result.code || "");
  if (code === "DUPLICATE_REQUEST") return "conflict";
  if (AUTH_FAILURE_CODES.has(code)) return "auth";
  if (RETRYABLE_CODES.has(code)) return "retryable";
  return "rejected";
}

// One drain at a time per app instance. A plain (automatic) caller joins the
// running drain instead of replaying the same queue in parallel. A forced
// (manual "Sync now") caller queues a fresh drain behind the current one so a
// tap always re-attempts entries that were waiting on backoff.
let inFlightFlush = null;

function trackFlush(promise) {
  const tracked = promise.finally(() => {
    // Only the newest drain may clear the slot. A forced drain that was queued
    // behind an older one becomes the active drain immediately, so the older
    // promise finishing must not erase it and let a third caller start a
    // parallel drain.
    if (inFlightFlush === tracked) inFlightFlush = null;
  });
  inFlightFlush = tracked;
  return tracked;
}

export function flushSyncQueue(runMutation, options = {}) {
  if (inFlightFlush) {
    if (!options.force) return inFlightFlush;
    return trackFlush(inFlightFlush.then(
      () => runFlush(runMutation, options),
      () => runFlush(runMutation, options),
    ));
  }
  return trackFlush(runFlush(runMutation, options));
}

// The server-side batch action caps a request at 40 operations. Keeping the
// client cap identical means a queue of any size is split into valid chunks.
const SYNC_BATCH_MAX_OPS = 40;

// Mirrors SYNC_BATCH_ACTIONS in backend/Code.gs. Operations not listed here are
// replayed one request at a time exactly as before, so an older queue entry can
// never be smuggled into a batch the server would refuse.
const BATCHABLE_OPERATIONS = new Set([
  "addTransaction", "updateTransaction", "deleteTransaction",
  // addWallet is no longer accepted as a NEW offline write (see
  // offlineWrites.js), but it stays batchable so queues created by older builds
  // can still drain after reconnect.
  "addWallet", "updateWallet", "deleteWallet",
  "addLoan", "updateLoan", "deleteLoan",
  "addLoanRepayment", "updateLoanRepayment", "deleteLoanRepayment",
  "addLoanAddition", "editLoanAddition", "deleteLoanAddition",
  "createSavingsPlan", "updateSavingsPlan", "deleteSavingsPlan",
  "addSavingsGroupMember", "updateSavingsGroupMember", "removeSavingsGroupMember",
  "setSavingsGroupRecipientOrder", "recordSavingsGroupContribution", "recordSavingsGroupPayout",
  "generateSavingsFixedInstallments", "addSavingsFixedPayment", "closeSavingsFixedPlan",
  "addSavingsFlexDeposit", "addSavingsFlexWithdrawal", "closeSavingsFlexPlan",
  "deleteSavingsFlexTransaction",
  "createShopLedger", "updateShopLedger", "setShopLedgerStatus",
  "addShopMarket", "updateShopMarket", "deleteShopMarket",
  "addShopPayment", "updateShopPayment", "deleteShopPayment",
]);

function isBatchableOperation(operation) {
  return BATCHABLE_OPERATIONS.has(String(operation || ""));
}

async function recordSuccess(entry, result, results, duplicate = false) {
  await markSyncOpDone(entry.id);
  results.push({ entry, result, status: duplicate ? "conflict" : "done", ...(duplicate ? { duplicate: true, conflict: true } : {}) });
}

// Applies one server response (or one thrown error) to its queue entry and says
// whether the drain must stop before the next entry.
async function applyServerResult(entry, result, results) {
  const payloadChanged = !!(entry.payloadSignature && entry.payloadSignature !== buildQueueSignature(entry.payload));
  const kind = payloadChanged ? "conflict" : classifyResult(result);

  if (kind === "success") {
    await recordSuccess(entry, result, results);
    return "continue";
  }
  if (kind === "conflict") {
    if (isExistingRecordMutation(entry.operation)) {
      // An edit/delete rejected as a duplicate was NOT applied. Mark it
      // failed (visible, manually retryable) instead of done, so the change
      // is never silently discarded after optimistic UI showed it applied.
      const conflictResult = result || { status: "ERROR", code: "DUPLICATE_REQUEST" };
      await markSyncOpFailed(entry.id, conflictResult.message || "Duplicate request conflict.", "DUPLICATE_REQUEST");
      results.push({ entry, result: conflictResult, status: "conflict", code: "DUPLICATE_REQUEST", duplicate: true, conflict: true });
      return "continue";
    }
    // Same request id, different payload (or a duplicate-request error) on an
    // add: the record already landed, so this is a successful replay.
    await recordSuccess(entry, result || { status: "ERROR", code: "DUPLICATE_REQUEST" }, results, true);
    return "continue";
  }
  if (kind === "rejected") {
    await markSyncOpFailed(entry.id, result?.message, result?.code);
    results.push({ entry, result, status: "rejected", code: result?.code || null });
    return "continue";
  }
  if (kind === "auth") {
    // The session is dead. Keep the operation pending untouched; the next
    // authenticated session may replay it.
    results.push({ entry, result, status: "auth" });
    return "stop";
  }
  // queued / retryable: keep the operation pending and stop this drain so
  // the original order is preserved on the next attempt.
  await markSyncOpRetry(entry.id, result?.message || result?.code || "Retryable server response.");
  results.push({ entry, result, status: kind === "queued" ? "queued" : "retryable" });
  return "stop";
}

async function applyThrownError(entry, error, results) {
  if (isDuplicateRequestError(error)) {
    if (isExistingRecordMutation(entry.operation)) {
      await markSyncOpFailed(entry.id, error, "DUPLICATE_REQUEST");
      results.push({ entry, result: { status: "ERROR", code: "DUPLICATE_REQUEST" }, status: "conflict", code: "DUPLICATE_REQUEST", duplicate: true, conflict: true, error });
      return "continue";
    }
    await recordSuccess(entry, { status: "ERROR", code: "DUPLICATE_REQUEST" }, results, true);
    return "continue";
  }
  const code = error && (error.code || error.result?.code || error.body?.code);
  if (AUTH_FAILURE_CODES.has(String(code || ""))) {
    results.push({ entry, result: null, status: "auth", error });
    return "stop";
  }
  if (isNetworkOfflineError(error) || RETRYABLE_CODES.has(String(code || ""))) {
    await markSyncOpRetry(entry.id, error);
    results.push({ entry, result: null, status: "retryable", error });
    return "stop";
  }
  // Unmapped operation, missing permission, malformed queued payload, ...
  await markSyncOpFailed(entry.id, error, code || null);
  results.push({ entry, result: null, status: "rejected", error, code: code || null });
  return "continue";
}

async function drainSequentially(entries, runMutation, results) {
  for (const entry of entries) {
    let outcome;
    try {
      outcome = await applyServerResult(entry, await runMutation(entry.operation, entry.payload, entry), results);
    } catch (error) {
      outcome = await applyThrownError(entry, error, results);
    }
    if (outcome === "stop") return "stop";
  }
  return "continue";
}

// Sends one already-authorized run of batchable entries. Returns "continue" to
// keep draining, or "stop" when the queue must wait (auth/network/backoff).
async function drainBatch(entries, runMutation, runBatch, results) {
  let response;
  try {
    response = await runBatch(entries);
  } catch (error) {
    const code = error && (error.code || error.result?.code || error.body?.code);
    if (AUTH_FAILURE_CODES.has(String(code || ""))) {
      entries.forEach((entry) => results.push({ entry, result: null, status: "auth", error }));
      return "stop";
    }
    if (isNetworkOfflineError(error) || RETRYABLE_CODES.has(String(code || ""))) {
      for (const entry of entries) {
        await markSyncOpRetry(entry.id, error);
        results.push({ entry, result: null, status: "retryable", error });
      }
      return "stop";
    }
    // The batch itself was refused (old deployment, oversized/unsupported
    // request, ...). Fall back to the durable one-at-a-time path so each entry
    // still gets its own result instead of being failed as a group.
    return await drainSequentially(entries, runMutation, results);
  }

  if (!response || response.status === "ERROR" || !Array.isArray(response.results)) {
    const code = String(response?.code || "");
    if (response?.status === "ERROR") {
      if (AUTH_FAILURE_CODES.has(code)) {
        entries.forEach((entry) => results.push({ entry, result: response, status: "auth" }));
        return "stop";
      }
      if (isNetworkOfflineError(response) || RETRYABLE_CODES.has(code)) {
        for (const entry of entries) {
          await markSyncOpRetry(entry.id, response);
          results.push({ entry, result: response, status: "retryable" });
        }
        return "stop";
      }
    }
    return await drainSequentially(entries, runMutation, results);
  }

  const byId = new Map();
  response.results.forEach((item) => {
    if (item && item.id !== undefined && item.id !== null) byId.set(String(item.id), item);
  });

  let shouldStop = false;
  for (const entry of entries) {
    const item = byId.get(String(entry.id));
    if (!item) {
      // A missing per-operation result is not a success. Keep it pending; the
      // server's idempotency makes the next replay safe.
      await markSyncOpRetry(entry.id, "No result returned for this queued operation.");
      results.push({ entry, result: null, status: "retryable" });
      shouldStop = true;
      continue;
    }
    const result = item.status === "SUCCESS"
      ? { status: "SUCCESS", ...(item.result || {}) }
      : { status: "ERROR", code: item.code || null, message: item.message || "" };
    // Every result in the chunk is applied, including ones after a failure:
    // they already ran on the server, so leaving them pending would replay
    // work that is already done.
    if (await applyServerResult(entry, result, results) === "stop") shouldStop = true;
  }
  return shouldStop ? "stop" : "continue";
}

async function drainWithBatch(entries, runMutation, runBatch, results) {
  let index = 0;
  while (index < entries.length) {
    if (!isBatchableOperation(entries[index].operation)) {
      if (await drainSequentially([entries[index]], runMutation, results) === "stop") return;
      index += 1;
      continue;
    }
    const run = [];
    while (
      index < entries.length &&
      run.length < SYNC_BATCH_MAX_OPS &&
      isBatchableOperation(entries[index].operation)
    ) {
      run.push(entries[index]);
      index += 1;
    }
    const outcome = run.length > 1
      ? await drainBatch(run, runMutation, runBatch, results)
      : await drainSequentially(run, runMutation, results);
    if (outcome === "stop") return;
  }
}

async function runFlush(runMutation, options) {
  if (typeof runMutation !== "function") {
    throw new Error("flushSyncQueue requires a mutation runner.");
  }
  const actor = options && options.username ? String(options.username) : null;
  const force = !!(options && options.force);
  const pending = (await getQueuedMutations(actor)).filter((entry) => {
    if (actor) {
      const entryActor = entry.actor || entry.payload?.username || entry.payload?.user || entry.payload?.adminUsername;
      if (String(entryActor || "") !== actor) return false;
    }
    // Exponential backoff: retryable failures are skipped until their
    // nextAttemptAt. The UI schedules another drain for that moment; a manual
    // sync passes force:true to try immediately.
    if (!force && !isEntryDue(entry)) return false;
    return true;
  });
  const results = [];

  if (typeof options.runBatch === "function") {
    await drainWithBatch(pending, runMutation, options.runBatch, results);
  } else {
    await drainSequentially(pending, runMutation, results);
  }

  return results;
}

export async function clearQueuedMutations() {
  return await clearStoreEntries("syncQueue");
}
