import test from "node:test";
import assert from "node:assert/strict";

import { createPageGates } from "../src/utils/permissions.js";

function build(perms, role = "user") {
  const set = new Set(perms);
  const can = (perm) => set.has(perm);
  const canAny = (list) => (list || []).some((perm) => can(perm));
  return createPageGates({ can, canAny, role });
}

test("page gates open only for the matching actions", () => {
  const gates = build(["ADD_USER", "ADD_WALLET"]);

  assert.equal(gates.canManageUsers, true);
  assert.equal(gates.canManageWallets, true);
  // Account management reuses the wallet perms, so Settings opens too.
  assert.equal(gates.canManageSettings, true);
  assert.equal(gates.canLoan, false);
  assert.equal(gates.canShopLedger, false);
  assert.equal(gates.canSavings, false);
});

test("settings opens for any single manager permission", () => {
  for (const perm of ["BACKUP_RESTORE", "MANAGE_CATEGORIES", "MANAGE_CURRENCIES", "MANAGE_ACCOUNTS"]) {
    assert.equal(build([perm]).canManageSettings, true, perm);
  }
});

test("admins see savings without an explicit savings grant", () => {
  assert.equal(build([], "Admin").canSavings, true);
  assert.equal(build([], "ADMIN").canSavings, true);
  assert.equal(build([], "user").canSavings, false);
});

test("savings type gates map to their own permission", () => {
  const gates = build(["SAVINGS_FIXED"]);

  assert.equal(gates.canSavings, true);
  assert.equal(gates.canSavingsType("FIXED"), true);
  assert.equal(gates.canSavingsType("GROUP"), false);
  assert.equal(gates.canSavingsType("FLEXIBLE"), false);
  // Unknown type falls back to the page-level gate.
  assert.equal(gates.canSavingsType("WHATEVER"), true);
});

test("loan creation and editing are separate gates", () => {
  assert.equal(build(["LOAN_GIVE"]).canAddLoan, true);
  assert.equal(build(["LOAN_GIVE"]).canEditLoan, false);
  assert.equal(build(["MANAGE_LOANS"]).canAddLoan, true);
  assert.equal(build(["MANAGE_LOANS"]).canEditLoan, true);
});

test("savings creation accepts any type or the manage grant", () => {
  for (const perm of ["SAVINGS_GROUP", "SAVINGS_FIXED", "SAVINGS_FLEXIBLE", "MANAGE_SAVINGS"]) {
    assert.equal(build([perm]).canCreateSavings, true, perm);
  }
  assert.equal(build(["VIEW_SAVINGS"]).canCreateSavings, false);
});
