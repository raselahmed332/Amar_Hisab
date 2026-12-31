import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { isValidApiUrl, isAppsScriptApiUrl } from "../src/api.js";
import { safeImageSrc, safePdfFrameSrc } from "../src/utils/safeUrl.js";

const root = new URL("..", import.meta.url).pathname;
const read = (p) => readFileSync(join(root, p), "utf8");

test("CSP: no script unsafe-inline, connect-src allowlisted", () => {
  const html = read("index.html");
  const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /script-src 'self';/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
  assert.match(csp, /style-src-elem 'self'/);
  assert.match(csp, /connect-src 'self' https:\/\/script\.google\.com https:\/\/script\.googleusercontent\.com/);
  assert.doesNotMatch(csp, /connect-src[^;]*\bhttps:;/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'self'/);
  assert.match(csp, /frame-src blob:/);
  // No inline script/style blocks remain in index.html.
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
  assert.doesNotMatch(html, /<style[\s>]/);
  assert.match(html, /theme-init\.js/);
  assert.match(html, /prepaint\.css/);
});

test("XSS: no dangerous sinks anywhere in src", () => {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(jsx?|tsx?)$/.test(name)) files.push(p);
    }
  };
  walk(join(root, "src"));
  assert.ok(files.length > 50);
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    assert.doesNotMatch(src, /dangerouslySetInnerHTML|\.innerHTML\s*=|document\.write|new Function\(|\beval\(/, f);
  }
});

test("safeImageSrc allows raster data/blob/https, rejects scriptable URLs", () => {
  assert.ok(safeImageSrc("data:image/png;base64,iVBORw0KGgo="));
  assert.ok(safeImageSrc("data:image/jpeg;base64,/9j/4AAQ"));
  assert.ok(safeImageSrc("blob:https://example.com/abc"));
  assert.ok(safeImageSrc("https://example.com/a.png"));
  assert.equal(safeImageSrc("data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Pg=="), null);
  assert.equal(safeImageSrc("javascript:alert(1)"), null);
  assert.equal(safeImageSrc("data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="), null);
  assert.equal(safeImageSrc("https://user:pass@example.com/a.png"), null);
  assert.equal(safeImageSrc(""), null);
  assert.equal(safeImageSrc(null), null);
});

test("safePdfFrameSrc only frames app blob URLs", () => {
  assert.ok(safePdfFrameSrc("blob:https://example.com/x"));
  assert.equal(safePdfFrameSrc("https://evil.example/x.pdf"), null);
  assert.equal(safePdfFrameSrc("javascript:alert(1)"), null);
});

test("API URL validation rejects injection, keeps Apps Script + custom https", () => {
  assert.equal(isValidApiUrl("https://script.google.com/macros/s/ABC/exec"), true);
  assert.equal(isAppsScriptApiUrl("https://script.google.com/macros/s/ABC/exec"), true);
  assert.equal(isValidApiUrl("https://api.example.com/exec"), true); // custom kept
  assert.equal(isAppsScriptApiUrl("https://api.example.com/exec"), false);
  assert.equal(isValidApiUrl("http://localhost:8787/exec"), true); // local dev
  for (const bad of [
    "javascript:alert(1)", "data:text/html,x", "//evil.example/exec",
    "http://script.google.com/exec", "https://user:pass@script.google.com/exec",
    "https://script.google.com/exec#frag", "https://192.168.1.1/exec",
    "https://10.0.0.5/exec", "https://169.254.169.254/latest/meta-data",
    "https://printer.local/exec", "https://exa mple.com/exec",
    "https:\\\\evil.example\\exec", "", "not a url",
  ]) assert.equal(isValidApiUrl(bad), false, bad);
});
