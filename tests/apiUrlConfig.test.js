import test from "node:test";
import assert from "node:assert/strict";

import { isValidApiUrl, setApiUrl, getApiUrl, sendApiRequest } from "../src/api.js";

// Node >=22 exposes localStorage only with --localstorage-file; provide an
// isolated in-memory implementation for this test file.
if (!globalThis.localStorage) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
    setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: (k) => { store.delete(String(k)); },
    clear: () => { store.clear(); },
  };
}

function clearUrl() {
  globalThis.localStorage.clear();
}

test("API URL accepts only absolute HTTPS endpoints or explicit local development HTTP", () => {
  assert.equal(isValidApiUrl("https://script.google.com/macros/s/ABC/exec"), true);
  assert.equal(isValidApiUrl("http://localhost:8080/exec"), true);
  assert.equal(isValidApiUrl("http://127.0.0.1:3000/exec"), true);
  assert.equal(isValidApiUrl(""), false);
  assert.equal(isValidApiUrl("/exec"), false);
  assert.equal(isValidApiUrl("javascript:alert(1)"), false);
  assert.equal(isValidApiUrl("http://example.invalid/exec"), false);
  assert.equal(isValidApiUrl("https://user:pass@script.google.com/exec"), false);
  assert.equal(isValidApiUrl("https://script.google.com/exec\nX-Injected: 1"), false);
});

test("setApiUrl stores a valid URL and refuses an invalid one without overwriting", () => {
  clearUrl();
  const endpoint = "https://script.google.com/macros/s/V2_DEMO/exec";
  assert.equal(setApiUrl(endpoint), endpoint);
  assert.equal(getApiUrl(), endpoint);
  assert.throws(() => setApiUrl("http://evil.test/exec"), /Invalid API URL/);
  assert.equal(getApiUrl(), endpoint);
  assert.equal(setApiUrl(""), "");
  assert.equal(getApiUrl(), "");
});

test("requests fail closed when no API URL is configured (no hardcoded legacy fallback)", async () => {
  clearUrl();
  assert.equal(getApiUrl(), "");
  await assert.rejects(
    () => sendApiRequest("getInitialData", ["casey"]),
    /Apps Script API URL is not configured/,
  );
});
