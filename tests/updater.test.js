import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("V2 web-only build does not include native updater module", () => {
  assert.equal(existsSync(join(root, "src", "utils", "updater.js")), false);
});

test("V2 web-only build does not include Capacitor config", () => {
  assert.equal(existsSync(join(root, "capacitor.config.json")), false);
  assert.equal(existsSync(join(root, "android")), false);
});
