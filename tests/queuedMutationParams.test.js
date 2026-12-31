import test from "node:test";
import assert from "node:assert/strict";

import { buildQueuedMutationParams } from "../src/utils/queuedMutationParams.js";

const admin = { username: "casey", role: "ADMIN", permissions: [] };

test("the batched and single-operation paths build the same transaction request", () => {
  const request = buildQueuedMutationParams(
    "addTransaction",
    { type: "Expense", walletId: "W-1", amount: 12, date: "2026-10-10", clientId: "c-1" },
    "casey",
    admin,
  );

  assert.equal(request.action, "addTransaction");
  assert.equal(request.params.length, 1);
  assert.equal(request.params[0].walletId, "W-1");
  // The stable id is preserved so the server can recognize a retry.
  assert.equal(request.params[0].requestId, "c-1");
  assert.equal(request.params[0].clientId, "c-1");
  assert.equal(request.params[0].user, "casey");
});

test("delete requests keep the exact four-argument backend contract", () => {
  const request = buildQueuedMutationParams(
    "deleteTransaction",
    { id: "T-9", walletId: "W-2", requestId: "r-9" },
    "casey",
    admin,
  );

  assert.equal(request.action, "deleteTransaction");
  assert.deepEqual(request.params, ["T-9", "W-2", "casey", "r-9"]);
});

test("wallet creation keeps the backend placeholder arguments", () => {
  const request = buildQueuedMutationParams(
    "addWallet",
    { name: "Main", currency: "BDT", initialAccounts: [{ name: "Cash" }] },
    "casey",
    admin,
  );

  assert.equal(request.action, "addWallet");
  assert.deepEqual(request.params, ["Main", "BDT", null, null, null, [{ name: "Cash" }]]);
});

test("loan payment operations use the backend action names", () => {
  const update = buildQueuedMutationParams(
    "updateLoanRepayment",
    { id: "P-1", amount: 5 },
    "casey",
    admin,
  );
  const remove = buildQueuedMutationParams(
    "deleteLoanRepayment",
    { paymentId: "P-2" },
    "casey",
    admin,
  );

  assert.equal(update.action, "updateLoanPayment");
  assert.equal(remove.action, "deleteLoanPayment");
  assert.equal(remove.params[0], "P-2");
  assert.equal(remove.params[1], "casey");
});

test("a queued operation the current session may not replay is refused", () => {
  assert.throws(
    () => buildQueuedMutationParams(
      "addTransaction",
      { type: "Expense", walletId: "W-1", amount: 1 },
      "casey",
      { username: "casey", permissions: [] },
    ),
    /no longer permitted/,
  );
});

test("an unknown operation is never guessed into a batch", () => {
  assert.throws(
    () => buildQueuedMutationParams("dropDatabase", {}, "casey", admin),
    /Unsupported queued mutation/,
  );
});

test("a queued entry cannot be replayed under a different username", () => {
  assert.throws(
    () => buildQueuedMutationParams(
      "addTransaction",
      { type: "Expense", walletId: "W-1", amount: 1, username: "other" },
      "casey",
      { ...admin, username: "casey" },
    ),
    /no longer permitted/,
  );
});

test("savings and loan-addition operations keep the single-object contract", () => {
  const contribution = buildQueuedMutationParams(
    "recordSavingsGroupContribution",
    { user: "casey", planId: "P-1", amount: 20, requestId: "r-1" },
    "casey",
    admin,
  );
  const deposit = buildQueuedMutationParams(
    "addSavingsFlexDeposit",
    { user: "casey", planId: "P-2", amount: 30, requestId: "r-2" },
    "casey",
    admin,
  );
  const addition = buildQueuedMutationParams(
    "addLoanAddition",
    { user: "casey", loanId: "L-1", amount: 40, requestId: "r-3" },
    "casey",
    admin,
  );

  assert.equal(contribution.action, "recordSavingsGroupContribution");
  assert.equal(contribution.params.length, 1);
  assert.equal(contribution.params[0].requestId, "r-1");
  assert.equal(deposit.action, "addSavingsFlexDeposit");
  assert.equal(deposit.params.length, 1);
  assert.equal(addition.action, "addLoanAddition");
  assert.equal(addition.params[0].loanId, "L-1");
  assert.equal(addition.params[0].user, "casey");
});

test("shop writes rebuild the [id, data, caller] backend contract", () => {
  const create = buildQueuedMutationParams(
    "createShopLedger",
    { data: { name: "Shop", walletId: "W-1", requestId: "s-1" } },
    "casey",
    admin,
  );
  const update = buildQueuedMutationParams(
    "updateShopLedger",
    { shopId: "SHOP-1", data: { name: "Renamed", requestId: "s-2" } },
    "casey",
    admin,
  );
  const market = buildQueuedMutationParams(
    "addShopMarket",
    { shopId: "SHOP-1", data: { date: "2026-10-01", products: [], requestId: "s-3" } },
    "casey",
    admin,
  );
  const marketDelete = buildQueuedMutationParams(
    "deleteShopMarket",
    { marketId: "M-1", data: { requestId: "s-4" } },
    "casey",
    admin,
  );
  const paymentDelete = buildQueuedMutationParams(
    "deleteShopPayment",
    { paymentId: "PM-1", data: { requestId: "s-5" } },
    "casey",
    admin,
  );

  assert.equal(create.action, "createShopLedger");
  assert.equal(create.params[1], null);
  assert.equal(create.params[0].name, "Shop");
  assert.equal(create.params[0].requestId, "s-1");

  assert.deepEqual(update.params, ["SHOP-1", { name: "Renamed", requestId: "s-2" }, null]);
  assert.equal(market.action, "addShopMarket");
  assert.equal(market.params[0], "SHOP-1");
  assert.deepEqual(marketDelete.params, ["M-1", { requestId: "s-4" }, null]);
  assert.deepEqual(paymentDelete.params, ["PM-1", { requestId: "s-5" }, null]);
});

test("shop replay is checked against the shop permission, not the wallet list", () => {
  const shopAdmin = { username: "casey", role: "USER", permissions: ["ADD_MARKET_RECORD"] };
  const allowed = buildQueuedMutationParams(
    "addShopMarket",
    { shopId: "SHOP-1", data: { date: "2026-10-01", products: [] } },
    "casey",
    shopAdmin,
  );
  assert.equal(allowed.action, "addShopMarket");

  assert.throws(
    () => buildQueuedMutationParams(
      "deleteShopMarket",
      { marketId: "M-1", data: {} },
      "casey",
      shopAdmin,
    ),
    /no longer permitted/,
  );
});
