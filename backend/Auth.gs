// ---------------- AUTH ----------------
//
// Session creation/validation/revocation, the login lockout policy and the
// (isolated) legacy plaintext-PIN upgrade all live in Security.gs. This file
// only orchestrates the login flow.

var LOGIN_FAILED_MESSAGE = "অবৈধ ইউজারনেম বা পাসওয়ার্ড!";
// Deliberately IDENTICAL to the generic failure message: a distinct
// "account locked" reply would confirm the username exists (username
// enumeration) and tell an attacker exactly when the lock engages.
// The lockout itself is capped and non-extending (Security.gs), and an
// Admin can clear it via PIN reset / account reactivation.
var LOGIN_LOCKED_MESSAGE = LOGIN_FAILED_MESSAGE;

function loginUser(username, credentialValue) {
  setupDatabase();

  var normalizedUsername = normalizeUsername_(username);
  var credential = typeof credentialValue === "string" ? credentialValue.trim() : credentialValue;

  // Locked accounts (real or not — failures are counted for unknown
  // usernames too) get the same generic failure, after a dummy credential
  // verification and the progressive delay, so neither the message nor
  // the timing reveals whether the account exists or is locked. Attempts
  // while locked do not extend the lockout window.
  if (isLoginLocked_(normalizedUsername)) {
    verifyPin_(dummyPinHash_(), typeof credential === "string" ? credential : "");
    applyLoginDelay_(loginDelayMs_(MAX_LOGIN_ATTEMPTS, readAttemptCount_(LOGIN_GLOBAL_KEY)));
    logAudit(normalizedUsername, "Login failed", normalizedUsername, "");
    return errCode_(ERR.VALIDATION_ERROR, LOGIN_FAILED_MESSAGE);
  }

  var user = getUserRecord_(normalizedUsername);
  // Password is normalized the same way as the legacy PIN flow, so a credential
  // never depends on stray spaces. We keep the legacy verification helper for
  // safe migration; this is the server-side switch from a PIN model to a
  // username/password model without forcing a destructive reset for existing users.
  // Unknown users run a dummy verification against a fixed hash so the
  // response time matches the wrong-PIN path.
  var credentialOk;
  if (user) {
    credentialOk = verifyPassword_(user.PIN, credential);
  } else {
    verifyPin_(dummyPinHash_(), typeof credential === "string" ? credential : "");
    credentialOk = false;
  }
  if (!user || !credentialOk || String(user.Status).toLowerCase() !== "active") {
    // Count the failure for the supplied username whether or not the
    // account exists (plus the global throttle), then apply the
    // progressive delay before answering with the generic message.
    var attempt = registerFailedLoginAttempt_(normalizedUsername);
    applyLoginDelay_(attempt.delayMs);
    // The audit row records the username only - never the supplied password.
    var auditUsername = user ? user.Username : normalizedUsername;
    logAudit(auditUsername, "Login failed", auditUsername, "");
    return errCode_(ERR.VALIDATION_ERROR, LOGIN_FAILED_MESSAGE);
  }

  clearFailedLogins_(user.Username);

  // Legacy plaintext, unkeyed SHA-256, single-round HMAC and low-iteration
  // PBKDF2 hashes are rehashed to current PBKDF2 after successful
  // authentication; current PBKDF2 hashes are left unchanged. Plaintext is
  // accepted only when no hash exists, and this migration (with its audit
  // row) removes it immediately — see Security.gs.
  migrateLegacyPin_(user, credential);

  // Existing credentials that predate the current PIN policy (too short or
  // a common PIN) still log in — nobody is locked out by the policy change
  // — but the response flags that a PIN change is required so the client
  // can prompt for one. New/changed PINs must meet the policy (Users.gs).
  var pinChangeRequired = !pinMeetsCurrentPolicy_(credential);
  var publicUser = publicUser_(user);
  publicUser.pinChangeRequired = pinChangeRequired;

  logAudit(user.Username, "Login success", user.Username, "");
  return {
    status: "SUCCESS",
    user: publicUser,
    pinChangeRequired: pinChangeRequired,
    token: createSession_(user.Username, user),
  };
}

// Fixed well-formed hash used only to spend the same verification time for
// unknown usernames as for real ones. Not a real credential.
var DUMMY_PIN_HASH_ = null;
function dummyPinHash_() {
  if (!DUMMY_PIN_HASH_) DUMMY_PIN_HASH_ = hashPin_("dummy-credential-for-timing", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
  return DUMMY_PIN_HASH_;
}

// Re-checks a stored token and returns the authoritative user/permission
// payload straight from the backend. This is what the app calls on startup so
// a stale client-side "user" object can never be treated as proof of login.
function validateSession(token) {
  setupDatabase();
  var session = resolveSession_(token);
  if (!session.ok) return { status: "ERROR", code: session.code, message: session.message };

  var user = getUserRecord_(session.username);
  if (!user) return errCode_(ERR.INVALID_SESSION, "Invalid session. Please log in again.");

  return { status: "SUCCESS", user: publicUser_(user) };
}
