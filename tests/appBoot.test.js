import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// Source-level guards for rules that are impossible to unit test without a
// browser but easy to regress while refactoring:
//   * every app open must start at the login screen (no silent session restore)
//   * the visible sync state and manual retry must stay wired into the shell
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

function read(...parts) {
  return readFileSync(join(root, ...parts), "utf8");
}

test("boot never restores a session from the stored token", () => {
  const app = read("src", "App.jsx");

  // checkingAuth must not start from an existing token.
  assert.match(app, /const \[checkingAuth, setCheckingAuth\] = useState\(false\)/);
  assert.doesNotMatch(app, /useState\(\(\) => session\.exists\(\)\)/);

  // The startup effect clears the token rather than validating it into a user.
  const startup = app.slice(
    app.indexOf("Startup: every app open"),
    app.indexOf("Revalidate the active session"),
  );
  assert.ok(startup.length > 0, "startup effect must stay documented");
  assert.match(startup, /session\.clear\(\)/);
  assert.match(startup, /localStorage\.removeItem\("hisab_user"\)/);
  assert.doesNotMatch(startup, /setCurrentUser/);
});

test("a reconnect revalidates the session and logs out on auth rejection", () => {
  const app = read("src", "App.jsx");

  assert.match(app, /api\s*\.\s*validateSession\(\)/);
  assert.match(app, /AUTH_FAILURE_CODES\.includes\(res\.code\)\) forceLogout\(\)/);
  // A network failure must not sign the user out.
  assert.match(app, /Network\/offline failure: keep the current session/);
});

test("the app shell mounts the sync status bar with manual sync", () => {
  const app = read("src", "App.jsx");

  assert.match(app, /import SyncStatusBar from "\.\/components\/SyncStatusBar\.jsx"/);
  assert.match(app, /<SyncStatusBar/);
  assert.match(app, /onSync=\{handleManualSync\}/);
  assert.match(app, /getSyncQueueSummary/);
  assert.match(app, /retryFailedSyncOps/);
  // Failure detail and retry labels are user-visible Bengali copy.
  const bar = read("src", "components", "SyncStatusBar.jsx");
  assert.match(bar, /বিস্তারিত/);
  assert.match(bar, /সিঙ্ক করুন/);
});

test("queue retries persist a backoff deadline and skip until it is due", () => {
  const db = read("src", "utils", "offlineDb.js");
  const engine = read("src", "utils", "syncEngine.js");

  assert.match(db, /nextAttemptAt: computeNextAttemptAt\(attempts\)/);
  // Done/failed entries must clear the deadline so they never look scheduled.
  assert.match(db, /status: "done"[\s\S]*?nextAttemptAt: null/);
  assert.match(db, /status: "failed"[\s\S]*?nextAttemptAt: null/);
  assert.match(engine, /isEntryDue\(entry\)/);
  assert.match(engine, /options\.force/);
});

test("optimistic rows keep the business date, local time and sync state apart", () => {
  const rows = read("src", "utils", "offlineTransactions.js");

  assert.match(rows, /TransactionDateTime/);
  assert.match(rows, /CreatedLocallyAt/);
  assert.match(rows, /TimezoneOffset/);
  assert.match(rows, /SyncStatus/);
  assert.match(rows, /SyncedAt/);
  assert.match(rows, /ServerReceivedAt/);
  // The server payload keeps receiving the unchanged yyyy-MM-dd date field.
  assert.match(rows, /Date: date/);
});
