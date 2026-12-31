import test from "node:test";
import assert from "node:assert/strict";

import { createClientId } from "../src/utils/ids.js";

test("createClientId returns a unique opaque string on every call", () => {
  const ids = new Set();
  for (let i = 0; i < 200; i += 1) {
    const id = createClientId();
    assert.equal(typeof id, "string");
    assert.ok(id.length > 0);
    ids.add(id);
  }
  assert.equal(ids.size, 200);
});

test("createClientId keeps an optional prefix", () => {
  assert.match(createClientId("shop-"), /^shop-/);
  assert.match(createClientId("l"), /^l/);
});

test("createClientId still works when crypto.randomUUID is unavailable", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", {
    value: undefined,
    configurable: true,
    writable: true,
  });
  try {
    const a = createClientId();
    const b = createClientId();
    assert.equal(typeof a, "string");
    assert.ok(a.length > 0);
    assert.notEqual(a, b);
    assert.match(createClientId("p"), /^p/);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "crypto", descriptor);
  }
});
