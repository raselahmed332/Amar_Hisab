"use strict";

// Security scan (2026-12-30): permission-bypass attempts driven through the
// real doPost router + session binding, not direct handler calls, so a
// forged username in params is tested exactly as an attacker would send it.
// Every attempt must be refused AND leave state unchanged.

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  seedV2LegacyContext, addUser, registerWallet, addAccountRow, walletSheet,
} = require("./v2-fixture.js");

const PIN = "secret123";

function setup() {
  const ctx = seedV2LegacyContext({ sharedCache: true });
  ctx.ContentService = {
    createTextOutput: (s) => ({ getContent: () => s, setMimeType() { return this; } }),
    MimeType: { JSON: "json" },
  };
  addUser(ctx, "rafi", "User", ["W001"]);
  addUser(ctx, "sub", "Sub-Admin", ["W001", "W002"]);
  // Fixture users carry a placeholder PIN; give everyone a real hash so the
  // tests log in through the genuine login path and hold real tokens.
  ctx.getUsersSheet_()._rows().forEach((r) => { r[2] = ctx.hashPin_(PIN); });
  ctx.cacheClear_("user");

  const post = (action, params, token) => JSON.parse(
    ctx.doPost({ postData: { contents: JSON.stringify({ action, params, token }) } }).getContent(),
  );
  const login = (username) => {
    const res = post("login", [username, PIN]);
    assert.equal(res.status, "SUCCESS", "login " + username + ": " + res.message);
    return res.token;
  };
  return { ctx, post, login };
}

function txnRows(ctx, walletId) {
  const sheet = walletSheet(ctx, walletId, "Transactions");
  return sheet ? sheet.getLastRow() : 0;
}

test("unauthenticated and forged-token requests are refused", () => {
  const { post } = setup();
  for (const [action, params] of [
    ["getInitialData", ["admin"]],
    ["getBackupData", ["admin"]],
    ["addTransaction", [{ user: "admin", type: "Income", walletId: "W001", account: "Cash", amount: 1, date: "2026-01-10" }]],
    ["deleteUser", ["rafi", "admin"]],
  ]) {
    const noToken = post(action, params, undefined);
    assert.equal(noToken.status, "ERROR", action + " without token");
    assert.equal(noToken.code, "AUTH_REQUIRED", action + " code");

    const forged = post(action, params, "forged-token-1234567890abcdef");
    assert.equal(forged.status, "ERROR", action + " with forged token");
    assert.ok(["SESSION_EXPIRED", "INVALID_SESSION"].includes(forged.code), action + " forged code " + forged.code);

    const malformed = post(action, params, "'; DROP TABLE Users; --");
    assert.equal(malformed.status, "ERROR", action + " with malformed token");
    assert.equal(malformed.code, "INVALID_SESSION", action + " malformed code");
  }
  // Prototype-polluting / unknown actions never resolve to a handler.
  for (const action of ["constructor", "__proto__", "toString", "dropEverything"]) {
    const res = post(action, [], undefined);
    assert.equal(res.status, "ERROR", "action " + action);
  }
});

test("forged username in params is overwritten by the session identity", () => {
  const { ctx, post, login } = setup();
  const rafi = login("rafi"); // access: W001 only

  // Claims to be admin, targets a wallet rafi cannot access.
  const before = txnRows(ctx, "W002");
  const res = post("addTransaction", [{
    user: "admin", type: "Income", walletId: "W002", account: "Bank",
    amount: 100, date: "2026-01-10", clientId: "sec-forged-1",
  }], rafi);
  assert.equal(res.status, "ERROR");
  assert.equal(res.code, "WALLET_ACCESS_DENIED");
  assert.equal(txnRows(ctx, "W002"), before, "nothing written to W002");

  // getInitialData claiming to be admin still returns only rafi's wallets.
  const data = post("getInitialData", ["admin"], rafi);
  assert.equal(data.status, "SUCCESS");
  assert.equal(JSON.stringify(data.wallets.map((w) => w.WalletID)), JSON.stringify(["W001"]));
  assert.equal(data.user.username, "rafi");

  // addUser with the caller slot forged to "admin" creates nobody.
  const add = post("addUser",
    ["Evil", "evil", "evil1234", "Admin", [], ["W001", "W002"], "admin"], rafi);
  assert.equal(add.status, "ERROR");
  assert.equal(ctx.getUserRecord_("evil"), null);
});

test("role escalation attempts by User and Sub-Admin are refused", () => {
  const { ctx, post, login } = setup();
  const rafi = login("rafi");
  const sub = login("sub");

  for (const [label, token, action, params] of [
    ["user promotes self", rafi, "changeUserRole", ["rafi", "Admin", "admin"]],
    ["user grants self permissions", rafi, "updateUserPermissions", ["rafi", ["MANAGE_USERS", "VIEW_AUDIT_LOG"], "admin"]],
    ["user grants self wallet access", rafi, "updateUserWalletAccess", ["rafi", ["W001", "W002"], "admin"]],
    ["user deactivates admin", rafi, "setUserStatus", ["admin", "Inactive", "admin"]],
    ["sub-admin creates Admin", sub, "addUser", ["Evil2", "evil2", "evil1234", "Admin", [], [], "admin"]],
    ["sub-admin creates Sub-Admin", sub, "addUser", ["Evil3", "evil3", "evil1234", "Sub-Admin", [], [], "admin"]],
    ["sub-admin promotes self", sub, "changeUserRole", ["sub", "Admin", "admin"]],
    ["sub-admin grants self permissions", sub, "updateUserPermissions", ["sub", ["MANAGE_USERS"], "admin"]],
  ]) {
    const res = post(action, params, token);
    assert.equal(res.status, "ERROR", label + " must be refused, got " + JSON.stringify(res));
  }
  assert.equal(ctx.getUserRecord_("rafi").Role, "User");
  assert.equal(ctx.getUserRecord_("sub").Role, "Sub-Admin");
  assert.equal(ctx.getUserRecord_("evil2"), null);
  assert.equal(ctx.getUserRecord_("evil3"), null);
  assert.equal(String(ctx.getUserRecord_("admin").Status).toLowerCase(), "active");
  assert.equal(JSON.stringify(ctx.getUserWalletAccess_(ctx.getUserRecord_("rafi"))), JSON.stringify(["W001"]));
});

test("wallet-id traversal / injection strings are refused, nothing written", () => {
  const { ctx, post, login } = setup();
  const admin = login("admin");
  const evilIds = [
    "../../etc/passwd", "W001' OR '1'='1", "=IMPORTXML(\"https://evil.example\")",
    "W001;DROP", "__proto__", "W001\nW002", "W999",
  ];
  const before = txnRows(ctx, "W001");
  evilIds.forEach((walletId, i) => {
    const res = post("addTransaction", [{
      user: "admin", type: "Income", walletId, account: "Cash",
      amount: 1, date: "2026-01-10", clientId: "sec-inj-" + i,
    }], admin);
    assert.equal(res.status, "ERROR", "walletId " + JSON.stringify(walletId));
  });
  assert.equal(txnRows(ctx, "W001"), before, "no injection row written");

  // Access grants cannot invent wallets either.
  const grant = post("updateUserWalletAccess", ["rafi", ["W001", "../../W002"], "admin"], admin);
  assert.equal(grant.status, "ERROR");
  assert.equal(JSON.stringify(ctx.getUserWalletAccess_(ctx.getUserRecord_("rafi"))), JSON.stringify(["W001"]));
});

test("archived wallet mutations are refused even for Admin and access holders", () => {
  const { ctx, post, login } = setup();
  registerWallet(ctx, { walletId: "W003", name: "Old", currency: "BDT", status: "Archived" });
  addAccountRow(ctx, "W003", ["Cash", "W003", "AT-CASH", "Cash", "BDT", 10, "Active", "t", "t"]);
  const admin = login("admin");
  const before = txnRows(ctx, "W003");
  const res = post("addTransaction", [{
    user: "admin", type: "Income", walletId: "W003", account: "Cash",
    amount: 50, date: "2026-01-10", clientId: "sec-arch-1",
  }], admin);
  assert.equal(res.status, "ERROR");
  assert.equal(res.code, "WALLET_ARCHIVED");
  assert.equal(txnRows(ctx, "W003"), before, "archived ledger untouched");
  assert.equal(ctx.getAccountBalance_("W003", "Cash"), 10);
});

test("admin-only actions are refused for User and Sub-Admin", () => {
  const { ctx, post, login } = setup();
  const attempts = [
    ["getBackupData", ["admin"]],
    ["importBackup", [{}, "admin"]],
    ["deleteUser", ["rafi", "admin"]],
    ["resetPin", ["admin", "hacked123", "admin"]],
    ["retryWalletProvisioning", ["W001", "admin", []]],
    ["addCurrency", [{ code: "XXX", symbol: "x", decimals: 2 }, "admin"]],
    ["runAuditCleanup", ["admin"]],
  ];
  for (const username of ["rafi", "sub"]) {
    const token = login(username);
    for (const [action, params] of attempts) {
      const res = post(action, params, token);
      assert.equal(res.status, "ERROR", username + " -> " + action + " got " + JSON.stringify(res).slice(0, 160));
    }
  }
  assert.ok(ctx.getUserRecord_("rafi"), "rafi not deleted");
  // Admin PIN was not reset by the attempts: original login still works.
  assert.equal(post("login", ["admin", PIN]).status, "SUCCESS");
  assert.equal(post("login", ["admin", "hacked123"]).status, "ERROR");
});

test("PIN brute force locks out after 5 failures with a generic message", () => {
  const { ctx, post } = setup();
  const messages = new Set();
  for (let i = 0; i < 5; i++) {
    const res = post("login", ["rafi", "wrong-" + i]);
    assert.equal(res.status, "ERROR");
    messages.add(res.message);
  }
  assert.equal(ctx.isLoginLocked_("rafi"), true, "locked at threshold");
  // Correct PIN while locked: still refused, same generic message.
  const locked = post("login", ["rafi", PIN]);
  assert.equal(locked.status, "ERROR");
  messages.add(locked.message);
  // Unknown username: identical message (no enumeration oracle).
  const unknown = post("login", ["nosuchuser", "whatever1"]);
  assert.equal(unknown.status, "ERROR");
  messages.add(unknown.message);
  assert.equal(messages.size, 1, "all failures share one generic message: " + [...messages].join(" | "));
});
