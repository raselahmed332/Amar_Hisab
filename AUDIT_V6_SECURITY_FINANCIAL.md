# Amar Hisab V6 — Security & Financial Fixes Audit
Date: 2026-12-31. Base: V5 FastLogin OldUI. No push/deploy/live data. localStorage session token accepted by user, unchanged.

## Session/CSP/XSS/API URL
- script-src 'self' (unsafe-inline removed; theme script/style external). style-src-attr unsafe-inline retained for React style attributes (cannot execute script). connect-src tightened to self + script.google.com + script.googleusercontent.com (+ build-time VITE_API_URL origin). frame-ancestors impossible via meta CSP.
- XSS: zero dangerouslySetInnerHTML/innerHTML/eval/document.write; profile image safeImageSrc (SVG rejected), PDF iframe blob-only.
- API URL: https only (loopback http dev), no credentials/fragment/injection/private-IP/metadata endpoints.

## PIN
PBKDF2-HMAC-SHA256 60,000 iterations (Argon2id unavailable in Apps Script), 32-byte unique salt, format pbkdf2-sha256:iterations:salt:hash, pepper retained, constant-time compare, rehash-on-successful-login migration from hmac/sha/plain/low-iteration, lockout 5. Offline key PBKDF2 220k already. Live Apps Script login timing must be measured in staging; iterations stored per record for tuning.

## Financial edge
7 new tests A-G exact balances. Bugs fixed: invalid stored amounts no longer silently zero (INVALID_STORED_AMOUNT), group recipient order must be complete unique permutation. Question: payout recipient order informational, not enforced (existing behavior kept).

## Fresh test run (2026-12-31)
Node v24.22.1, npm 10.9.4, npm ci from lockfile OK.
Frontend: npm test — 44 files, 265 tests, 265 pass, 0 fail, 0 skipped.
Backend: node --test "backend/tests/**/*.test.js" — 35 files, 282 tests, 282 pass, 0 fail, 0 skipped.
Build: npm run build — PASS (chunk warning only).
Missing dependencies: none. Limitations: mock Google Sheets, no live staging/browser/concurrency/pen-test; npm audit registry blocked previously.
