// Builds the exact { action, params } request for one queued mutation.
//
// This is shared by the per-operation replay and the batched replay so the two
// paths can never drift apart: a batch operation is byte-for-byte the same
// request the single-operation path would send. Permission and identity checks
// stay here (client-side safety) AND run again on the server, which remains the
// authority.
import { canReplayQueuedOperation, isExistingRecordMutation } from "./syncEngine.js";

function text(value) {
  return value === undefined || value === null ? "" : String(value).trim();
}

export function buildQueuedMutationParams(operation, payload = {}, username, user) {
  const actor = text(username || payload?.username || payload?.adminUsername || payload?.user);
  const walletId = payload?.walletId || payload?.fromWalletId || payload?.toWalletId || payload?.targetWalletId || null;
  // The requestId must be stable across replays of THIS queued op and, for
  // existing-record mutations, distinct from the record id (the add already
  // journaled that id server-side). Legacy queue entries that carry the
  // record id as requestId get a deterministic derived id: stable on retry,
  // distinct for a different edit payload.
  const entityId = payload?.id ?? payload?.loanId ?? payload?.paymentId ?? payload?.additionId ?? payload?.planId ?? payload?.shopId ?? payload?.marketId;
  let stableRequestId = payload?.requestId || payload?.clientId || null;
  if (isExistingRecordMutation(operation) && stableRequestId != null && entityId != null && String(stableRequestId) === String(entityId)) {
    stableRequestId = null;
  }
  if (!stableRequestId) {
    const basis = JSON.stringify({ operation, payload: { ...(payload || {}), requestId: undefined, clientId: undefined } });
    let hash = 0;
    for (let i = 0; i < basis.length; i++) hash = ((hash << 5) - hash + basis.charCodeAt(i)) | 0;
    stableRequestId = `queued-replay-${operation}-${entityId ?? "new"}-${(hash >>> 0).toString(16)}`;
  }
  const replayPayload = {
    ...(payload || {}),
    requestId: stableRequestId,
    clientId: isExistingRecordMutation(operation) ? stableRequestId : (payload?.clientId || stableRequestId),
    walletId,
    user: payload?.user || actor,
    adminUsername: payload?.adminUsername || actor,
    username: actor,
  };
  const admin = replayPayload.adminUsername || actor;
  const loanOrPaymentId = replayPayload.id || replayPayload.loanId || replayPayload.paymentId || replayPayload.additionId;
  // Shop writes store the backend data object under `data` so the record id
  // (shop/market/payment) can travel beside it. Older/other operations pass the
  // data object directly.
  const shopData = replayPayload.data && typeof replayPayload.data === "object"
    ? replayPayload.data
    : replayPayload;

  if (!actor) {
    throw new Error("Queued replay requires a username for replay validation.");
  }
  // An entry that explicitly names a different actor belongs to someone else's
  // queue; never replay it under the current session. Entries that do not name
  // an actor are normalized to the caller below (older queue records).
  const declaredActor = text(payload?.username || payload?.user || payload?.adminUsername);
  if (declaredActor && declaredActor !== actor) {
    throw new Error("Queued replay blocked: the current session is no longer permitted to replay this operation.");
  }

  let request;
  switch (operation) {
    case "addTransaction":
      request = { action: "addTransaction", params: [replayPayload] };
      break;
    case "updateTransaction":
      request = { action: "updateTransaction", params: [replayPayload, actor] };
      break;
    case "deleteTransaction":
      request = {
        action: "deleteTransaction",
        params: [replayPayload.id, replayPayload.walletId, admin, replayPayload.requestId],
      };
      break;
    case "addWallet":
      // Legacy only: new offline wallet creation is refused. This mapping lets
      // an already-queued entry from an older build finish draining.
      request = {
        action: "addWallet",
        params: [replayPayload.name, replayPayload.currency, null, null, null, replayPayload.initialAccounts],
      };
      break;
    case "updateWallet":
      request = {
        action: "updateWallet",
        params: [
          replayPayload.walletId || replayPayload.id,
          replayPayload.newName || replayPayload.name,
          replayPayload.newStatus || replayPayload.status,
          actor,
        ],
      };
      break;
    case "deleteWallet":
      request = { action: "deleteWallet", params: [replayPayload.walletId || replayPayload.id, actor] };
      break;
    case "addLoan":
      request = { action: "addLoan", params: [replayPayload] };
      break;
    case "updateLoan":
      request = { action: "updateLoan", params: [replayPayload, actor] };
      break;
    case "deleteLoan":
      request = { action: "deleteLoan", params: [loanOrPaymentId, admin] };
      break;
    case "addLoanRepayment":
      request = { action: "addLoanRepayment", params: [replayPayload] };
      break;
    case "addLoanAddition":
      request = { action: "addLoanAddition", params: [replayPayload] };
      break;
    case "updateLoanRepayment":
      request = { action: "updateLoanPayment", params: [replayPayload, actor] };
      break;
    case "deleteLoanRepayment":
      request = { action: "deleteLoanPayment", params: [loanOrPaymentId, admin] };
      break;
    case "editLoanAddition":
      request = { action: "editLoanAddition", params: [replayPayload, actor] };
      break;
    case "deleteLoanAddition":
      request = { action: "deleteLoanAddition", params: [loanOrPaymentId, admin] };
      break;
    case "createSavingsPlan":
      request = { action: "createSavingsPlan", params: [replayPayload] };
      break;
    case "updateSavingsPlan":
      request = { action: "updateSavingsPlan", params: [replayPayload, actor] };
      break;
    case "deleteSavingsPlan":
      request = {
        action: "deleteSavingsPlan",
        params: [replayPayload.planId || replayPayload.id, actor],
      };
      break;
    case "recordSavingsGroupContribution":
      request = { action: "recordSavingsGroupContribution", params: [replayPayload] };
      break;
    case "addSavingsFixedPayment":
      request = { action: "addSavingsFixedPayment", params: [replayPayload] };
      break;
    case "addSavingsFlexDeposit":
      request = { action: "addSavingsFlexDeposit", params: [replayPayload] };
      break;
    case "addSavingsFlexWithdrawal":
      request = { action: "addSavingsFlexWithdrawal", params: [replayPayload] };
      break;
    case "recordSavingsGroupPayout":
      request = { action: "recordSavingsGroupPayout", params: [replayPayload] };
      break;
    case "addSavingsGroupMember":
      request = { action: "addSavingsGroupMember", params: [replayPayload] };
      break;
    case "updateSavingsGroupMember":
      request = { action: "updateSavingsGroupMember", params: [replayPayload, actor] };
      break;
    case "removeSavingsGroupMember":
      request = {
        action: "removeSavingsGroupMember",
        params: [replayPayload.memberId || replayPayload.id, actor],
      };
      break;
    case "setSavingsGroupRecipientOrder":
      request = { action: "setSavingsGroupRecipientOrder", params: [replayPayload] };
      break;
    case "generateSavingsFixedInstallments":
      request = { action: "generateSavingsFixedInstallments", params: [replayPayload] };
      break;
    case "closeSavingsFixedPlan":
      request = { action: "closeSavingsFixedPlan", params: [replayPayload] };
      break;
    case "closeSavingsFlexPlan":
      request = { action: "closeSavingsFlexPlan", params: [replayPayload] };
      break;
    case "deleteSavingsFlexTransaction":
      request = {
        action: "deleteSavingsFlexTransaction",
        params: [
          replayPayload.txnId || replayPayload.id,
          replayPayload.type,
          admin,
        ],
      };
      break;
    case "createShopLedger":
      request = { action: "createShopLedger", params: [shopData, null] };
      break;
    case "updateShopLedger":
      request = {
        action: "updateShopLedger",
        params: [replayPayload.shopId || replayPayload.id, shopData, null],
      };
      break;
    case "setShopLedgerStatus":
      request = {
        action: "setShopLedgerStatus",
        params: [replayPayload.shopId || replayPayload.id, shopData, null],
      };
      break;
    case "addShopMarket":
      request = {
        action: "addShopMarket",
        params: [replayPayload.shopId || replayPayload.id, shopData, null],
      };
      break;
    case "updateShopMarket":
      request = {
        action: "updateShopMarket",
        params: [replayPayload.marketId || replayPayload.id, shopData, null],
      };
      break;
    case "deleteShopMarket":
      request = {
        action: "deleteShopMarket",
        params: [replayPayload.marketId || replayPayload.id, shopData, null],
      };
      break;
    case "addShopPayment":
      request = {
        action: "addShopPayment",
        params: [replayPayload.shopId || replayPayload.id, shopData, null],
      };
      break;
    case "updateShopPayment":
      request = {
        action: "updateShopPayment",
        params: [replayPayload.paymentId || replayPayload.id, shopData, null],
      };
      break;
    case "deleteShopPayment":
      request = {
        action: "deleteShopPayment",
        params: [replayPayload.paymentId || replayPayload.id, shopData, null],
      };
      break;
    default:
      throw new Error("Unsupported queued mutation: " + operation);
  }

  if (!canReplayQueuedOperation(operation, user, replayPayload)) {
    throw new Error("Queued replay blocked: the current session is no longer permitted to replay this operation.");
  }

  return request;
}
