import test from "node:test";
import assert from "node:assert/strict";

import {
  SQLITE_MIGRATION_KEY,
  SQLITE_META_STORE,
  SQLITE_OFFLINE_DB_NAME,
  createSqliteDriver,
  openNativeSqliteDriver,
  isSqliteDriverAvailable,
} from "../src/utils/offlineSqliteDriver.js";

test("V2 web build exposes SQLite driver stubs only (no native SQLite)", async () => {
  assert.equal(SQLITE_OFFLINE_DB_NAME, "amar_hisab_offline.db");
  assert.equal(SQLITE_MIGRATION_KEY, "__migrated__");
  assert.equal(SQLITE_META_STORE, "__sqlite_meta__");
  assert.equal(isSqliteDriverAvailable(), false);
  assert.equal(await openNativeSqliteDriver(), null);
  assert.throws(() => createSqliteDriver(), /not available/i);
});
