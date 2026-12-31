// ---------------- USER / PERMISSION HELPERS ----------------

// ---------------- PIN POLICY (one rule, every path) ----------------
//
// Three entry points can set a credential: addUser (an Admin creates an
// account), resetPin (an Admin resets one) and updateUserProfile (the owner
// changes their own). They all run the same three checks, in the same order,
// through normalizePin_():
//
//   1. the value must already be a STRING. It used to be run through
//      String() first, which quietly turned pin:true into the four-character
//      PIN "true" and pin:{} into "[object Object]" on the self-service path,
//   2. it must not contain control characters (a newline in a credential is a
//      hazard for any later CSV/row export),
//   3. once trimmed, it must be MIN_PIN_LENGTH..MAX_PIN_LENGTH characters.
//
// Whitespace is TRIMMED rather than rejected, because the three screens trim
// differently (the Admin reset prompt trims, the self-service form did not).
// Trimming inside the shared helper is what makes one typed PIN behave
// identically no matter which screen set it; the value that gets hashed is
// the trimmed one, so a login can never be typed two ways.
var PIN_CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

var COMMON_PINS_ = [
  "123456", "1234567", "12345678", "123456789", "1234567890",
  "654321", "7654321", "87654321", "987654321",
  "000000", "111111", "222222", "333333", "444444",
  "555555", "666666", "777777", "888888", "999999",
  "123123", "112233", "121212", "111222", "123321",
  "password", "qwerty", "abc123", "letmein", "admin123",
  "iloveyou", "football", "sunshine", "princess", "welcome",
];

// A PIN is "common" when it is on the deny-list, is one repeated character,
// is a straight ascending/descending run (123456, abcdef, 654321), or is a
// short pattern repeated (121212, abcabc). Checked case-insensitively.
function isCommonPin_(pin) {
  var s = String(pin || "").toLowerCase();
  if (!s) return true;
  if (COMMON_PINS_.indexOf(s) !== -1) return true;
  if (/^(.)\1+$/.test(s)) return true;
  var ascending = true, descending = true;
  for (var i = 1; i < s.length; i++) {
    if (s.charCodeAt(i) !== s.charCodeAt(i - 1) + 1) ascending = false;
    if (s.charCodeAt(i) !== s.charCodeAt(i - 1) - 1) descending = false;
  }
  if (ascending || descending) return true;
  for (var len = 1; len <= s.length / 2; len++) {
    if (s.length % len !== 0) continue;
    var unit = s.slice(0, len), repeated = true;
    for (var j = len; j < s.length; j += len) {
      if (s.slice(j, j + len) !== unit) { repeated = false; break; }
    }
    if (repeated) return true;
  }
  return false;
}

function normalizePin_(pin) {
  if (typeof pin !== "string") return null;
  if (PIN_CONTROL_CHARS_RE.test(pin)) return null;
  var trimmed = pin.replace(/^\s+|\s+$/g, "");
  if (trimmed.length < MIN_PIN_LENGTH || trimmed.length > MAX_PIN_LENGTH) return null;
  if (isCommonPin_(trimmed)) return null;
  return trimmed;
}

// True when an EXISTING credential already satisfies today's policy. Used
// at login to flag (not block) accounts whose PIN predates the policy.
function pinMeetsCurrentPolicy_(pin) {
  return normalizePin_(pin) !== null;
}

function isValidPin_(pin) { return normalizePin_(pin) !== null; }

function pinError_() {
  return "PIN " + MIN_PIN_LENGTH + "-" + MAX_PIN_LENGTH +
    " অক্ষরের হতে হবে এবং সাধারণ/সহজ PIN (যেমন 123456, 000000) ব্যবহার করা যাবে না।";
}

function safeJsonParse_(str, fallback) {
  try {
    var v = JSON.parse(str);
    return Array.isArray(v) ? v : fallback;
  } catch (e) { return fallback; }
}

function normalizeUsername_(username) {
  if (typeof username !== "string") return "";
  return username.trim().replace(/[\u0000-\u001f\u007f]/g, "");
}

function userFromRow_(row, rowIndex) {
  return {
    _row: rowIndex,
    Username: row[0], FullName: row[1] || row[0], PIN: row[2], Role: row[3], Status: row[4],
    Permissions: safeJsonParse_(row[5], []), WalletAccess: safeJsonParse_(row[6], []),
    ProfilePic: row[7] || "", DefaultCurrency: row[8] || "", DefaultAccount: row[9] || "",
    CreatedAt: row[10], UpdatedAt: row[11],
    SessionVersion: Number(row[12] || 0) || 0,
  };
}

// Row lookup used by the security helpers (session version bump) so a write
// never has to depend on a caller happening to already hold the user record.
function findUserRowIndex_(username) {
  var key = normalizeUsername_(username).toLowerCase();
  var sheet = getUsersSheet_();
  if (sheet.getLastRow() < 2) return -1;
  var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < data.length; i++) {
    if (String(data[i][0]).trim().toLowerCase() === key) return i + 2;
  }
  return -1;
}

function getUserRecord_(username) {
  var key = normalizeUsername_(username).toLowerCase();
  var cached = cacheGet_("user", key);
  if (cached !== undefined) return cached;

  var sheet = getUsersSheet_();
  if (sheet.getLastRow() < 2) return null;
  var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, USER_HEADERS.length).getValues();
  for (var i = 0; i < data.length; i++) {
    if (String(data[i][0]).trim().toLowerCase() === key) {
      var user = userFromRow_(data[i], i + 2);
      cachePut_("user", key, user);
      return user;
    }
  }
  return null;
}

function getAllUsers_() {
  var sheet = getUsersSheet_();
  if (sheet.getLastRow() < 2) return [];
  var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, USER_HEADERS.length).getValues();
  var out = [];
  for (var i = 0; i < data.length; i++) out.push(userFromRow_(data[i], i + 2));
  return out;
}

function isAdminRecord_(user) {
  return !!user && String(user.Role) === "Admin" && String(user.Status).toLowerCase() === "active";
}

function normalizeAction_(action) {
  var key = String(action || "");
  if (ALL_PERMISSIONS.indexOf(key) !== -1) return key;
  if (LEGACY_TO_NEW.hasOwnProperty(key)) return LEGACY_TO_NEW[key];
  return null;
}

function normalizeActions_(actions) {
  if (!Array.isArray(actions)) return [];
  var out = [];
  actions.forEach(function (a) {
    var n = normalizeAction_(a);
    if (n && out.indexOf(n) === -1) out.push(n);
  });
  return out;
}

// Only admin-grantable permissions may be persisted on a non-Admin user.
function sanitizeGrantableActions_(actions) {
  return normalizeActions_(actions).filter(function (p) {
    return GRANTABLE_PERMISSIONS.indexOf(p) !== -1;
  });
}

// Effective permissions:
//   Admin                  -> everything
//   non-Admin, no wallets  -> NOTHING usable (even stored perms are inert)
//   non-Admin with wallets -> default wallet actions + stored grantables
function getEffectivePermissions_(user) {
  if (!user) return [];
  if (isAdminRecord_(user)) return ALL_PERMISSIONS.slice();
  if (!getUserWalletAccess_(user).length) return [];
  var effective = DEFAULT_WALLET_ACTIONS.slice();
  normalizeActions_(user.Permissions || []).forEach(function (p) {
    if (ADDITIONAL_PERMISSIONS.indexOf(p) !== -1 && effective.indexOf(p) === -1) effective.push(p);
  });
  return effective;
}

function getUserPermissions_(user) {
  return getEffectivePermissions_(user);
}

var WALLET_ACCESS_HEADERS = ['AccessID','Username','WalletID','CanAccess','GrantedBy','CreatedAt','UpdatedAt'];

function getWalletAccessSheet_() {
  return getMasterOrCreateSheet_('WalletAccess', WALLET_ACCESS_HEADERS);
}

// One-time migration of legacy Users.WalletAccess JSON into the master
// WalletAccess table. Idempotent: only called when the user has no rows there.
function migrateWalletAccessIfNeeded_(user) {
  if (!user) return;
  var legacy = (user.WalletAccess || []).map(String).filter(function (x) { return !!x; });
  if (!legacy.length) return;
  var sheet = getWalletAccessSheet_();
  var uname = String(user.Username || '');
  var unameLc = uname.toLowerCase();
  var last = sheet.getLastRow();
  if (last >= 2) {
    var existing = sheet.getRange(2, 2, last - 1, 1).getValues();
    for (var i = 0; i < existing.length; i++) {
      if (String(existing[i][0] || '').toLowerCase() === unameLc) return;
    }
  }
  var ts = nowStr();
  var rows = legacy.map(function (wid) {
    return [Utilities.getUuid(), uname, wid, true, 'system', ts, ts];
  });
  sheet.getRange(last + 1, 1, rows.length, WALLET_ACCESS_HEADERS.length).setValues(rows);
  cacheRemove_("walletAccess", unameLc);
}

function getUserWalletAccess_(user) {
  if (!user) return [];
  if (isAdminRecord_(user)) return getAllWalletIds_();
  var legacy = (user.WalletAccess || []).map(String).filter(function(x){ return !!x; });
  try {
    var sheet = getWalletAccessSheet_();
    var last = sheet.getLastRow();
    var uname = String(user.Username || '').toLowerCase();
    var hasRows = false;
    if (last >= 2) {
      var names = sheet.getRange(2,2,last-1,1).getValues();
      for (var i=0;i<names.length;i++) { if (String(names[i][0]||'').toLowerCase() === uname) { hasRows = true; break; } }
    }
    if (!hasRows && legacy.length) {
      migrateWalletAccessIfNeeded_(user);
      last = sheet.getLastRow();
      hasRows = false;
      if (last >= 2) {
        var names2 = sheet.getRange(2,2,last-1,1).getValues();
        for (var j=0;j<names2.length;j++) { if (String(names2[j][0]||'').toLowerCase() === uname) { hasRows = true; break; } }
      }
    }
    if (hasRows) {
      var rows = last >= 2 ? sheet.getRange(2,1,last-1,7).getValues() : [];
      var out = [];
      for (var k=0;k<rows.length;k++) {
        if (String(rows[k][1] || '').toLowerCase() !== uname) continue;
        var can = rows[k][3];
        if (can === true || String(can).toLowerCase() === 'true') out.push(String(rows[k][2] || ''));
      }
      return out.filter(Boolean);
    }
  } catch (e) { /* fallback below */ }
  return legacy;
}

// A11: auto-grant a wallet's creator access to the wallet they created.
// Only for a non-Admin creator who actually holds the ADD_WALLET grant
// (stored permissions; effective permissions need an existing wallet, which
// a creator recovering their only wallet may not have). Admins already see
// every wallet, so no row is written for them. Idempotent: an existing
// WalletAccess row for (user, wallet) is reused/reactivated, never
// duplicated, so provisioning resume/retry can call this safely. The legacy
// Users.WalletAccess JSON is kept in sync like updateUserWalletAccess does.
// No session bump: this only WIDENS the creator's own access and every
// request re-derives wallet access from the sheet, so bumping would just
// log the creator out right after creating the wallet. Throws on a sheet
// write failure so provisioning stays resumable instead of activating a
// wallet its creator cannot reach.
function grantWalletCreatorAccess_(username, walletId) {
  var user = getUserRecord_(username);
  if (!user || String(user.Status).toLowerCase() !== "active") return false;
  if (isAdminRecord_(user)) return false;
  if (normalizeActions_(user.Permissions || []).indexOf("ADD_WALLET") === -1) return false;
  var wid = String(walletId || "");
  if (!wid) return false;
  // Materialize any legacy JSON access into WalletAccess first, so appending
  // the creator row cannot silently drop wallets the user already had (once
  // any WalletAccess row exists it is authoritative over the legacy JSON).
  getUserWalletAccess_(user);
  var sheet = getWalletAccessSheet_();
  var unameLc = String(user.Username || "").toLowerCase();
  var last = sheet.getLastRow();
  var ts = nowStr();
  var foundRow = -1;
  if (last >= 2) {
    var rows = sheet.getRange(2, 1, last - 1, WALLET_ACCESS_HEADERS.length).getValues();
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i][1] || "").toLowerCase() === unameLc && String(rows[i][2] || "") === wid) {
        foundRow = i + 2;
        break;
      }
    }
  }
  if (foundRow === -1) {
    sheet.appendRow([Utilities.getUuid(), formulaSafeText_(String(user.Username)), wid, true,
      formulaSafeText_(String(user.Username)), ts, ts]);
  } else {
    sheet.getRange(foundRow, 4, 1, 1).setValue(true);
    sheet.getRange(foundRow, 7, 1, 1).setValue(ts);
  }
  var legacy = (user.WalletAccess || []).map(String).filter(function (x) { return !!x; });
  if (legacy.indexOf(wid) === -1) {
    legacy.push(wid);
    getUsersSheet_().getRange(user._row, USER_COL_WALLET_ACCESS, 1, 1).setValue(JSON.stringify(legacy));
    getUsersSheet_().getRange(user._row, USER_COL_UPDATED_AT, 1, 1).setValue(ts);
  }
  cacheRemove_("walletAccess", unameLc);
  cacheRemove_("user", user.Username);
  return true;
}

function hasPermission_(username, action) {
  var user = getUserRecord_(username);
  if (!user || String(user.Status).toLowerCase() !== "active") return false;
  return getEffectivePermissions_(user).indexOf(action) !== -1;
}

function hasWalletAccess_(username, walletId) {
  var user = getUserRecord_(username);
  if (!user || String(user.Status).toLowerCase() !== "active") return false;
  return getUserWalletAccess_(user).indexOf(String(walletId)) !== -1;
}

function isAdmin(username) {
  return isAdminRecord_(getUserRecord_(username));
}

function requirePermission_(username, perm) {
  if (!hasPermission_(username, perm)) return permissionDenied_();
  return null;
}

function requireWalletAccess_(username, walletId) {
  if (!hasWalletAccess_(username, walletId)) return walletAccessDenied_();
  return null;
}

function hasAnyUserMgmtPermission_(username) {
  return ["ADD_USER", "EDIT_USER", "DELETE_USER", "MANAGE_USER_PERMISSIONS"].some(function (p) {
    return hasPermission_(username, p);
  });
}

// Central authorization, and the ONLY order the app uses:
//
//     Wallet Access  ->  Permission  ->  Action
//
// A caller with no wallet access is denied before their permission list is even
// consulted (so a permission can never grant access to a wallet), and a wallet
// the caller cannot reach is denied before the action-specific permission is
// checked. Admin short-circuits to "allow" with full system access.
// Returns null when allowed, otherwise a structured error.
function authorize_(username, action, walletIds) {
  var user = getUserRecord_(username);
  if (!user || String(user.Status).toLowerCase() !== "active") {
    return errCode_(ERR.INVALID_SESSION, "Unauthorized.");
  }
  if (isAdminRecord_(user)) return null;
  var accessible = getUserWalletAccess_(user);
  if (!accessible || !accessible.length) {
    return walletAccessDenied_("You do not have access to any wallet.");
  }
  var ids = Array.isArray(walletIds) ? walletIds : (walletIds ? [walletIds] : []);
  for (var i = 0; i < ids.length; i++) {
    if (accessible.indexOf(String(ids[i])) === -1) return walletAccessDenied_();
  }
  return requirePermission_(username, action);
}

function countActiveAdmins_() {
  return getAllUsers_().filter(function (u) {
    return String(u.Role) === "Admin" && String(u.Status).toLowerCase() === "active";
  }).length;
}

function publicUser_(user) {
  return {
    username: user.Username, fullName: user.FullName, role: user.Role, status: user.Status,
    permissions: getUserPermissions_(user), walletAccess: getUserWalletAccess_(user),
    profilePic: user.ProfilePic, defaultCurrency: user.DefaultCurrency, defaultAccount: user.DefaultAccount,
  };
}

// NOTE: PIN hashing / verification and the legacy-plaintext migration fallback
// now live in Security.gs so that all credential handling is in one file.

function ensureInitialAdmin_(userSheet) {
  if (!userSheet) throw new Error('Initial admin setup failed: Users sheet unavailable.');
  if (userSheet.getLastRow() >= 2) return { created:false, reason:'users_exist' };
  var props = PropertiesService.getScriptProperties();
  var username = String(props.getProperty("INITIAL_ADMIN_USERNAME") || '').trim();
  var pin = props.getProperty("INITIAL_ADMIN_PIN");
  if (!username || !pin) {
    throw new Error('Initial admin setup required: set Script Properties INITIAL_ADMIN_USERNAME and INITIAL_ADMIN_PIN, then run setup again.');
  }
  if (!isValidUsername_(username)) throw new Error('Initial admin setup failed: INITIAL_ADMIN_USERNAME is invalid.');
  // Bootstrap credential: set by the operator in Script Properties (never
  // through the app) and deleted right after first use. It is accepted at
  // the legacy minimum so an existing deployment's configured bootstrap
  // cannot brick first setup; if it is weak, the first login flags
  // pinChangeRequired and every PIN set through the app must meet the
  // current 6+ / non-common policy.
  var bootstrapPin = typeof pin === "string" ? pin.trim() : "";
  if (bootstrapPin.length < 4 || bootstrapPin.length > MAX_PIN_LENGTH || PIN_CONTROL_CHARS_RE.test(bootstrapPin)) {
    throw new Error('Initial admin setup failed: ' + pinError_());
  }
  var ts = nowStr();
  userSheet.appendRow([username, formulaSafeText_(username), hashPin_(bootstrapPin), "Admin", "Active", "[]", "[]", "", "", "", ts, ts, 0]);
  try { props.deleteProperty("INITIAL_ADMIN_PIN"); } catch (e) {}
  return { created:true, username: username };
}
// Backward-compatible alias for older audits/calls.
function seedInitialAdmin_() { return ensureInitialAdmin_(getUsersSheet_()); }

// ---------------- USER MANAGEMENT ----------------

var VALID_ROLES = ["Admin", "Sub-Admin", "User"];
var VALID_USER_STATUSES = ["Active", "Inactive"];
var MAX_FULLNAME_LENGTH = 100;
var MIN_PIN_LENGTH = 6;
var MAX_PIN_LENGTH = 20;
var MAX_PROFILE_PIC_CHARS = 48000;

function isValidRole_(role) { return VALID_ROLES.indexOf(role) !== -1; }
function isValidUserStatus_(status) { return VALID_USER_STATUSES.indexOf(status) !== -1; }

// isValidPin_ is defined once, at the top of this file, next to the PIN POLICY
// block. A second copy here would silently win (last declaration wins) and put
// the old String()-coercing rule back in charge.

function isValidProfilePic_(pic) {
  var s = String(pic || "");
  // Raster formats only. SVG is XML that can carry script, so a stored
  // data:image/svg+xml must never be accepted even though <img> would not
  // execute it today — the value may be rendered in other contexts later.
  return s.length <= MAX_PROFILE_PIC_CHARS &&
    /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(s);
}

function rejectEscalation_(actorUsername, targetUsername, reason) {
  logAudit(actorUsername, "Rejected privilege escalation attempt", targetUsername, reason);
  return errCode_(ERR.PERMISSION_DENIED, reason);
}

function assertCanManageUser_(actorUsername, targetUsername, changes) {
  var actor = getUserRecord_(actorUsername);
  if (!actor || String(actor.Status).toLowerCase() !== "active") {
    return errCode_(ERR.INVALID_SESSION, "Unauthorized.");
  }
  var actorIsAdmin = String(actor.Role) === "Admin";
  var isSelf = String(actorUsername).toLowerCase() === String(targetUsername).toLowerCase();
  var target = getUserRecord_(targetUsername);
  var targetIsAdmin = !!target && String(target.Role) === "Admin";

  if (changes.role !== undefined) {
    if (!isValidRole_(changes.role)) return validationError_("Invalid role.");
    // Admin is the only role allowed to CREATE or ASSIGN the two privileged
    // tiers. A Sub-Admin holding ADD_USER could otherwise mint a fresh
    // "Sub-Admin" (the check used to block only "Admin"), which is itself a
    // step up the hierarchy and the entry point for granting any
    // ADDITIONAL_PERMISSION later. Demotion to "User" stays allowed for any
    // authorised actor, so nothing that previously worked for a non-Admin is
    // broken — only granting a privileged role is now refused.
    if (!actorIsAdmin && (changes.role === "Admin" || changes.role === "Sub-Admin" || targetIsAdmin)) {
      return rejectEscalation_(actorUsername, targetUsername, "Only an Admin can grant or change Admin or Sub-Admin access.");
    }
    if (!actorIsAdmin && isSelf) return rejectEscalation_(actorUsername, targetUsername, "You cannot change your own role.");
  }

  if (changes.permissions !== undefined) {
    if (!Array.isArray(changes.permissions) || changes.permissions.some(function (p) { return GRANTABLE_PERMISSIONS.indexOf(p) === -1; })) {
      return validationError_("Invalid permission in request.");
    }
    if (!actorIsAdmin) {
      if (targetIsAdmin) return rejectEscalation_(actorUsername, targetUsername, "You cannot modify an Admin's permissions.");
      if (isSelf) return rejectEscalation_(actorUsername, targetUsername, "You cannot change your own permissions.");
      var actorPerms = getUserPermissions_(actor);
      var grantingBeyondOwn = changes.permissions.some(function (p) { return actorPerms.indexOf(p) === -1; });
      if (grantingBeyondOwn) return rejectEscalation_(actorUsername, targetUsername, "You cannot grant a permission you do not have.");
    }
  }

  if (changes.walletAccess !== undefined) {
    if (!Array.isArray(changes.walletAccess)) return validationError_("Invalid wallet access request.");
    var realWalletIds = getAllWalletIds_();
    var allKnownWallets = changes.walletAccess.every(function (id) { return realWalletIds.indexOf(String(id)) !== -1; });
    if (!allKnownWallets) return validationError_("Unknown wallet in request.");
    if (!actorIsAdmin) {
      if (targetIsAdmin) return rejectEscalation_(actorUsername, targetUsername, "You cannot modify an Admin's wallet access.");
      if (isSelf) return rejectEscalation_(actorUsername, targetUsername, "You cannot change your own wallet access.");
      var actorWallets = getUserWalletAccess_(actor);
      var grantingBeyondOwnWallets = changes.walletAccess.some(function (id) { return actorWallets.indexOf(String(id)) === -1; });
      if (grantingBeyondOwnWallets) return rejectEscalation_(actorUsername, targetUsername, "You cannot grant access to a wallet you do not have.");
      // Archived-wallet grants are Admin-only (covers addUser too); an
      // unchanged pre-existing archived grant may ride along untouched.
      var targetCurrentWallets = target ? getUserWalletAccess_(target).map(String) : [];
      var grantingArchived = changes.walletAccess.some(function (id) {
        var w = getWalletById_(id);
        return w && String(w.Status) === "Archived" && targetCurrentWallets.indexOf(String(id)) === -1;
      });
      if (grantingArchived) return rejectEscalation_(actorUsername, targetUsername, "Only an Admin can grant or revoke access to an archived wallet.");
    }
  }

  if (changes.fullName !== undefined) {
    // Renaming is an identity change: a non-Admin with EDIT_USER must not
    // rename an Admin (impersonation/confusion, and a formula-injection
    // vector into the Users sheet). Renaming yourself or a plain user
    // stays allowed for EDIT_USER holders.
    if (!actorIsAdmin && targetIsAdmin) {
      return rejectEscalation_(actorUsername, targetUsername, "Only an Admin can rename an Admin.");
    }
  }

  if (changes.status !== undefined) {
    if (!isValidUserStatus_(changes.status)) return validationError_("Invalid status.");
    if (!actorIsAdmin) return rejectEscalation_(actorUsername, targetUsername, "Only an Admin can change user status.");
  }

  if (changes.deleting) {
    if (!actorIsAdmin) return rejectEscalation_(actorUsername, targetUsername, "Only an Admin can delete users.");
  }

  return null;
}

function usernameTaken_(username, excludeUsername) {
  var existing = getUserRecord_(username);
  if (!existing) return false;
  if (excludeUsername && String(existing.Username).trim().toLowerCase() === String(excludeUsername).trim().toLowerCase()) return false;
  return true;
}

function isValidUsername_(username) {
  var normalized = normalizeUsername_(username);
  if (!normalized) return false;
  return /^[a-zA-Z0-9._-]{3,30}$/.test(normalized);
}

function addUser(fullName, username, pin, role, permissions, walletAccess, adminUsername) {
  setupDatabase();
  var permErr = requirePermission_(adminUsername, "ADD_USER");
  if (permErr) return permErr;
  if (!username || !pin || !role) return err_("সকল তথ্য পূরণ করুন!");
  var trimmedUsername = String(username).trim();
  if (!isValidUsername_(trimmedUsername)) return err_("Username শুধু ইংরেজি অক্ষর, সংখ্যা, _ . - ব্যবহার করতে পারবে (৩-৩০ অক্ষর)।");
  if (!isValidRole_(role)) return err_("Invalid role.");
  // Normalized once here and reused for the hash below, so the value that is
  // stored is provably the same value that was accepted.
  var newUserPin = normalizePin_(pin);
  if (!newUserPin) return err_(pinError_());
  if (usernameTaken_(trimmedUsername)) return err_("এই ইউজারনেম আগে থেকেই আছে!");

  // Defence in depth: creating an Admin requires the Admin-only
  // CREATE_ADMIN permission on top of ADD_USER, so a user who is ever granted
  // ADD_USER alone can never mint a new Admin.
  if (role === "Admin") {
    var createAdminErr = requirePermission_(adminUsername, "CREATE_ADMIN");
    if (createAdminErr) return createAdminErr;
  }

  var perms = role === "Admin" ? [] : sanitizeGrantableActions_(permissions || []);
  var wallets = role === "Admin" ? [] : (Array.isArray(walletAccess) ? walletAccess.map(String) : []);
  var authErr = assertCanManageUser_(adminUsername, trimmedUsername, { role: role, permissions: perms, walletAccess: wallets });
  if (authErr) return authErr;

  var ts = nowStr();
  // hash the NORMALIZED PIN, not the raw input: the value that gets stored has
  // to be the one the same three checks will accept on the login screen.
  var safeFullName = formulaSafeText_(
    (typeof fullName === "string" && fullName.trim() ? fullName.trim() : trimmedUsername)
      .slice(0, MAX_FULLNAME_LENGTH));
  getUsersSheet_().appendRow([trimmedUsername, safeFullName, hashPin_(newUserPin), role, "Active",
    JSON.stringify(perms), JSON.stringify(wallets), "", "", "", ts, ts, 0]);
  cacheRemove_("user", trimmedUsername);
  logAudit(adminUsername, "User created", trimmedUsername, role);
  return { status: "SUCCESS", message: "নতুন ইউজার সফলভাবে যোগ করা হয়েছে!" };
}

function updateUser(username, fullName, role, adminUsername) {
  setupDatabase();
  var user = getUserRecord_(username);
  if (!user) return err_("ইউজার পাওয়া যায়নি!");

  var roleChanged = role && role !== user.Role;
  var nameChanged = fullName !== undefined && fullName !== null && fullName !== user.FullName;

  if (nameChanged) {
    var editPermErr = requirePermission_(adminUsername, "EDIT_USER");
    if (editPermErr) return editPermErr;
    if (typeof fullName !== "string" || !fullName.trim() || fullName.trim().length > MAX_FULLNAME_LENGTH) {
      return err_("Full Name সঠিক নয়।");
    }
    // Target check: EDIT_USER alone must not rename an Admin.
    var nameAuthErr = assertCanManageUser_(adminUsername, username, { fullName: fullName });
    if (nameAuthErr) return nameAuthErr;
  }
  if (roleChanged) {
    var roleErr = requirePermission_(adminUsername, "CHANGE_USER_ROLE");
    if (roleErr) return roleErr;
    var authErr = assertCanManageUser_(adminUsername, username, { role: role });
    if (authErr) return authErr;
    if (user.Role === "Admin" && role !== "Admin" && countActiveAdmins_() <= 1) {
      return err_("সর্বশেষ সক্রিয় Admin এর role পরিবর্তন করা যাবে না!");
    }
  }
  if (!roleChanged && !nameChanged) {
    if (!hasPermission_(adminUsername, "EDIT_USER") && !hasPermission_(adminUsername, "CHANGE_USER_ROLE")) {
      return err_("You do not have permission to perform this action.");
    }
  }

  if (nameChanged) getUsersSheet_().getRange(user._row, USER_COL_FULLNAME, 1, 1).setValue(formulaSafeText_(fullName.trim()));
  if (roleChanged) getUsersSheet_().getRange(user._row, 4, 1, 1).setValue(role);
  getUsersSheet_().getRange(user._row, USER_COL_UPDATED_AT, 1, 1).setValue(nowStr());
  cacheRemove_("user", username);
  // A role change alters what the account is allowed to do, so every session
  // it already holds must stop working.
  if (roleChanged) {
    var roleBumpErr = requireSessionBump_(username, getUserRecord_(username), "role changed");
    if (roleBumpErr) return roleBumpErr;
  }
  logAudit(adminUsername, "User updated", username, JSON.stringify({ fullName: fullName, role: role }));
  return { status: "SUCCESS", message: "ইউজার আপডেট হয়েছে!" };
}

// ---------------- DELETION SAFETY / USER HISTORY ----------------
//
// A user is referenced BY NAME from every financial sheet: the wallet ledgers
// (Transactions "User"), Loans ("User" and "CreatedBy"), LoanPayments and
// LoanAdditions (both). The Audit_Log is deliberately NOT counted here: audit
// rows are immutable history rather than a parent record, and every account
// has at least one ("User created"), so counting them would make deletion
// impossible for every user ever created.
//
// Deleting a row is not a tidy empty slot, it RELEASES the username: addUser()
// will happily hand "rahim" to a different person, and that person then
// silently inherits the previous owner's transactions, loans, repayments and
// additions. So a user that financial history still points at is archived
// instead of deleted, which keeps every historical row attributable to the
// person who actually made it and is reversible.
// Resolved from the header arrays rather than hand-counted, so a column added
// to a sheet can never silently shift one of these lookups onto the wrong
// field (the wallet ledger's "User" is column 11, not 10).
function headerColumn_(headers, name) {
  var idx = headers.indexOf(name);
  if (idx === -1) throw new Error("Missing column " + name);
  return idx + 1;
}

function countColumnValue_(sheet, startRow, col, key) {
  if (!sheet || sheet.getLastRow() < startRow) return 0;
  var values = sheet.getRange(startRow, col, sheet.getLastRow() - startRow + 1, 1).getValues();
  var n = 0;
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0] || "").toLowerCase() === key) n++;
  }
  return n;
}

// V2: financial records live in one spreadsheet PER wallet. Walk every wallet
// in the Master WalletRegistry (including archived wallets, so historical
// attribution is never lost) and count references inside that wallet's own
// spreadsheet. A missing/inaccessible spreadsheet is skipped safely rather than
// throwing "walletId is required for Loans sheet (V2)".
function userFinancialHistory_(username) {
  var key = String(username || "").toLowerCase();
  var refs = { transactions: 0, loans: 0, loanPayments: 0, loanAdditions: 0, savings: 0, shop: 0, unknownWallets: 0 };
  if (!key) return refs;
  getAllWalletIds_().forEach(function (walletId) {
    var resolved = null;
    try {
      resolved = resolveWalletSheet_(walletId);
    } catch (e) { refs.unknownWallets++; return; }
    // Fail closed: a registered wallet we cannot inspect may still hold this
    // user's history, so deletion must not proceed on an incomplete scan.
    if (!resolved || !resolved.spreadsheet) { refs.unknownWallets++; return; }
    var ss = resolved.spreadsheet;
    var countInWalletSheet_ = function (sheetName, headers, cols) {
      if (!ss.getSheetByName(sheetName)) return 0;
      try {
        var sheet = ss.getSheetByName(sheetName);
        var total = 0;
        for (var c = 0; c < cols.length; c++) {
          total += countColumnValue_(sheet, 2, headerColumn_(headers, cols[c]), key);
        }
        return total;
      } catch (e) { refs.unknownWallets++; return 0; }
    };
    refs.transactions += countInWalletSheet_("Transactions", TRANSACTION_HEADERS, ["User"]);
    refs.loans += countInWalletSheet_("Loans", LOAN_HEADERS, ["User", "CreatedBy"]);
    refs.loanPayments += countInWalletSheet_("LoanPayments", LOAN_PAYMENT_HEADERS, ["User", "CreatedBy"]);
    refs.loanAdditions += countInWalletSheet_("LoanAdditions", LOAN_ADDITION_HEADERS, ["User", "CreatedBy"]);
    refs.savings += countInWalletSheet_("SavingsPlans", SAVINGS_PLAN_HEADERS, ["User", "CreatedBy"]);
    refs.savings += countInWalletSheet_("SavingsFlexDeposits", SAVINGS_FLEX_DEPOSIT_HEADERS, ["CreatedBy"]);
    refs.savings += countInWalletSheet_("SavingsFlexWithdrawals", SAVINGS_FLEX_WITHDRAWAL_HEADERS, ["CreatedBy"]);
    if (typeof SHOP_LEDGER_HEADERS !== "undefined") {
      refs.shop += countInWalletSheet_("ShopLedgers", SHOP_LEDGER_HEADERS, ["CreatedBy"]);
      refs.shop += countInWalletSheet_("ShopMarkets", SHOP_MARKET_HEADERS, ["CreatedBy"]);
      refs.shop += countInWalletSheet_("ShopPayments", SHOP_PAYMENT_HEADERS, ["CreatedBy"]);
    }
  });
  return refs;
}

function userFinancialHistoryTotal_(refs) {
  return refs.transactions + refs.loans + refs.loanPayments + refs.loanAdditions +
    (refs.savings || 0) + (refs.shop || 0) + (refs.unknownWallets || 0);
}

function describeUserHistory_(refs) {
  var parts = [];
  if (refs.transactions) parts.push(refs.transactions + "টি লেনদেন");
  if (refs.loans) parts.push(refs.loans + "টি লেন");
  if (refs.loanPayments) parts.push(refs.loanPayments + "টি লেন পরিশোধ");
  if (refs.loanAdditions) parts.push(refs.loanAdditions + "টি লেন সংযোজন");
  if (refs.savings) parts.push(refs.savings + "টি সঞ্চয় রেকর্ড");
  if (refs.shop) parts.push(refs.shop + "টি বাকির খাতা রেকর্ড");
  if (refs.unknownWallets) parts.push(refs.unknownWallets + "টি Wallet যাচাই করা যায়নি");
  return parts.length ? parts.join(", ") : "";
}

function deleteUser(username, adminUsername) {
  setupDatabase();
  var permErr = requirePermission_(adminUsername, "DELETE_USER");
  if (permErr) return permErr;
  var user = getUserRecord_(username);
  if (!user) return err_("ইউজার পাওয়া যায়নি!");
  // Self-deletion is a footgun, not a feature: the row is the only thing that
  // makes the Admin's own session resolvable, so the caller would lock
  // themselves out mid-operation with no way back except another Admin. The
  // user list already hides this action for the signed-in Admin.
  if (String(adminUsername).toLowerCase() === String(username).toLowerCase()) {
    return rejectEscalation_(adminUsername, username, "You cannot delete your own account.");
  }
  if (user.Role === "Admin" && countActiveAdmins_() <= 1) return err_("সর্বশেষ সক্রিয় Admin মুছবেন না!");
  var authErr = assertCanManageUser_(adminUsername, username, { deleting: true });
  if (authErr) return authErr;

  // Archive instead of delete while anything financial still points here.
  var refs = userFinancialHistory_(username);
  if (userFinancialHistoryTotal_(refs) > 0) {
    logAudit(adminUsername, "User delete refused - financial history exists", username, JSON.stringify(refs));
    return validationError_(
      "এই ইউজারের নামে আর্থিক রেকর্ড আছে (" + describeUserHistory_(refs) +
      "), তাই মুছে ফেলা যাবে না — ইতিহাস অক্ষত রাখতে অনুগ্রহ করে ইউজারটি Deactivate করুন।"
    );
  }

  getUsersSheet_().deleteRow(user._row);
  cacheRemove_("user", username);
  // The name is free again, so a failed-login counter left behind would lock
  // out whoever legitimately takes the name next.
  clearFailedLogins_(username);
  logAudit(adminUsername, "User deleted", username, "");
  return { status: "SUCCESS", message: "ইউজার মুছে ফেলা হয়েছে!" };
}

function setUserStatus(username, status, adminUsername) {
  setupDatabase();
  var permErr = requirePermission_(adminUsername, "EDIT_USER");
  if (permErr) return permErr;
  var user = getUserRecord_(username);
  if (!user) return err_("ইউজার পাওয়া যায়নি!");
  var authErr = assertCanManageUser_(adminUsername, username, { status: status });
  if (authErr) return authErr;
  if (user.Role === "Admin" && status !== "Active" && countActiveAdmins_() <= 1) {
    return err_("সর্বশেষ সক্রিয় Admin নিষ্ক্রিয় করা যাবে না!");
  }
  getUsersSheet_().getRange(user._row, USER_COL_STATUS, 1, 1).setValue(status);
  getUsersSheet_().getRange(user._row, USER_COL_UPDATED_AT, 1, 1).setValue(nowStr());
  cacheRemove_("user", username);
  // Reactivation doubles as the Admin unlock path for a login lockout.
  if (status === "Active") clearFailedLogins_(username);
  // Deactivation (and the reverse) changes whether the account may be used at
  // all, so any session the target still holds is invalidated here.
  var statusBumpErr = requireSessionBump_(username, getUserRecord_(username), "status changed");
  if (statusBumpErr) return statusBumpErr;
  logAudit(adminUsername, "User status changed", username, status);
  return { status: "SUCCESS", message: "ইউজার স্ট্যাটাস আপডেট হয়েছে!" };
}

function changeUserRole(username, newRole, adminUsername) {
  return updateUser(username, null, newRole, adminUsername);
}

function resetPin(username, newPin, adminUsername) {
  setupDatabase();
  var permErr = requirePermission_(adminUsername, "CHANGE_USER_PASSWORD");
  if (permErr) return permErr;
  var target = getUserRecord_(username);
  if (!target) return err_("ইউজার পাওয়া যায়নি!");
  var resetPinValue = normalizePin_(newPin);
  if (!resetPinValue) return err_(pinError_());

  if (String(adminUsername).toLowerCase() === String(username).toLowerCase()) {
    return rejectEscalation_(adminUsername, username, "You cannot reset your own PIN here — use Profile → Edit Profile.");
  }
  var actor = getUserRecord_(adminUsername);
  var actorIsAdmin = !!actor && String(actor.Role) === "Admin";
  if (!actorIsAdmin && String(target.Role) === "Admin") {
    return rejectEscalation_(adminUsername, username, "Only an Admin can reset an Admin's PIN.");
  }

  getUsersSheet_().getRange(target._row, USER_COL_PIN, 1, 1).setValue(hashPin_(resetPinValue));
  getUsersSheet_().getRange(target._row, USER_COL_UPDATED_AT, 1, 1).setValue(nowStr());
  cacheRemove_("user", username);
  clearFailedLogins_(username);
  // A PIN reset is a credential change: every session the target holds must
  // die, so a stolen session cannot outlive the reset.
  var resetBumpErr = requireSessionBump_(username, getUserRecord_(username), "PIN reset");
  if (resetBumpErr) return resetBumpErr;
  logAudit(adminUsername, "PIN reset", username, "");
  return { status: "SUCCESS", message: "ইউজারের PIN রিসেট করা হয়েছে!", sessionInvalidated: true };
}

function updateUserPermissions(username, permissions, adminUsername) {
  setupDatabase();
  var permErr = requirePermission_(adminUsername, "MANAGE_USER_PERMISSIONS");
  if (permErr) return permErr;
  var user = getUserRecord_(username);
  if (!user) return err_("ইউজার পাওয়া যায়নি!");
  var sanitized = isAdminRecord_(user) ? [] : sanitizeGrantableActions_(permissions || []);
  var authErr = assertCanManageUser_(adminUsername, username, { permissions: sanitized });
  if (authErr) return authErr;
  getUsersSheet_().getRange(user._row, USER_COL_PERMISSIONS, 1, 1).setValue(JSON.stringify(sanitized));
  getUsersSheet_().getRange(user._row, USER_COL_UPDATED_AT, 1, 1).setValue(nowStr());
  cacheRemove_("user", username);
  var permBumpErr = requireSessionBump_(username, getUserRecord_(username), "permissions changed");
  if (permBumpErr) return permBumpErr;
  logAudit(adminUsername, "Permissions changed", username, JSON.stringify(sanitized));
  return { status: "SUCCESS", message: "Permissions আপডেট হয়েছে!" };
}

function updateUserWalletAccess(username, walletAccess, adminUsername) {
  setupDatabase();
  var permErr = requirePermission_(adminUsername, "MANAGE_USER_PERMISSIONS");
  if (permErr) return permErr;
  var user = getUserRecord_(username);
  if (!user) return err_("ইউজার পাওয়া যায়নি!");
  var requested = Array.isArray(walletAccess) ? walletAccess.map(String) : [];
  requested = requested.filter(function (id, i) { return requested.indexOf(id) === i; });
  var authErr = assertCanManageUser_(adminUsername, username, { walletAccess: requested });
  if (authErr) return authErr;
  // Defence in depth against privilege manipulation: a non-Admin manager may
  // hand out wallets it has access to, but it must never grant a wallet it
  // lacks and it must never silently STRIP a wallet the target already had -
  // revoking access is a decision only an Admin may make.
  // isAdminRecord_() takes a user RECORD, not a username, so the actor is
  // resolved first; passing the username here silently looked like a non-admin.
  var actor = getUserRecord_(adminUsername);
  var actorIsAdmin = !!actor && String(actor.Role) === "Admin";
  var targetIsAdmin = String(user.Role) === "Admin";
  // Archived-wallet access is Admin-only to grant OR revoke, even for a
  // manager who personally holds access to that archived wallet. Unchanged
  // archived grants may ride along in a non-Admin's save untouched.
  if (!actorIsAdmin) {
    var currentIdsForArchived = getUserWalletAccess_(user).map(String);
    var archivedChanged = requested.concat(currentIdsForArchived).some(function (id) {
      var w = getWalletById_(id);
      return w && String(w.Status) === "Archived" &&
        (requested.indexOf(id) === -1) !== (currentIdsForArchived.indexOf(id) === -1);
    });
    if (archivedChanged) {
      return rejectEscalation_(adminUsername, username, "Only an Admin can grant or revoke access to an archived wallet.");
    }
  }
  if (!actorIsAdmin) {
    var actorWallets = getUserWalletAccess_(actor);
    var currentWalletIds = getUserWalletAccess_(user).map(String);
    var widening = requested.some(function (id) {
      return currentWalletIds.indexOf(id) === -1 && actorWallets.indexOf(id) === -1;
    });
    if (widening) {
      return rejectEscalation_(adminUsername, username, "You cannot grant access to a wallet you do not have.");
    }
    var stripping = currentWalletIds.some(function (id) {
      return requested.indexOf(id) === -1;
    });
    if (stripping) {
      return rejectEscalation_(adminUsername, username, "Only an Admin can remove a wallet from a user.");
    }
  }
  var finalIds = targetIsAdmin ? [] : requested;
  // V2: master WalletAccess table is authoritative; keep legacy JSON synced.
  try {
    var waSheet = getWalletAccessSheet_();
    var lastWa = waSheet.getLastRow();
    var unameLc = String(username || '').toLowerCase();
    if (lastWa >= 2) {
      for (var rr = lastWa; rr >= 2; rr--) {
        if (String(waSheet.getRange(rr,2).getValue() || '').toLowerCase() === unameLc) waSheet.deleteRow(rr);
      }
    }
    var waTs = nowStr();
    finalIds.forEach(function(wid){
      waSheet.appendRow([Utilities.getUuid(), formulaSafeText_(String(username)), String(wid), true, formulaSafeText_(String(adminUsername)), waTs, waTs]);
    });
  } catch(e) { /* best effort; legacy JSON still written */ }
  cacheRemove_("walletAccess", String(username).toLowerCase());
  getUsersSheet_().getRange(user._row, USER_COL_WALLET_ACCESS, 1, 1).setValue(JSON.stringify(finalIds));
  getUsersSheet_().getRange(user._row, USER_COL_UPDATED_AT, 1, 1).setValue(nowStr());
  cacheRemove_("user", username);
  // Wallet scope is part of the security envelope, so the target's live
  // sessions must re-derive it from the sheet.
  var walletBumpErr = requireSessionBump_(username, getUserRecord_(username), "wallet access changed");
  if (walletBumpErr) return walletBumpErr;
  logAudit(adminUsername, "Wallet access changed", username, JSON.stringify(finalIds));
  return { status: "SUCCESS", message: "Wallet Access আপডেট হয়েছে!" };
}

function updateUserProfile(data) {
  setupDatabase();
  if (!data || !data.username) return err_("ইউজার পাওয়া যায়নি!");
  var user = getUserRecord_(data.username);
  if (!user) return err_("ইউজার পাওয়া যায়নি!");

  if (data.newUsername && String(data.newUsername).trim() !== user.Username) {
    return err_("Username cannot be changed.");
  }

  // Validate EVERY field before writing ANY of them. Writing the PIN first and
  // then failing on a later field would leave the account holding a new PIN the
  // caller was never told about, while the old session stayed alive. So the
  // values are collected first and written only once everything is known good.
  var pinChanged = false;
  var newPinHash = null;
  if (data.pin) {
    // currentPin is compared the same way: a non-string here is a caller bug,
    // not a credential, so it is refused rather than coerced (String(true) once
    // matched a stored "true" hash).
    // Rate-limited exactly like login (same threshold/window/delay), so a
    // stolen session cannot brute-force the current PIN online. The error
    // is identical whether the PIN was wrong or the check is locked.
    if (isPinCheckLocked_(user.Username)) {
      applyLoginDelay_(loginDelayMs_(MAX_LOGIN_ATTEMPTS, readAttemptCount_(LOGIN_GLOBAL_KEY)));
      return err_("Current PIN সঠিক নয়!");
    }
    if (typeof data.currentPin !== "string" || !verifyPin_(user.PIN, data.currentPin)) {
      var pinAttempt = registerFailedPinCheck_(user.Username);
      applyLoginDelay_(pinAttempt.delayMs);
      logAudit(user.Username, "Current PIN check failed", user.Username, "");
      return err_("Current PIN সঠিক নয়!");
    }
    clearFailedPinChecks_(user.Username);
    var normalizedPin = normalizePin_(data.pin);
    if (!normalizedPin) {
      return err_(pinError_());
    }
    newPinHash = hashPin_(normalizedPin);
    pinChanged = true;
  }

  var newFullName = undefined;
  if (data.fullName !== undefined) {
    newFullName = String(data.fullName).trim();
    if (!newFullName) return err_("Full Name খালি রাখা যাবে না।");
    if (newFullName.length > MAX_FULLNAME_LENGTH) return err_("Full Name অনেক বড়।");
  }
  if (data.profilePic && !isValidProfilePic_(data.profilePic)) {
    return err_("ছবির ফরম্যাট বা সাইজ সঠিক নয়।");
  }

  // The default currency/account pair is a preference for a wallet the user can
  // actually reach, so it is checked against the user's own wallets instead of
  // being stored blind: a default of a currency no accessible wallet uses (or
  // BDT with a Bank account pointed at a Cash-only wallet) is exactly the
  // inconsistent currency/account state the rest of the backend refuses to
  // store. Both halves are resolved together, so a caller can never leave a
  // currency with no account or the reverse.
  var newDefaultCurrency = user.DefaultCurrency;
  var newDefaultAccount = user.DefaultAccount;
  if (data.defaultCurrency || data.defaultAccount) {
    newDefaultCurrency = String(data.defaultCurrency || user.DefaultCurrency || "");
    newDefaultAccount = String(data.defaultAccount || user.DefaultAccount || "");
    if (!isValidCurrency_(newDefaultCurrency)) {
      return validationError_("Default currency " + (newDefaultCurrency || "(খালি)") + " সঠিক নয়।");
    }
    if (!isValidAccount_(newDefaultAccount)) {
      return validationError_("Default account সঠিক নয়।");
    }
    var reachable = getUserWalletAccess_(user).some(function (walletId) {
      var wallet = getWalletById_(walletId);
      return wallet
        && String(wallet.Currency) === newDefaultCurrency
        && String(wallet.Status) === "Active";
    });
    if (!reachable) {
      return validationError_(
        "Default currency/account জোড়াটি আপনার কোনো সক্রিয় ওয়ালেটের সাথে মেলে না।"
      );
    }
  }

  var sheet = getUsersSheet_();
  if (pinChanged) sheet.getRange(user._row, USER_COL_PIN, 1, 1).setValue(newPinHash);
  if (newFullName !== undefined) sheet.getRange(user._row, USER_COL_FULLNAME, 1, 1).setValue(formulaSafeText_(newFullName));
  if (data.profilePic) sheet.getRange(user._row, headerColumn_(USER_HEADERS, "ProfilePic"), 1, 1).setValue(data.profilePic);
  if (newDefaultCurrency) sheet.getRange(user._row, headerColumn_(USER_HEADERS, "DefaultCurrency"), 1, 1).setValue(newDefaultCurrency);
  if (newDefaultAccount) sheet.getRange(user._row, headerColumn_(USER_HEADERS, "DefaultAccount"), 1, 1).setValue(newDefaultAccount);
  sheet.getRange(user._row, USER_COL_UPDATED_AT, 1, 1).setValue(nowStr());
  // Any accepted write drops the cached record, not just a PIN change: a name,
  // picture or default-currency write would otherwise be served back stale by
  // the next validateSession/getInitialData for the whole cache window.
  cacheRemove_("user", user.Username);

  // Self-service PIN change: the current session is destroyed on purpose so
  // the new PIN has to be used from a clean login. Every OTHER session of this
  // account dies with the version bump. A save that did not touch the
  // credential leaves every session alone.
  if (pinChanged) {
    clearFailedLogins_(user.Username);
    var selfBumpErr = requireSessionBump_(user.Username, getUserRecord_(user.Username), "self PIN change");
    if (selfBumpErr) return selfBumpErr;
  }

  logAudit(user.Username, "Profile updated", user.Username, pinChanged ? "PIN changed" : "");
  return {
    status: "SUCCESS",
    message: "প্রোফাইল আপডেট হয়েছে!",
    username: user.Username,
    sessionInvalidated: pinChanged,
  };
}

// ---------------- INITIAL DATA ----------------

// Builds the per-row user list returned to the user-management screen.
//
// Wallet IDs a viewer has no access to are MASKED OUT rather than replaced
// with a placeholder. The UI already treats any wallet id it does not hold as
// "out of scope" (see UserProfileView), and a placeholder string would be a
// real id that merely looks unfamiliar, so the id is simply not disclosed. The
// resulting list is therefore exactly "the wallets this viewer is allowed to
// see", which is the same set the mutation endpoints will authorise.
function buildUserListForViewer_(viewer) {
  var viewerIsAdmin = isAdminRecord_(viewer);
  var viewerWallets = getUserWalletAccess_(viewer);
  return getAllUsers_().map(function (u) {
    var effective = getUserWalletAccess_(u);
    var visible = viewerIsAdmin ? effective : effective.filter(function (id) {
      return viewerWallets.indexOf(String(id)) !== -1;
    });
    return {
      Username: u.Username, FullName: u.FullName, Role: u.Role, Status: u.Status,
      Permissions: getUserPermissions_(u), WalletAccess: visible,
    };
  });
}


// ---- Fast login (scope 1+2): windowed initial transactions + summaries ----
// Additive only: no business rule, calculation or permission changes. The
// summary mirrors the frontend walletSummaries computation exactly (opening
// balances from the account registry + signed ledger deltas, integer
// milliunits, current-calendar-month Income/Expense), but is computed here
// from the FULL ledger so a windowed transaction list can never make the
// dashboard balance wrong.
var TXN_INFLOW_TYPES_ = {
  "Income": true, "Transfer In": true, "Loan In": true, "Loan Repaid": true,
  "Savings Withdrawal": true, "Savings Payout": true,
  "Shop Credit Payment Reversal": true,
};
var TXN_OUTFLOW_TYPES_ = {
  "Expense": true, "Transfer Out": true, "Loan Out": true,
  "Loan Payment": true, "Savings Deposit": true,
  "Savings Contribution": true, "Savings Payment": true,
  "Shop Credit Payment": true,
};

function txnDeltaMilliunits_(t) {
  if (TXN_INFLOW_TYPES_[t.Type]) return centsOf_(t.Amount);
  if (TXN_OUTFLOW_TYPES_[t.Type]) return -centsOf_(t.Amount);
  return null;
}

function buildWalletSummaries_(wallets, accounts, transactions) {
  var currentMonth = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM");
  var raw = {};
  wallets.forEach(function (w) {
    raw[String(w.WalletID)] = {
      walletId: String(w.WalletID), currency: w.Currency || "",
      accountsMilliunits: {}, incomeMilliunits: 0, expenseMilliunits: 0,
    };
  });
  (accounts || []).forEach(function (a) {
    var summary = raw[String(a.WalletID)];
    if (summary) summary.accountsMilliunits[String(a.AccountID)] = centsOf_(a.OpeningBalance);
  });
  (transactions || []).forEach(function (t) {
    var summary = raw[String(t.WalletID)];
    if (!summary) return;
    var inMonth = typeof t.Date === "string" && t.Date.slice(0, 7) === currentMonth;
    if (t.Type === "Income" && inMonth) summary.incomeMilliunits += centsOf_(t.Amount);
    if (t.Type === "Expense" && inMonth) summary.expenseMilliunits += centsOf_(t.Amount);
    var acct = t.Account ? String(t.Account) : "";
    var delta = txnDeltaMilliunits_(t);
    if (acct && delta !== null) {
      summary.accountsMilliunits[acct] = (summary.accountsMilliunits[acct] || 0) + delta;
    }
  });
  var out = {};
  Object.keys(raw).forEach(function (walletId) {
    var r = raw[walletId];
    var accountsOut = {};
    var totalMilliunits = 0;
    Object.keys(r.accountsMilliunits).forEach(function (acct) {
      accountsOut[acct] = amountOf_(r.accountsMilliunits[acct]);
      totalMilliunits += r.accountsMilliunits[acct];
    });
    out[walletId] = {
      walletId: r.walletId,
      currency: r.currency,
      totalBalance: amountOf_(totalMilliunits),
      totalBalanceMilliunits: totalMilliunits,
      accounts: accountsOut,
      accountsMilliunits: r.accountsMilliunits,
      income: amountOf_(r.incomeMilliunits),
      incomeMilliunits: r.incomeMilliunits,
      expense: amountOf_(r.expenseMilliunits),
      expenseMilliunits: r.expenseMilliunits,
      month: currentMonth,
    };
  });
  return out;
}

// Resolve getInitialData options to a sinceDate (yyyy-MM-dd) or null (full
// history, the old-client default). Returns {sinceDate} or {error}.
function initialDataWindow_(options) {
  if (options === undefined || options === null) return { sinceDate: null };
  if (typeof options !== "object" || Array.isArray(options)) {
    return { error: errCode_(ERR.INVALID_PARAMS, "getInitialData options must be an object.") };
  }
  if (options.sinceDate !== undefined && options.sinceDate !== null && options.sinceDate !== "") {
    if (!isValidTransactionDate_(options.sinceDate)) {
      return { error: errCode_(ERR.INVALID_PARAMS, "sinceDate must be a valid yyyy-MM-dd date.") };
    }
    return { sinceDate: options.sinceDate };
  }
  if (options.months !== undefined && options.months !== null) {
    var months = options.months;
    if (typeof months !== "number" || !isFinite(months) || Math.floor(months) !== months ||
        months < 1 || months > 36) {
      return { error: errCode_(ERR.INVALID_PARAMS, "months must be an integer between 1 and 36.") };
    }
    // Calendar-month window: months=3 means the current month plus the two
    // full months before it, starting on the 1st.
    var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
    var year = Number(today.slice(0, 4));
    var month = Number(today.slice(5, 7)) - (months - 1);
    while (month < 1) { month += 12; year -= 1; }
    return { sinceDate: year + "-" + (month < 10 ? "0" : "") + month + "-01" };
  }
  return { sinceDate: null };
}

function getInitialData(username, options) {
  setupDatabase();
  var user = getUserRecord_(username);
  if (!user) return errCode_(ERR.INVALID_SESSION, "ইউজার পাওয়া যায়নি!");
  if (String(user.Status).toLowerCase() !== "active") {
    return errCode_(ERR.SESSION_EXPIRED, "এই একাউন্টটি নিষ্ক্রিয়। অ্যাডমিনের সাথে যোগাযোগ করুন।");
  }

  var window_ = initialDataWindow_(options);
  if (window_.error) return window_.error;

  var wallets = getWallets(username);
  var accessible = getUserWalletAccess_(user);
  var transactions = [];
  accessible.forEach(function (id) {
    var resolved = resolveWalletSheet_(id);
    if (resolved && String(resolved.wallet.Status) === "Active") {
      transactions = transactions.concat(readWalletTransactions_(resolved.sheet, resolved.wallet));
    }
  });
  transactions.sort(function (a, b) { return new Date(b.Date) - new Date(a.Date); });

  var users = [];
  if (hasAnyUserMgmtPermission_(username)) {
    users = buildUserListForViewer_(user);
  }

  var categories = getCategories(username).categories;

  // Every financial account of every wallet the caller can reach, so the
  // account dropdowns and the per-account balance cards render without an extra
  // request each. Inactive accounts are included (the management screens need
  // them); the forms filter to Active themselves.
  var accounts = [];
  wallets.forEach(function (w) {
    accounts = accounts.concat(financialAccountsForWallet_(w.WalletID, { includeInactive: true }));
  });

  // Summaries always come from the FULL ledger above, before any windowing.
  var walletSummaries = buildWalletSummaries_(wallets, accounts, transactions);
  var totalCount = transactions.length;
  var returned = window_.sinceDate
    ? transactions.filter(function (t) { return String(t.Date || "") >= window_.sinceDate; })
    : transactions;

  return {
    status: "SUCCESS", transactions: returned, users: users, wallets: wallets, categories: categories, accounts: accounts,
    walletSummaries: walletSummaries,
    transactionsMeta: {
      totalCount: totalCount,
      returnedCount: returned.length,
      sinceDate: window_.sinceDate,
      hasOlder: returned.length < totalCount,
    },
    // Authoritative identity/permission payload. The frontend bootstrap stores
    // this instead of trusting whatever was cached in localStorage.
    user: publicUser_(user),
    permissions: getUserPermissions_(user), allPermissions: ALL_PERMISSIONS,
  };
}
