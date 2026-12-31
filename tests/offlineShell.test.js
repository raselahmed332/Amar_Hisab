import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// Guards the GitHub Pages /finance-app/ offline shell contract. These are source
// checks, not a browser test: they prove the configuration no longer hard-codes
// the domain root, which is what previously made the PWA unusable under a
// subpath.
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

function read(...parts) {
  return readFileSync(join(root, ...parts), "utf8");
}

test("the manifest is installable from a subpath", () => {
  const manifest = JSON.parse(read("public", "manifest.webmanifest"));

  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  assert.equal(manifest.display, "standalone");
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);

  const sizes = manifest.icons.map((icon) => icon.sizes);
  assert.ok(sizes.includes("192x192"));
  assert.ok(sizes.includes("512x512"));
  assert.ok(manifest.icons.some((icon) => icon.purpose === "maskable"));

  manifest.icons.forEach((icon) => {
    const file = join(root, "public", icon.src);
    assert.ok(existsSync(file), `missing manifest icon: ${icon.src}`);
  });
});

test("the service worker derives every URL from its registration scope", () => {
  const source = read("public", "sw.js");

  assert.match(source, /self\.registration\.scope/);
  assert.doesNotMatch(source, /const APP_SHELL = \["\/", "\/index\.html"\]/);
  assert.match(source, /__AH_PRECACHE_MANIFEST__/);
  // API responses must never be cached.
  assert.match(source, /\/exec/);
});

test("the service worker is registered under BASE_URL, not the domain root", () => {
  const source = read("src", "main.jsx");

  assert.match(source, /import\.meta\.env\.BASE_URL/);
  assert.doesNotMatch(source, /register\("\/sw\.js"\)/);
  assert.match(source, /isNative\(\)/);
});

test("the build injects the hashed asset list into dist/sw.js", () => {
  const config = read("vite.config.js");

  assert.match(config, /PRECACHE_TOKEN = "__AH_PRECACHE_MANIFEST__"/);
  assert.match(config, /closeBundle/);
  assert.match(config, /config\.base/);
});

test("the built service worker is valid JavaScript", () => {
  // Runs only after a build has produced dist/sw.js. The previous injection
  // wrote a double-quoted literal inside the existing quotes, which made the
  // whole service worker a syntax error and silently disabled the offline
  // shell even though the build itself succeeded.
  const file = join(root, "dist", "sw.js");
  if (!existsSync(file)) return;
  const source = readFileSync(file, "utf8");
  assert.doesNotThrow(() => new Function(source));
  assert.doesNotMatch(source, /__AH_PRECACHE_MANIFEST__/);
});
