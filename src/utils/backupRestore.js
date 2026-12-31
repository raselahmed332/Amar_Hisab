// Pure helpers for the backup-restore preview (BackupRestoreView).
//
// Master (control-plane) restore is the dangerous path: it rewrites the
// master spreadsheet (users, permissions, wallet registry), not just wallet
// data. The backend only honours it when the backup object carries
// `restoreMaster: true` AND the caller is an Admin; these helpers make sure
// the frontend only ever sets that flag from an explicit Admin opt-in on a
// backup that actually contains a master snapshot.
//
// A backup FILE must never be able to smuggle the flag in: buildRestoreBackup
// always strips any restoreMaster the file arrived with and re-adds it only
// when every condition holds.

// Role conventions in this codebase are mixed ("Admin" from login/user rows,
// "ADMIN" in some checks), so compare normalised, never by exact string.
// SUB_ADMIN is deliberately not ADMIN.
export function isAdminUser(currentUser) {
  const role = currentUser?.role ?? currentUser?.Role ?? "";
  const key = String(role).trim().toUpperCase().replace(/[- ]/g, "_").replace(/_+/g, "_");
  return key === "ADMIN";
}

// The master-restore opt-in is only offered when there is a master snapshot
// to restore and the current user is an Admin.
export function canRestoreMaster(currentUser, preview) {
  return Boolean(preview?.masterBackup) && isAdminUser(currentUser);
}

// The exact object handed to onImport. restoreMaster is set only for an
// Admin who explicitly checked the opt-in on a backup with a master
// snapshot; in every other case the key is absent (never false-but-present
// from the file, never set for a non-admin).
export function buildRestoreBackup(preview, currentUser, restoreMasterChecked, remapChecked = false) {
  const backup = { ...preview };
  delete backup.restoreMaster;
  // Same anti-smuggling rule for spreadsheet remapping: only an Admin who
  // explicitly checked the remap opt-in may set it. The backend re-checks
  // the Admin role and still refuses currency/WalletID mismatches.
  delete backup.allowSpreadsheetRemap;
  if (restoreMasterChecked && canRestoreMaster(currentUser, preview)) {
    backup.restoreMaster = true;
  }
  if (remapChecked && isAdminUser(currentUser)) {
    backup.allowSpreadsheetRemap = true;
  }
  return backup;
}

// Remap opt-in is Admin-only (backend enforces too).
export function canRemapSpreadsheet(currentUser) {
  return isAdminUser(currentUser);
}
