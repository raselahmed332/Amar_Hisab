// Static guard against missing imports / undefined identifiers in the React app.
// Vite/esbuild do not fail on unresolved globals, and unit tests mock individual
// modules, so a dropped import can pass CI and crash at runtime (as happened
// with Icon, loadCurrencies, ErrorBoundary and UserProfileView handlers).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "rolldown/experimental";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");

const GLOBALS = new Set([
  "Array","Object","String","Number","Boolean","Math","Date","JSON","Map","Set","WeakMap","WeakSet",
  "Promise","Error","TypeError","RangeError","RegExp","Function","Symbol","BigInt","Infinity","NaN",
  "undefined","null","true","false","this","super","console","window","document","navigator","location",
  "localStorage","sessionStorage","indexedDB","crypto","fetch","setTimeout","clearTimeout","setInterval",
  "clearInterval","requestAnimationFrame","cancelAnimationFrame","URL","URLSearchParams","TextEncoder",
  "TextDecoder","Intl","parseInt","parseFloat","isNaN","isFinite","encodeURIComponent","decodeURIComponent",
  "btoa","atob","Blob","File","FileReader","FormData","Headers","Request","Response","AbortController",
  "Event","CustomEvent","MouseEvent","KeyboardEvent","MutationObserver","ResizeObserver","IntersectionObserver",
  "performance","matchMedia","alert","confirm","prompt","structuredClone","queueMicrotask",
  "module","exports","process","globalThis","Reflect","Proxy","Uint8Array","ArrayBuffer",
  "DataView","Int32Array","Float64Array","BigInt64Array","CSS","HTMLElement","Node","Element","SVGElement",
  "Image","Audio","EventTarget","BroadcastChannel","Worker","caches","history","screen","getComputedStyle",
  "__APP_VERSION__","arguments","eval","decodeURI","encodeURI","escape","unescape","visualViewport",
  "scrollTo","open","close","parent","top","self","IDBKeyRange","DOMParser","XMLSerializer",
]);

function walkFiles(dir) {
  let out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out = out.concat(walkFiles(p));
    else if (/\.(js|jsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

function collectPattern(pat, add) {
  if (!pat) return;
  switch (pat.type) {
    case "Identifier":
    case "AssignmentTargetIdentifier": add(pat.name); break;
    case "RestElement": collectPattern(pat.argument, add); break;
    case "AssignmentPattern": collectPattern(pat.left, add); break;
    case "ArrayPattern": pat.elements.forEach((e) => collectPattern(e, add)); break;
    case "ObjectPattern":
      pat.properties.forEach((p) => collectPattern(p.type === "RestElement" ? p.argument : p.value, add));
      break;
    default: break;
  }
}

function freeIdentifiers(file) {
  const code = fs.readFileSync(file, "utf8");
  const parsed = parseSync(file, code, { lang: file.endsWith(".jsx") ? "jsx" : "js" });
  const declared = new Set();
  const refs = new Set();

  function isStaticKey(parent, node) {
    if (!parent) return false;
    if (parent.type === "MemberExpression" && parent.property === node && !parent.computed) return true;
    if ((parent.type === "Property" || parent.type === "MethodDefinition" || parent.type === "PropertyDefinition") &&
        parent.key === node && !parent.computed) return true;
    if (parent.type === "ExportSpecifier" && (parent.exported === node || parent.local === node)) return true;
    return false;
  }

  function walk(node, parent) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach((n) => walk(n, parent)); return; }
    if (typeof node.type !== "string") return;

    switch (node.type) {
      case "MetaProperty":
        return; // import.meta / new.target
      case "ImportDeclaration":
        node.specifiers.forEach((s) => declared.add(s.local.name || s.local));
        return;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        if (node.id) declared.add(node.id.name);
        (node.params || []).forEach((p) => collectPattern(p, (n) => declared.add(n)));
        if (node.type !== "FunctionDeclaration") { walk(node.body, node); return; }
        break;
      case "VariableDeclarator":
        collectPattern(node.id, (n) => declared.add(n));
        walk(node.init, node);
        return;
      case "ClassDeclaration":
      case "ClassExpression":
        if (node.id) declared.add(node.id.name);
        break;
      case "CatchClause":
        collectPattern(node.param, (n) => declared.add(n));
        break;
      case "Identifier":
        if (!isStaticKey(parent, node)) refs.add(node.name);
        return;
      default: break;
    }
    for (const [k, v] of Object.entries(node)) {
      if (["type", "loc", "span", "range", "start", "end"].includes(k)) continue;
      walk(v, node);
    }
  }
  walk(parsed.program || parsed.ast, null);
  return Array.from(refs).filter((n) => !declared.has(n) && !GLOBALS.has(n)).sort();
}

test("every frontend module resolves all identifier references (no missing imports)", () => {
  const files = walkFiles(SRC);
  assert.ok(files.length > 50, "unexpectedly small src scan");
  const problems = [];
  for (const file of files) {
    const unknown = freeIdentifiers(file);
    if (unknown.length) problems.push(`${path.relative(SRC, file)}: ${unknown.join(", ")}`);
  }
  assert.deepEqual(problems, [], "undefined identifiers in frontend source");
});
