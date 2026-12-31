# আমার হিসাব — Personal Finance Web App



**Stack:** React 18, Vite 8, Tailwind CSS 4, Chart.js, Google Apps Script, Google Sheets

---

## Features

**Wallets** — multiple wallets, each with a fixed currency and user-defined accounts with separate opening balances. V2 has no hardcoded Cash/Bank accounts: every wallet must be created with explicit initial accounts from the database account-type registry, and all balances are derived from real account rows and historical transaction account IDs. Rename a wallet or deactivate it; a wallet with history is deactivated rather than deleted so old records stay intact.

**Income & expense** — per-wallet, per-account, with category, vendor, description, note, and date. Edit and delete any transaction you have permission to manage.

**Transfers** — move money between any two wallets, with a separate amount for the receiving side so cross-currency transfers work. Written as a matched pair of rows; an incomplete pair is detected and repaired rather than duplicated.

**Bank operations** — movement between any two different accounts of the same wallet as a single action, recorded as a real transfer pair.

**Loans (হাওলাত)** — give and take loans, track repayments and extra additions, and see live remaining balances. A loan's financial state is always derived from its ledger rows, never from a stored total. Statuses: Active, Partial, পরিশোধিত, Overdue. Creating a loan for someone who still has one outstanding requires explicit confirmation. Loans can be filtered by status, date range, currency, and remaining amount. A loan's **wallet is pinned for good once the loan has any money recorded against it** (the initial disbursement, any addition, or any repayment): additions and repayments always move money through the loan's own wallet, and changing the wallet afterwards is refused — cancel the loan and create a new one instead.

**Shop credit ledger (বাকির খাতা)** — manage shop credit accounts with search, filters, sorting, and status changes. Each shop has market and payment entries backed by wallet accounts, plus a monthly statement with PDF preview, download, and share. Payment entries create matching wallet transactions, and edited or deleted payments keep the ledger and wallet balances in sync.

**Reports** — daily, weekly, monthly, and yearly charts, plus CSV export per wallet.

**Backup & restore** — download a V2 Master + per-wallet JSON manifest (including wallet spreadsheet snapshots, metadata, RequestJournal, and provisioning log for full Admin exports). Restore is preview-first: selecting a file shows a read-only summary and nothing is overwritten until an authorized Admin explicitly confirms. Validation checks manifest version/model, access scope, target wallet registry/SpreadsheetID, and ledger integrity; failures trigger rollback.

**Audit log** — every mutation is recorded with user, target, and detail. Includes a broken-transfer-pair integrity checker. The log is auto-pruned to a **rolling two-calendar-month window**: a daily trigger deletes anything older than the same day two months back (e.g. on 16-Oct it removes records before 16-Aug). The read endpoint applies the same cutoff, so the screen never shows a record outside the window, and an Admin can run **Cleanup now** by hand. Rows whose date cannot be parsed are always kept, and the window can be widened or narrowed by editing `AUDIT_RETENTION_MONTHS` in `backend/AuditRetention.gs`.

**Roles & permissions** — Admin, Sub-Admin, User. Actions are enforced in this order: **Wallet Access → Permission → Action**. Granting a wallet to a user automatically grants the default actions for that wallet; anything beyond that is an explicit, separately grantable permission. Five actions are Admin-only and can never be granted away: change role, change password, create admin, manage currencies, and manage accounts. Separately from permissions, **only an Admin may assign the `Admin` or `Sub-Admin` role** — a non-Admin with `ADD_USER` can create plain users but cannot mint another privileged account, and cannot change an existing Admin.

**Security** — PINs are stored as HMAC-SHA256 hashes with a per-PIN salt and a server-side pepper, and compared with a timing-safe check. Legacy plaintext PINs are verified once and migrated on next login. Changing a PIN, changing permissions, or deactivating a user bumps that user's session version, so every existing session dies immediately. Caller identity is bound server-side and can never be spoofed from the client payload. The last active Admin cannot be deleted, deactivated, or demoted. A user with financial history cannot be deleted, only deactivated.

**Duplicate protection** — every financial write carries a client-generated request ID. A retry with the same ID returns the original record instead of creating a second one; the same ID with different data is rejected. The request is fingerprinted on loan, amount, wallet, account, date **and note**, so two genuinely separate repayments of the same amount on the same day are not swallowed as a duplicate. The duplicate check runs *after* shape validation but *before* the already-paid, overpayment and balance checks — those read the very ledger the request changes, so checking them first made a retry of a successful payment come back as a failure.

**Money handling** — all amounts are stored and compared as integer cents. Floats are never used for arithmetic, and an overpayment is rejected rather than silently clamped. Amounts are validated in their raw submitted form, so `"1e3"`, `"0x10"`, `"1,000"` and non-numeric values are rejected instead of being coerced into a number.

---

## Project layout

```
Amar Hisab V2/              ← V2 master + per-wallet workspace
  backend/                  ← Google Apps Script (paste into your Apps Script project)
    Code.gs                   API router, action whitelist, caller identity binding
    MasterWalletDb.gs         master + per-wallet spreadsheet resolution
    Database.gs               sheet schemas, seed data, setup
    Security.gs               PIN hashing, session validation, permission primitives
    Auth.gs                   login, session tokens
    Users.gs                  user lifecycle, permissions, wallet access
    Wallets.gs                wallet CRUD, balances
    Transactions.gs           income, expense, transfer, bank operations
    Loans.gs                  loans, repayments, additions (largest file)
    ShopCreditLedger.gs       shops, markets, payments, history, reports
    Backup.gs                 backup export, scoped restore, validation
    Money.gs                  cent-exact amount parsing and arithmetic
    Reports.gs                report aggregation
    Audit.gs                  audit log reads, integrity check
    AuditRetention.gs         audit-log two-calendar-month auto-pruning + trigger
    Cache.gs                  ledger cache invalidation
    tests/                     zero-dependency node:test suite (not deployed)
  src/App.jsx                  header, bottom nav, tab routing
  src/api.js                   backend calls, session, permission constants
  src/pages/                   one file per screen
  src/components/              forms and reusable pieces
  src/utils/                   loan math, CSV export
  .github/workflows/           frontend deployment workflow (if used)
```

---

## Setup

### Step 1 — Deploy the backend

1. Create a standalone Google Apps Script project and create/point a **Master** spreadsheet. Set `MASTER_SPREADSHEET_ID` (and `ROOT_FOLDER_ID` / `ARCHIVE_FOLDER_ID` as needed) in **Project Settings → Script Properties**, plus `INITIAL_ADMIN_USERNAME` and `INITIAL_ADMIN_PIN` for first bootstrap. See `BACKEND_SETUP.md`.
2. Add the contents of each `.gs` source file in `backend/` as a script file of the same name. Do not deploy `.gs.tmp` files, `package.json`, or `tests/`.
3. **Deploy → New deployment → Web app**.
4. Execute as **Me**, Who has access: **Anyone**.
5. Copy the Web app URL (ends in `/exec`).
6. **(Optional) Turn on audit-log retention cleanup.** Run `installAuditCleanupTrigger_` once from the Apps Script editor (select it in the function dropdown → **Run**; approve the authorization prompt). This installs a daily trigger for `scheduledAuditCleanup`, which deletes audit rows older than two calendar months. It is idempotent — running it again creates no duplicate trigger. Admins can also trigger a one-off cleanup from the Audit Log screen's **Cleanup now** button.

### Step 2 — Point the frontend at the backend (V2)

Set your NEW V2 Apps Script Web App URL (do not reuse old V1 URL). No URL is bundled in the build; if unset, the app fails closed and refuses to send requests:

```env
VITE_API_URL=https://script.google.com/macros/s/<YOUR_NEW_V2_DEPLOYMENT_ID>/exec
```

For GitHub Pages deployments, set `VITE_API_URL` as a repository variable (`.github/workflows/deploy.yml` reads `vars.VITE_API_URL`). Optional local/browser override: `localStorage.setItem('hisab_api_url', '<url>')` (must be a full HTTPS URL, or localhost HTTP for development). V2 does not bundle any legacy backend URL.

### Step 3 — Set the base path

`vite.config.js` must match your repo name:

```js
base: "/amar-hisab-v2/",
```

If the repo is named `username.github.io` (a user/org page), set `base: "/"` instead.

### Step 4 — Push and turn on Pages

```bash
cd "Amar Hisab V2"
git add .
git commit -m "Initial commit"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git
git push -u origin main
```

Then on GitHub: **Settings → Pages → Build and deployment → Source → GitHub Actions**.

Live at `https://YOUR_USERNAME.github.io/YOUR_REPO/`. Watch the run in the **Actions** tab.

Note: the workflow builds and deploys **only the frontend**. The backend is Google Apps Script and must be deployed by hand from the Apps Script editor. Pushing this repo never publishes backend changes.

---

## Local development

```bash
cd "Amar Hisab V2"
npm install     # or: npm ci, to install the exact locked tree
npm run dev     # http://localhost:5173
```

| Script | What it does |
|---|---|
| `npm run dev` | Dev server with HMR |
| `npm run build` | Production build into `dist/` (set `VITE_BASE_PATH=/amar-hisab-v2/` for GitHub Pages project site) |
| `npm run preview` | Serve the built `dist/` locally |
| `npm run analyze` | Build with a bundle-size visualizer |
| `npm test` | Run the frontend unit tests (`node --test tests/**/*.test.js`) |

There is no lint or typecheck script for the frontend.

---

## Web-only scope

V2 is web-only. Android/Capacitor/native updater packaging is intentionally not included.
