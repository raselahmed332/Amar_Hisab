// Shared "write online, or queue safely offline" helper.
//
// Only server-idempotent operations may be queued. Idempotency here means the
// backend handler dedupes on `requestId`: replaying the same request after a
// lost response returns the previously committed result instead of applying the
// financial change twice. Operations that cannot be replayed safely are refused
// while offline so the form stays open and the user is told to retry online.
//
// This module must stay a thin policy layer. It never inspects business
// permissions or wallet access; those are re-checked by the backend on every
// replay, and the queue's own replay guard lives in syncEngine.
import { isNetworkOfflineError, queueOfflineMutation } from "./syncEngine.js";

// Writes that must always reach the server immediately. They create identity
// or wallet-scoped state whose loss/retry cannot be reconciled safely from a
// queue, so they are refused while offline with a clear message instead of
// being replayed later. This is intentionally a superset of the "not
// queueable" rule so the UI can explain *why* it is refused.
const ONLINE_ONLY_OPERATIONS = new Set([
  "addUser",
  "addWallet",
]);

export function isOnlineOnlyOperation(operation) {
  return ONLINE_ONLY_OPERATIONS.has(String(operation || ""));
}

// Operations whose backend handler is protected by requestId replay dedupe.
// Keep this list in step with the handlers in backend/*.gs. Adding an operation
// here is a promise that a duplicate delivery cannot double-apply it.
const OFFLINE_QUEUEABLE_OPERATIONS = new Set([
  // Transactions have a dedicated offline path and their handlers dedupe on
  // requestId.
  "addTransaction",
  "updateTransaction",
  "deleteTransaction",
  "addLoan",
  "updateLoan",
  "deleteLoan",
  "addLoanRepayment",
  "addLoanAddition",
  "createSavingsPlan",
  "recordSavingsGroupContribution",
  "addSavingsFixedPayment",
  "addSavingsFlexDeposit",
  "addSavingsFlexWithdrawal",
  // Every shop ledger mutation runs through shopLedgerRunOperation_, which
  // records the request before/while applying it and replays a saved result.
  "createShopLedger",
  "updateShopLedger",
  "setShopLedgerStatus",
  "addShopMarket",
  "updateShopMarket",
  "deleteShopMarket",
  "addShopPayment",
  "updateShopPayment",
  "deleteShopPayment",
]);

export function isOfflineQueueableOperation(operation) {
  return OFFLINE_QUEUEABLE_OPERATIONS.has(String(operation || ""));
}

// Thrown when a write cannot be queued because replaying it could duplicate a
// financial effect. Callers show this message and keep the user's input.
export class OnlineOnlyError extends Error {
  constructor(operation, message) {
    super(message || "এই কাজটি শুধু ইন্টারনেট সংযোগ থাকলে করা যাবে। ফর্মটি খোলা রাখা হয়েছে, ইন্টারনেট ফিরে আবার চেষ্টা করুন।");
    this.name = "OnlineOnlyError";
    this.code = "ONLINE_ONLY";
    this.operation = operation || "";
  }
}

function isBrowserOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/**
 * Runs a write and transparently queues it when the device is offline or the
 * request fails at the transport layer.
 *
 * Returns the backend response unchanged on success/rejection. When the write
 * was queued it returns `{ status: "QUEUED", queued: true, ... }` without
 * pretending the server accepted it.
 *
 * An explicit backend rejection (status:"ERROR") is returned to the caller and
 * is never queued: the server has spoken, so the message must reach the user.
 *
 * @param {object} options
 * @param {string} options.operation     queue operation name (client-side)
 * @param {object} options.payload       durable payload for replay
 * @param {object} [options.metadata]    queue metadata (username, walletId, ...)
 * @param {boolean} [options.online]     app connectivity state; defaults to navigator.onLine
 * @param {() => Promise<any>} options.execute  the live API call
 * @param {string} [options.offlineMessage]     queued-success message
 */
export async function runOrQueueOffline({
  operation,
  payload = {},
  metadata = {},
  online,
  execute,
  offlineMessage,
}) {
  if (typeof execute !== "function") {
    throw new Error("runOrQueueOffline requires an execute function.");
  }
  const offline = online === false || (online === undefined && isBrowserOffline());

  const queueNow = async () => {
    if (!isOfflineQueueableOperation(operation)) {
      throw new OnlineOnlyError(operation);
    }
    const queued = await queueOfflineMutation(operation, payload, metadata);
    return {
      status: "QUEUED",
      queued: true,
      message: offlineMessage || "ইন্টারনেট ফিরে এলে এটি স্বয়ংক্রিয়ভাবে সিঙ্ক হবে।",
      requestId: queued.requestId,
      clientId: queued.clientId,
    };
  };

  if (offline) return await queueNow();

  try {
    return await execute();
  } catch (error) {
    if (isNetworkOfflineError(error)) return await queueNow();
    throw error;
  }
}
