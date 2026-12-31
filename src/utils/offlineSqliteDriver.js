// V2 web-only: native SQLite driver removed.
export const SQLITE_META_STORE = '__sqlite_meta__';
export const SQLITE_MIGRATION_KEY = '__migrated__';
export const SQLITE_OFFLINE_DB_NAME = 'amar_hisab_offline.db';
export async function openNativeSqliteDriver(){ return null; }
export function createSqliteDriver() {
  throw new Error('Native SQLite driver is not available in Amar Hisab V2 web build.');
}
export function isSqliteDriverAvailable(){ return false; }
