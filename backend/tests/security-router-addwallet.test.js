"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { loadBackend } = require("./load-backend.js");

function request(params) {
  return {
    postData: {
      contents: JSON.stringify({ action: "addWallet", params }),
    },
  };
}

test("router accepts addWallet with a sixth initialAccounts array", () => {
  const ctx = loadBackend();
  const accounts = [
    { name: "Pocket Cash", accountTypeId: "AT-CASH", openingBalance: 125.5 },
  ];

  const parsed = ctx.parseAndValidateRequest_(
    request(["Travel", "BDT", null, null, null, accounts]),
  );

  assert.equal(parsed.error, undefined);
  assert.equal(parsed.action, "addWallet");
  assert.deepEqual(parsed.params[5], accounts);
});

test("router maps the bound caller to slot 5 and leaves initialAccounts in slot 6", () => {
  const ctx = loadBackend();
  const accounts = [{ name: "Cash", accountTypeId: "AT-CASH", openingBalance: 0 }];
  const parsed = ctx.parseAndValidateRequest_(
    request(["Travel", "BDT", null, null, null, accounts]),
  );

  const bound = ctx.bindCallerToParams_("addWallet", parsed.params, "admin");

  assert.equal(bound[0], "Travel");
  assert.equal(bound[1], "BDT");
  assert.equal(bound[4], "admin");
  assert.deepEqual(bound[5], accounts);
});

test("router still accepts the legacy five-argument addWallet call", () => {
  const ctx = loadBackend();
  const parsed = ctx.parseAndValidateRequest_(
    request(["Legacy", "SAR", 10, 20, null]),
  );

  assert.equal(parsed.error, undefined);
  assert.equal(parsed.params.length, 5);
});

test("router rejects a non-array sixth addWallet argument before the handler runs", () => {
  const ctx = loadBackend();
  const parsed = ctx.parseAndValidateRequest_(
    request(["Travel", "BDT", null, null, null, { name: "Cash" }]),
  );

  assert.ok(parsed.error);
  assert.equal(parsed.error.code, "INVALID_PARAMS");
  assert.match(parsed.error.message, /argument 6/);
});

test("router rejects unexpected non-empty arguments after initialAccounts", () => {
  const ctx = loadBackend();
  const parsed = ctx.parseAndValidateRequest_(
    request(["Travel", "BDT", null, null, null, [], "unexpected"]),
  );

  assert.ok(parsed.error);
  assert.equal(parsed.error.code, "INVALID_PARAMS");
  assert.match(parsed.error.message, /unexpected argument/);
});

test("addWallet schema permits the initialAccounts payload the client actually sends", () => {
  const ctx = loadBackend();
  // Mirrors api.addWallet(walletName, currency, initialAccounts) in src/utils/api.js
  const parsed = ctx.parseAndValidateRequest_(
    request([
      "Dynamic wallet",
      "SAR",
      null,
      null,
      null,
      [
        { name: "Al Rajhi", accountTypeId: "AT-BANK", openingBalance: "200.25" },
        { name: "Cash", accountTypeId: "AT-CASH", openingBalance: "0" },
      ],
    ]),
  );

  assert.equal(parsed.error, undefined);
  const bound = ctx.bindCallerToParams_("addWallet", parsed.params, "casey");
  assert.deepEqual(bound, [
    "Dynamic wallet",
    "SAR",
    null,
    null,
    "casey",
    [
      { name: "Al Rajhi", accountTypeId: "AT-BANK", openingBalance: "200.25" },
      { name: "Cash", accountTypeId: "AT-CASH", openingBalance: "0" },
    ],
  ]);
});
