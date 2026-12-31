import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildRestoreBackup, canRemapSpreadsheet } from "../src/utils/backupRestore.js";
import { createPageGates } from "../src/utils/permissions.js";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("remap flag: only explicit Admin opt-in, smuggled flag stripped", () => {
  const preview = { allowSpreadsheetRemap: true, restoreMaster: true, wallets: [] };
  assert.equal(buildRestoreBackup(preview, { role: "Admin" }, false, false).allowSpreadsheetRemap, undefined);
  assert.equal(buildRestoreBackup(preview, { role: "Admin" }, false, true).allowSpreadsheetRemap, true);
  assert.equal(buildRestoreBackup(preview, { role: "Sub-Admin" }, false, true).allowSpreadsheetRemap, undefined);
  assert.equal(canRemapSpreadsheet({ role: "Admin" }), true);
  assert.equal(canRemapSpreadsheet({ role: "User" }), false);
});

test("CHANGE_USER_PASSWORD alone reaches users page gate", () => {
  const can = (p) => p === "CHANGE_USER_PASSWORD";
  const gates = createPageGates({ can, canAny: (ps) => ps.some(can), role: "Sub-Admin" });
  assert.equal(gates.canManageUsers, true);
});

test("offline hint, expiry timer, nav shrink, more menu, PIN warning wired", () => {
  const app = read("src/App.jsx");
  assert.match(app, /offlineSession=\{isOfflineSession\(\)\}/);
  assert.match(app, /getOfflineCredentialRecord\(currentUser\.username, 0\)/);
  assert.match(app, /flex-1 basis-0 min-w-0/);
  assert.doesNotMatch(app, /min-w-\[58px\]/);
  assert.match(app, /label="আরও"/);
  assert.match(app, /setActiveTab\("auditlog"\)/);
  const bar = read("src/components/SyncStatusBar.jsx");
  assert.match(bar, /logout করে online login করুন/);
  assert.match(bar, /!offlineSession/);
  const users = read("src/pages/UserManagementView.jsx");
  assert.match(users, /unsynced \(সিঙ্ক না হওয়া\)/);
  assert.match(users, /PIN reset করবেন\?/);
  const backup = read("src/pages/BackupRestoreView.jsx");
  assert.match(backup, /Spreadsheet remap \(শুধু Admin\)/);
});
