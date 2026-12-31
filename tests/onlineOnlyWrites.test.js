import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// Wallet and user creation are deliberately online-only. These source checks
// lock the UI contract so a future edit cannot quietly restore the old
// "saved offline" path that could replay an unsafe create.

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

function read(...parts) {
  return readFileSync(join(root, ...parts), "utf8");
}

test("wallet creation no longer queues offline writes", () => {
  const source = read("src", "pages", "WalletManagementView.jsx");

  assert.doesNotMatch(source, /queueOfflineMutation\(\s*['"]addWallet['"]/);
  assert.match(source, /runOrQueueOffline\(\{[\s\S]*?operation:\s*['"]addWallet['"]/);
  assert.match(source, /navigator\.onLine !== false/);
});

test("user creation refuses offline before calling the API", () => {
  const source = read("src", "pages", "UserManagementView.jsx");

  assert.match(source, /navigator\.onLine === false/);
  assert.match(source, /ইউজার তৈরি করতে ইন্টারনেট সংযোগ প্রয়োজন/);

  const guard = source.indexOf("navigator.onLine === false");
  const call = source.indexOf("api.addUser(");
  assert.ok(guard !== -1 && call !== -1, "guard and addUser call must both exist");
  assert.ok(guard < call, "the offline guard must run before api.addUser");
});
