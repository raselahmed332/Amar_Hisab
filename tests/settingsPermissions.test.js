import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const settings = readFileSync(join(root, "src", "pages", "SettingsView.jsx"), "utf8");
const perms = readFileSync(join(root, "src", "utils", "permissions.js"), "utf8");
const backendAccounts = readFileSync(join(root, "backend", "Accounts.gs"), "utf8");

test("Settings account-type and financial-account gates use the real MANAGE_ACCOUNTS permission", () => {
  assert.doesNotMatch(settings, /MANAGE_ACCOUNT_TYPES/, "obsolete nonexistent permission must not appear");
  assert.match(settings, /if \(!can\('MANAGE_ACCOUNTS'\)\) return null;/);
  assert.match(settings, /if \(can\('MANAGE_ACCOUNTS'\)\) load\(\);/);
  assert.match(perms, /"MANAGE_ACCOUNTS"/);
  assert.match(backendAccounts, /requirePermission_\(adminUsername, "MANAGE_ACCOUNTS"\)/);
  assert.match(settings, /Add account type/);
});
