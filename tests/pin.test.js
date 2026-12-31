import test from "node:test";
import assert from "node:assert/strict";

// utils/pin.js imports api.js, which reads localStorage at module scope.
// node --test has no DOM, so stub it before the dynamic import.
if (typeof globalThis.localStorage === "undefined") {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
}

const { PIN_CHANGE_ERRORS, PIN_LENGTH_TEXT, validatePinChange } = await import(
  "../src/utils/pin.js"
);

test("valid change returns the normalized values to send", () => {
  const result = validatePinChange({
    currentPin: "old-pin",
    newPin: "  newpin  ",
    confirmPin: "newpin   ",
  });

  assert.deepEqual(result, { ok: true, currentPin: "old-pin", pin: "newpin" });
});

test("any empty field is reported before length checks", () => {
  for (const fields of [
    { currentPin: "", newPin: "newpin", confirmPin: "newpin" },
    { currentPin: "old-pin", newPin: "", confirmPin: "newpin" },
    { currentPin: "old-pin", newPin: "newpin", confirmPin: "" },
  ]) {
    const result = validatePinChange(fields);
    assert.equal(result.ok, false);
    assert.equal(result.error, PIN_CHANGE_ERRORS.EMPTY);
  }
});

test("the current PIN must satisfy the credential policy after trimming", () => {
  // Whitespace-only is truthy, so it reaches normalization and is rejected
  // there — exactly what the original inline check did.
  for (const currentPin of ["   ", "abc", "a".repeat(21), "12\n34"]) {
    const result = validatePinChange({ currentPin, newPin: "newpin", confirmPin: "newpin" });
    assert.equal(result.error, PIN_CHANGE_ERRORS.INVALID_CURRENT, JSON.stringify(currentPin));
  }
});

test("the new PIN must satisfy the credential policy after trimming", () => {
  for (const newPin of ["abc", "a".repeat(21), "ab\tcd"]) {
    const result = validatePinChange({ currentPin: "old-pin", newPin, confirmPin: newPin });
    assert.equal(result.error, PIN_CHANGE_ERRORS.INVALID_NEW, JSON.stringify(newPin));
  }
});

test("confirm compares normalized values, so outer whitespace does not matter", () => {
  const ok = validatePinChange({
    currentPin: "old-pin",
    newPin: " 482913 ",
    confirmPin: "482913",
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.pin, "482913");

  const bad = validatePinChange({
    currentPin: "old-pin",
    newPin: "482913",
    confirmPin: "731946",
  });
  assert.equal(bad.error, PIN_CHANGE_ERRORS.MISMATCH);
});

test("PIN_LENGTH_TEXT mirrors the exported credential bounds", () => {
  assert.match(PIN_LENGTH_TEXT, /^\d+-\d+$/);
  const [min, max] = PIN_LENGTH_TEXT.split("-").map(Number);
  assert.ok(min > 0 && max >= min);
});
