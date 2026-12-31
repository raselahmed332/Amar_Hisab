"use strict";

// PIN KDF: PBKDF2-HMAC-SHA256 stored format, unique salts, legacy-format
// verification + rehash-on-login migration, lockout, change/reset.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { loadBackend } = require("./load-backend.js");
const { createCache } = require("./stubs.js");

const PBKDF2_RE = /^pbkdf2-sha256:60000:[a-f0-9]{64}:[a-f0-9]{64}$/;

function setup() {
  const ctx = loadBackend();
  const cache = createCache();
  ctx.CacheService.getScriptCache = () => cache;
  ctx.setupDatabase();
  return ctx;
}

function addUserRow(ctx, username, storedPin, role) {
  ctx.getUsersSheet_().appendRow([
    username, username, storedPin, role || "User", "Active",
    "[]", "[]", "", "", "", "now", "now", 0,
  ]);
  ctx.cacheClear_("user");
}

test("PINs use PBKDF2-HMAC-SHA256 60k, unique salt, no plaintext stored", () => {
  const ctx = loadBackend();
  const a = ctx.hashPin_("word1234");
  const b = ctx.hashPin_("word1234"); // same PIN, different user/record
  assert.match(a, PBKDF2_RE);
  assert.match(b, PBKDF2_RE);
  assert.notEqual(a, b);
  assert.notEqual(a.split(":")[2], b.split(":")[2], "salts must differ");
  assert.equal(a.includes("word1234"), false);
  assert.equal(ctx.verifyPin_(a, "word1234"), true);
  assert.equal(ctx.verifyPin_(a, "wrong123"), false);
  assert.equal(ctx.isCurrentPinHash_(a), true);

  // Cross-check against Node's reference PBKDF2 (password = pepper + ":" + PIN).
  const pepper = ctx.PropertiesService.getScriptProperties().getProperty("PIN_HASH_PEPPER")
    || (ctx.hashPin_("x"), ctx.PropertiesService.getScriptProperties().getProperty("PIN_HASH_PEPPER"));
  const parts = a.split(":");
  const ref = crypto.pbkdf2Sync(
    pepper + ":word1234", Buffer.from(parts[2], "hex"), 60000, 32, "sha256",
  ).toString("hex");
  assert.equal(parts[3], ref);
});

test("tampered PBKDF2 records are refused (iterations/salt/hash bounds)", () => {
  const ctx = loadBackend();
  const good = ctx.hashPin_("word1234");
  const p = good.split(":");
  for (const bad of [
    `pbkdf2-sha256:99999999:${p[2]}:${p[3]}`, // DoS iteration count
    `pbkdf2-sha256:0:${p[2]}:${p[3]}`,
    `pbkdf2-sha256:abc:${p[2]}:${p[3]}`,
    `pbkdf2-sha256:60000:zz:${p[3]}`,
    `pbkdf2-sha256:60000:${p[2]}:${"0".repeat(64)}`,
    `pbkdf2-sha256:60000:${p[2]}`,
  ]) {
    assert.equal(ctx.verifyPin_(bad, "word1234"), false, bad);
  }
});

test("legacy hmac-sha256 and sha256 hashes verify and rehash on login", () => {
  const ctx = setup();
  const legacyHmac = ctx.hashPinLegacyHmac_("word1234", "legacysalt123");
  assert.match(legacyHmac, /^hmac-sha256:/);
  addUserRow(ctx, "hmacuser", legacyHmac);
  assert.equal(ctx.loginUser("hmacuser", "wrong123").status, "ERROR");
  assert.equal(ctx.getUserRecord_("hmacuser").PIN, legacyHmac, "no rehash on failure");
  assert.equal(ctx.loginUser("hmacuser", "word1234").status, "SUCCESS");
  ctx.cacheClear_("user");
  const upgraded = ctx.getUserRecord_("hmacuser").PIN;
  assert.match(upgraded, PBKDF2_RE);
  assert.equal(ctx.loginUser("hmacuser", "word1234").status, "SUCCESS", "still logs in");

  const salt = "legacy-salt";
  const digest = ctx.Utilities.computeDigest(
    ctx.Utilities.DigestAlgorithm.SHA_256, salt + ":word5678",
  ).map((byte) => (byte + 256).toString(16).slice(-2)).join("");
  addUserRow(ctx, "shauser", `sha256:${salt}:${digest}`);
  assert.equal(ctx.loginUser("shauser", "word5678").status, "SUCCESS");
  ctx.cacheClear_("user");
  assert.match(ctx.getUserRecord_("shauser").PIN, PBKDF2_RE);
});

test("low-iteration PBKDF2 verifies and is upgraded on login", () => {
  const ctx = setup();
  const weak = ctx.hashPin_("word1234", "a".repeat(64), 1000);
  assert.match(weak, /^pbkdf2-sha256:1000:/);
  assert.equal(ctx.isCurrentPinHash_(weak), false);
  addUserRow(ctx, "weakuser", weak);
  assert.equal(ctx.loginUser("weakuser", "word1234").status, "SUCCESS");
  ctx.cacheClear_("user");
  assert.match(ctx.getUserRecord_("weakuser").PIN, PBKDF2_RE);
});

test("lockout: 5 wrong PINs lock, correct PIN refused, generic message", () => {
  const ctx = setup();
  addUserRow(ctx, "lockuser", ctx.hashPin_("word1234"));
  let last;
  for (let i = 0; i < 5; i++) last = ctx.loginUser("lockuser", "wrong123");
  assert.equal(last.status, "ERROR");
  const locked = ctx.loginUser("lockuser", "word1234");
  assert.equal(locked.status, "ERROR");
  assert.equal(locked.message, last.message);
});

test("PIN change and Admin reset store PBKDF2; old PIN dies", () => {
  const ctx = setup(); // bootstrap admin / 1234
  addUserRow(ctx, "changeuser", ctx.hashPin_("word1234"));
  const changed = ctx.updateUserProfile(
    { username: "changeuser", currentPin: "word1234", pin: "newpass99" });
  {
    assert.equal(changed.status, "SUCCESS", changed.message);
    ctx.cacheClear_("user");
    assert.match(ctx.getUserRecord_("changeuser").PIN, PBKDF2_RE);
    assert.equal(ctx.loginUser("changeuser", "word1234").status, "ERROR");
    assert.equal(ctx.loginUser("changeuser", "newpass99").status, "SUCCESS");
  }
  const reset = ctx.resetPin("changeuser", "resetpass7", "admin");
  assert.equal(reset.status, "SUCCESS", reset.message);
  ctx.cacheClear_("user");
  assert.match(ctx.getUserRecord_("changeuser").PIN, PBKDF2_RE);
  assert.equal(ctx.loginUser("changeuser", "resetpass7").status, "SUCCESS");
});

test("new user creation stores PBKDF2 with its own salt", () => {
  const ctx = setup();
  const res = ctx.addUser("New One", "newone", "word1234", "User", [], [], "admin");
  assert.equal(res.status, "SUCCESS", res.message);
  ctx.cacheClear_("user");
  assert.match(ctx.getUserRecord_("newone").PIN, PBKDF2_RE);
  assert.equal(ctx.loginUser("newone", "word1234").status, "SUCCESS");
});
