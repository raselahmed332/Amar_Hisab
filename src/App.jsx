import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  readThemeMode,
  saveThemeMode,
  resolveTheme,
  subscribeTheme,
  THEME_MODES,
} from "./utils/theme.js";
import {
  queueOfflineMutation,
  flushSyncQueue,
  isNetworkOfflineError,
} from "./utils/syncEngine.js";
import { buildQueuedMutationParams } from "./utils/queuedMutationParams.js";
import { runOrQueueOffline } from "./utils/offlineWrites.js";
import {
  clearOfflineCredential,
  clearUserOfflineData,
  countUnsyncedSyncOps,
  rewrapOfflineCredential,
  ensureOfflineCryptoKey,
  initializeOfflineCrypto,
  loadOfflineDataSnapshot,
  storeOfflineCredential,
  storeOfflineSessionSnapshot,
  saveOfflineDataSnapshot,
  migrateOfflineStoresToDeviceKey,
  clearOfflineCrypto,
  getPendingSyncOps,
  getSyncQueueSummary,
  retryFailedSyncOps,
  pruneApiCache,
  getOfflineCredentialRecord,
} from "./utils/offlineDb.js";
import {
  applyOptimisticDelete,
  applyOptimisticUpdate,
  applyPendingTransactionEntries,
  buildOptimisticTransactions,
  formatTransactionDateTime,
  upsertTransactions,
} from "./utils/offlineTransactions.js";
import SyncStatusBar from "./components/SyncStatusBar.jsx";
import { useToast } from "./components/Toast.jsx";
import { useConfirm } from "./components/ConfirmDialog.jsx";
import { createPageGates } from "./utils/permissions.js";
import { todayStr } from "./utils/dates.js";
import { calculateBalancesAfterTransactions, transactionBalanceDeltaCents } from "./utils/transactionBalance.js";
import {
  INITIAL_MONTHS, OLDER_PAGE_LIMIT, mergeTransactions, normalizeServerSummaries,
  metaHasMoreOlder, oldestCursor, applySummaryDeltas, calculateWindowedBalancesAfter,
} from "./utils/fastLogin.js";
import { amountToCentsOrZero, centsToAmount } from "./utils/money.js";
import { api, session, sendApiRequest, setApiCacheUser, onAuthFailure, AUTH_FAILURE_CODES, isOfflineSession } from "./api.js";
import { setAccounts as setAccountsRegistry, resetAccounts } from "./utils/accounts.js";
import { Icon } from "./ui/Icon.jsx";
import { loadCurrencies } from "./utils/currency.js";
import Popup from "./components/Popup.jsx";
import ErrorBoundary from "./components/ErrorBoundary.jsx";
function hideNativeSplash(){ /* web-only no-op */ }

const LoginScreen = lazy(() => import("./pages/LoginScreen.jsx"));
const DashboardView = lazy(() => import("./pages/DashboardView.jsx"));
const TransactionsView = lazy(() => import("./pages/TransactionsView.jsx"));
const ReportsView = lazy(() => import("./pages/ReportsView.jsx"));
const UserManagementView = lazy(() => import("./pages/UserManagementView.jsx"));
const WalletManagementView = lazy(() =>
  import("./pages/WalletManagementView.jsx"),
);
const AuditLogView = lazy(() => import("./pages/AuditLogView.jsx"));
const SettingsView = lazy(() => import("./pages/SettingsView.jsx"));
const BackupRestoreView = lazy(() => import("./pages/BackupRestoreView.jsx"));
const UserProfileView = lazy(() => import("./pages/UserProfileView.jsx"));
const LoanDashboardView = lazy(() => import("./pages/LoanDashboardView.jsx"));
const LoanDetailsView = lazy(() => import("./pages/LoanDetailsView.jsx"));
const SavingsDashboardView = lazy(() =>
  import("./pages/SavingsDashboardView.jsx"),
);
const SavingsDetailsView = lazy(() => import("./pages/SavingsDetailsView.jsx"));
const ShopCreditLedgerDashboardView = lazy(() =>
  import("./pages/ShopCreditLedgerDashboardView.jsx"),
);
const ShopLedgerDetailsView = lazy(() =>
  import("./pages/ShopLedgerDetailsView.jsx"),
);
const ShopLedgerReportView = lazy(() =>
  import("./pages/ShopLedgerReportView.jsx"),
);

const MoveMoneyForm = lazy(() =>
  import("./components/MoveMoneyForm.jsx"),
);
const TransactionEntryForm = lazy(() =>
  import("./components/TransactionEntryForm.jsx"),
);
const EditTransactionForm = lazy(() =>
  import("./components/EditTransactionForm.jsx"),
);
const EditTransferForm = lazy(() =>
  import("./components/EditTransferForm.jsx"),
);
const LoanForm = lazy(() => import("./components/LoanForm.jsx"));
const SavingsForm = lazy(() => import("./components/SavingsForm.jsx"));

function PageFallback() {
  return (
    <div className="flex items-center justify-center py-20">
      <div className="w-6 h-6 border-2 border-[var(--ah-brand)] border-t-transparent rounded-full animate-spin"></div>
    </div>
  );
}

export default function App() {
  // Startup never trusts localStorage. The session token is the only
  // credential: it is re-validated against the backend (validateSession) before
  // any user is shown, and the signed-in user comes from that response. The old
  // "hisab_user" cache is not read (or written) any more - nothing in this app
  // may use a locally stored object as proof of identity.
  const [currentUser, setCurrentUser] = useState(null);
  // A reload never signs the user in. The login screen is the first screen of
  // every app open; only a password (online or the 7-day offline credential)
  // can start a session.
  const [checkingAuth, setCheckingAuth] = useState(false);
  // Theme: "system" | "light" | "dark". `resolvedTheme` is what is actually on
  // screen, so the header icon always matches reality even when the OS
  // preference changes while the app is open.
  const [themeMode, setThemeMode] = useState(() => readThemeMode());
  const [resolvedTheme, setResolvedTheme] = useState(() =>
    resolveTheme(readThemeMode()),
  );
  const markLoginReady = useCallback(() => {
    void hideNativeSplash();
  }, []);
  const toast = useToast();
  const confirm = useConfirm();
  const [activeTab, setActiveTab] = useState("home");
  // Income / Expense / Transfer are entered in a popup overlay rather than a
  // full page. null = closed; otherwise the form key.
  const [formModal, setFormModal] = useState(null);
  // Unsynced-work logout dialog: { pending, failed } while open, else null.
  const [logoutPrompt, setLogoutPrompt] = useState(null);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [transactions, setTransactions] = useState([]);
  const [usersList, setUsersList] = useState([]);
  const [wallets, setWallets] = useState([]);
  const [categories, setCategories] = useState([]);
  const [categoriesLoading, setCategoriesLoading] = useState(true);
  const [accounts, setAccounts] = useState([]);
  const [loans, setLoans] = useState([]);
  const [loading, setLoading] = useState(false);
  // Fast login: authoritative server summaries + window meta, and whether a
  // background refresh is running behind cache-first rendered data.
  const [serverSummaries, setServerSummaries] = useState(null);
  const [summaryBaseTxns, setSummaryBaseTxns] = useState([]);
  const [transactionsMeta, setTransactionsMeta] = useState(null);
  const [dataRefreshing, setDataRefreshing] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const walletsCountRef = useRef(0);
  useEffect(() => { walletsCountRef.current = wallets.length; }, [wallets.length]);
  const [isOnline, setIsOnline] = useState(() => navigator.onLine !== false);
  // Session epoch guard. Bumped on every login AND every logout. Each request
  // captures the current epoch when it STARTS and only writes user/session
  // state if the epoch is still current when it RESOLVES. A boolean flag alone
  // was racy: it was re-armed at login, so a pre-logout response could resolve
  // after a new login and resurrect the previous user's session/data.
  const sessionEpoch = useRef(0);
  // Username whose state is currently fully hydrated from the server or the
  // encrypted snapshot. The snapshot writer refuses to run until it matches.
  const hydratedUserRef = useRef("");
  const offlineFallbackNotifiedRef = useRef(false);
  const [pullRefreshing, setPullRefreshing] = useState(false);

  // Apply + persist the chosen theme. In "system" mode the class follows the
  // OS preference live, so the header icon and the app chrome never disagree.
  useEffect(() => {
    saveThemeMode(themeMode);
  }, [themeMode]);

  useEffect(() => {
    const updateOnlineState = () => setIsOnline(navigator.onLine !== false);
    updateOnlineState();
    window.addEventListener("online", updateOnlineState);
    window.addEventListener("offline", updateOnlineState);
    return () => {
      window.removeEventListener("online", updateOnlineState);
      window.removeEventListener("offline", updateOnlineState);
    };
  }, []);

  const replayQueuedMutation = useCallback(async (operation, payload) => {
    const request = buildQueuedMutationParams(operation, payload, currentUser?.username, currentUser);
    return await sendApiRequest(request.action, request.params);
  }, [currentUser]);

  // Batched replay for the durable queue. The server executes the operations in
  // order and answers each one separately. If the deployment predates
  // syncBatch, the batch runner throws and the engine falls back to the
  // single-operation path above, so an older backend keeps working.
  const replayQueuedBatch = useCallback(async (entries) => {
    const operations = entries.map((entry) => {
      const request = buildQueuedMutationParams(entry.operation, entry.payload, currentUser?.username, currentUser);
      return { id: String(entry.id), action: request.action, params: request.params };
    });
    return await api.syncBatch(operations);
  }, [currentUser]);


  useEffect(() => subscribeTheme(setResolvedTheme), []);

  // Search & Filter state
  const [searchTerm, setSearchTerm] = useState("");
  const [filterType, setFilterType] = useState("All");
  const [filterWallet, setFilterWallet] = useState("All");
  const [filterUser, setFilterUser] = useState("All");
  const [filterAccount, setFilterAccount] = useState("All");

  const can = useCallback(
    (perm) => !!currentUser?.permissions?.includes(perm),
    [currentUser?.permissions],
  );
  const canAny = useCallback(
    (perms) => (perms || []).some((p) => can(p)),
    [can],
  );

  // Page-level gates: a page is visible when the user has ANY of the actions
  // that page exercises. The backend enforces all of them independently.
  // The gate matrix itself lives in utils/permissions.js so it can be tested
  // without mounting the app shell.
  const {
    canManageUsers,
    canManageWallets,
    canManageSettings,
    canLoan,
    canShopLedger,
    canSavings,
    canCreateSavings,
    canAddLoan,
    canEditLoan,
  } = createPageGates({ can, canAny, role: currentUser?.role });

  const showAlert = useCallback(
    (msg, type = "success") => toast(msg, type),
    [toast],
  );

  // Clear every user-scoped list and search/filter state so a freshly
  // logged-in user never sees the previous user's data or a stale filter
  // that silently hides rows.
  const resetUiState = useCallback(() => {
    setTransactions([]);
    setUsersList([]);
    setWallets([]);
    setCategories([]);
    setCategoriesLoading(true);
    setAccounts([]);
    resetAccounts();
    setLoans([]);
    setSearchTerm("");
    setFilterType("All");
    setFilterWallet("All");
    setFilterUser("All");
    setFilterAccount("All");
    setActiveTab("home");
    setFormModal(null);
  }, []);

  useEffect(() => {
    if (!checkingAuth && currentUser) void hideNativeSplash();
  }, [checkingAuth, currentUser]);

  // Hard logout: drops the token and every user-scoped list. Used both for an
  // explicit sign-out and whenever the backend reports the session is no longer
  // valid.
  const forceLogout = useCallback((options = {}) => {
    sessionEpoch.current += 1;
    hydratedUserRef.current = "";
    offlineFallbackNotifiedRef.current = false;
    resetUiState();
    setLogoutPrompt(null);
    setApiCacheUser("");
    if (currentUser?.username) {
      // Unsynced work is preserved encrypted for this user by default —
      // including on forced logout (session expiry, another tab, PIN
      // change) — and only deleted when the user explicitly chose discard
      // in the logout dialog (options.discardQueue). Snapshot/cache/
      // credential are cleared only on a clean logout with nothing pending
      // (options.clearSessionData). Runs before clearOfflineCrypto so queue
      // entries can still be identified for scoped handling.
      void clearUserOfflineData(currentUser.username, options)
        .catch(() => {})
        .finally(() => clearOfflineCrypto());
    } else {
      clearOfflineCrypto();
    }
    setCurrentUser(null);
    session.clear();
  }, [currentUser?.username, resetUiState]);

  // Startup: every app open and every reload starts at the login screen.
  //
  // A token in localStorage is a memory of a previous visit, not proof of
  // identity, so it is never used to restore a session automatically - not even
  // when it is still valid on the server. The user must enter their password
  // each time (or use the offline credential, which is capped at 7 days).
  // Dropping the token here also guarantees a half-expired session from a
  // previous visit can never be replayed later.
  useEffect(() => {
    // Scrub the identity cache written by older builds. It is no longer read,
    // but a leftover copy of the signed-in user object is data we should not
    // leave sitting in storage.
    localStorage.removeItem("hisab_user");
    session.clear();
    clearOfflineCrypto();
    setApiCacheUser("");
    setCheckingAuth(false);
  }, []);

  // Revalidate the active session, permissions, account status and wallet
  // access whenever connectivity returns. Offline permissions are only the last
  // known server-approved snapshot; the backend stays authoritative.
  //
  // - An expired/revoked session signs the user out.
  // - An offline-password session (token "offline-local-auth") cannot be
  //   revalidated: if the server is reachable it is rejected and the user must
  //   log in online; if the server is unreachable nothing changes.
  // - A network error keeps the current session and data intact.
  useEffect(() => {
    if (!currentUser || !isOnline) return undefined;
    const epoch = sessionEpoch.current;
    let cancelled = false;

    api
      .validateSession()
      .then((res) => {
        if (cancelled || sessionEpoch.current !== epoch) return;
        if (res && res.status === "SUCCESS" && res.user) {
          setCurrentUser((prev) => ({
            ...(prev || {}),
            ...res.user,
            permissions: Array.isArray(res.permissions)
              ? res.permissions
              : res.user.permissions,
          }));
          if (res.user.username) void loadCurrencies(res.user.username);
          return;
        }
        if (res && AUTH_FAILURE_CODES.includes(res.code)) forceLogout();
      })
      .catch(() => {
        // Network/offline failure: keep the current session and data.
      });

    return () => {
      cancelled = true;
    };
  }, [currentUser?.username, isOnline, forceLogout]);

  // Any request that comes back SESSION_EXPIRED / INVALID_SESSION / AUTH_REQUIRED
  // signs the user out immediately, from anywhere in the app.
  useEffect(() => onAuthFailure(() => forceLogout()), [forceLogout]);

  // Multi-tab guard: the session token lives in localStorage (shared), while
  // the signed-in user is per-tab state. If another tab logs in as someone
  // else (token changes) or logs out (token removed), this tab must not keep
  // sending requests as that other user — drop to the login screen.
  const sessionTokenRef = useRef(null);
  useEffect(() => {
    sessionTokenRef.current = currentUser ? session.get() : null;
  }, [currentUser]);
  useEffect(() => {
    const onStorage = (event) => {
      if (event.key !== "hisab_token") return;
      if (!sessionTokenRef.current) return;
      if (event.newValue !== sessionTokenRef.current) {
        showAlert("অন্য ট্যাবে সেশন পরিবর্তন হয়েছে। আবার লগইন করুন।", "warning");
        forceLogout();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [forceLogout, showAlert]);

  const loadData = useCallback(async () => {
    if (!currentUser) return;
    setLoading(true);
    const epoch = sessionEpoch.current;
    const username = currentUser.username;
    // Nothing may write the previous state into this user's snapshot while a
    // fresh load is in flight.
    hydratedUserRef.current = "";

    const applyData = async (data, offline) => {
      let mergedTransactions = data.transactions || [];
      if (!offline) {
        try {
          const pending = await getPendingSyncOps(username);
          mergedTransactions = applyPendingTransactionEntries(mergedTransactions, pending, {
            username,
            wallets: data.wallets || [],
            accounts: data.accounts || [],
          });
        } catch {
          // A broken queue must never stop the authenticated server payload
          // from rendering.
        }
      } else {
        try {
          const pending = await getPendingSyncOps(username);
          mergedTransactions = applyPendingTransactionEntries(mergedTransactions, pending, {
            username,
            wallets: data.wallets || [],
            accounts: data.accounts || [],
          });
        } catch {
          // Snapshot data is still usable even if the queue cannot be read.
        }
      }
      if (sessionEpoch.current !== epoch) return false;

      setTransactions(mergedTransactions);
      const summaries = normalizeServerSummaries(data.walletSummaries);
      setServerSummaries(summaries);
      // Base = server rows the summary was built from (before pending merge
      // is wrong: pending rows are local deltas, so base is raw server rows;
      // for snapshot, base is snapshot rows and summaries came with them).
      setSummaryBaseTxns(data.summaryBaseTxns || data.transactions || []);
      setTransactionsMeta(data.transactionsMeta || null);
      setUsersList(data.users || []);
      setWallets(data.wallets || []);
      setCategories(data.categories || []);
      setCategoriesLoading(false);
      setAccounts(data.accounts || []);
      if (Array.isArray(data.loans)) setLoans(data.loans);
      // Mirror the account list into the in-memory registry every account
      // dropdown reads from (mirrors how loadCurrencies seeds currencies).
      setAccountsRegistry(data.accounts || []);
      // Only now may the snapshot effect persist this user's state.
      hydratedUserRef.current = username;
      return true;
    };

    const loadSnapshot = async (silent = false) => {
      try {
        const snapshot = await loadOfflineDataSnapshot(username);
        if (sessionEpoch.current !== epoch) return false;
        if (!snapshot || !snapshot.data) return false;
        const applied = await applyData(snapshot.data, true);
        if (!applied) return false;
        if (!silent && !offlineFallbackNotifiedRef.current) {
          offlineFallbackNotifiedRef.current = true;
          showAlert("সার্ভারে সংযোগ করা যায়নি। শেষ সংরক্ষিত ডেটা দেখানো হচ্ছে।", "warning");
        }
        return true;
      } catch {
        return false;
      }
    };

    const offlineNow = typeof navigator !== "undefined" && navigator.onLine === false;
    if (offlineNow) {
      const restored = await loadSnapshot();
      if (!restored) showAlert("অফলাইনে কোনো সংরক্ষিত ডেটা পাওয়া যায়নি।", "error");
      setCategoriesLoading(false);
      setLoading(false);
      return;
    }

    // Cache-first: render encrypted snapshot immediately (last server-
    // approved data), refresh authoritative windowed data in background.
    const hadSnapshot = walletsCountRef.current === 0 ? await loadSnapshot(true) : false;
    if (sessionEpoch.current !== epoch) return;
    if (hadSnapshot) { setLoading(false); setDataRefreshing(true); }
    try {
      const res = await api.getInitialData(username, { months: INITIAL_MONTHS });
      if (sessionEpoch.current !== epoch) return;
      if (res.status === "ERROR") {
        showAlert(res.message, "error");
        if (AUTH_FAILURE_CODES.includes(res.code)) forceLogout();
        setCategoriesLoading(false);
        setDataRefreshing(false);
        setLoading(false);
        return;
      }
      const data = {
        transactions: res.transactions || [],
        users: res.users || [],
        wallets: res.wallets || [],
        categories: res.categories || [],
        accounts: res.accounts || [],
        walletSummaries: res.walletSummaries || null,
        transactionsMeta: res.transactionsMeta || null,
      };
      const applied = await applyData(data, false);
      if (!applied) return;
      offlineFallbackNotifiedRef.current = false;
      // Re-derive the user from the authoritative payload the backend
      // returned - an Admin may have changed its permissions or name.
      const authoritative = res.user || currentUser;
      const updated = {
        ...authoritative,
        permissions: res.permissions || authoritative.permissions,
        pinChangeRequired: authoritative.pinChangeRequired ?? currentUser?.pinChangeRequired,
      };
      setCurrentUser(updated);
      setApiCacheUser(updated?.username || username);
      setDataRefreshing(false);
      setLoading(false);
    } catch (err) {
      if (sessionEpoch.current !== epoch) return;
      // api.js already cleared the token for a dead session; the listener
      // above performs the actual sign-out. Never fall back to cached data for
      // a rejected session.
      if (err && AUTH_FAILURE_CODES.includes(err.code)) return;
      const restored = hadSnapshot || (await loadSnapshot());
      if (!restored) showAlert("ডেটা লোড করতে ব্যর্থ হয়েছে: " + err, "error");
      setCategoriesLoading(false);
      setDataRefreshing(false);
      setLoading(false);
    }
  }, [currentUser, showAlert, forceLogout]);

  // Persist the last authenticated data set (including optimistic rows) in the
  // encrypted `snapshots` store. Debounced because every transaction edit would
  // otherwise trigger a full AES-GCM write of the whole account history.
  useEffect(() => {
    const username = currentUser?.username;
    if (!username || hydratedUserRef.current !== username) return undefined;
    const timer = setTimeout(() => {
      if (hydratedUserRef.current !== username) return;
      void saveOfflineDataSnapshot(username, {
        transactions,
        users: usersList,
        wallets,
        categories,
        accounts,
        loans,
        walletSummaries: serverSummaries,
        summaryBaseTxns,
        transactionsMeta,
      }).catch(() => {});
    }, 600);
    return () => clearTimeout(timer);
  }, [currentUser?.username, transactions, usersList, wallets, categories, accounts, loans, serverSummaries, summaryBaseTxns, transactionsMeta]);

  // Load data on mount or when user changes. Offline the encrypted snapshot of
  // the last authenticated server payload is used instead; pending queue rows
  // are replayed on top so an unsynced transaction survives an app restart.
  useEffect(() => {
    if (!currentUser) return;
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.username]);



  // Per-wallet summary, computed from already-authorized transactions.
  // Single pass over all transactions rather than re-filtering the whole
  // array once per wallet — matters once there are more than a couple wallets.
  //
  // The cash/bank/totalBalance figures are LIFETIME: they are the wallet's
  // current standing balance and must include every historical movement.
  // income/expense are the current CALENDAR MONTH only — a lifetime "total
  // income" grows without bound and stops being useful as a spending signal.
  // Transaction Date is "YYYY-MM-DD" (see backend/Reports.gs), so the month
  // test is a plain string prefix, same shape the server uses for its ranges.
  const currentMonth = todayStr().slice(0, 7);
  const walletSummaries = useMemo(() => {
    // Authoritative server summaries (lifetime balances + current month)
    // adjusted by local deltas since fetch; fallback: compute from rows
    // (old backend / no summary in snapshot).
    if (serverSummaries) {
      const adjusted = applySummaryDeltas(serverSummaries, summaryBaseTxns, transactions, currentMonth);
      if (adjusted) {
        // Wallets missing from server map (newly created locally) get zero
        // shell so cards render; their rows are deltas once summary exists.
        wallets.forEach((w) => {
          if (!adjusted[w.WalletID]) adjusted[w.WalletID] = { totalBalance: 0, accounts: {}, income: 0, expense: 0 };
        });
        return adjusted;
      }
    }
    // Per-account balances. Each wallet starts from its configured accounts'
    // own opening balances (registry). No legacy Cash/Bank fallback.
    const summaries = Object.fromEntries(
      wallets.map((w) => {
        // V2: each wallet's starting balances come only from its configured
        // accounts. No legacy Cash/Bank fallback.
        const list = (accounts || []).filter(
          (a) => String(a.WalletID) === String(w.WalletID),
        );
        // Accumulate in integer cents; convert back once at the end.
        const perAccountCents = {};
        list.forEach((a) => {
          perAccountCents[a.AccountID] = amountToCentsOrZero(a.OpeningBalance);
        });
        return [
          w.WalletID,
          {
            totalBalance: 0,
            accounts: {},
            accountsCents: perAccountCents,
            income: 0,
            expense: 0,
            incomeCents: 0,
            expenseCents: 0,
          },
        ];
      }),
    );
    transactions.forEach((t) => {
      const summary = summaries[t.WalletID];
      if (!summary) return;
      const amtCents = amountToCentsOrZero(t.Amount);
      // A row with no parseable date is not "this month", so it contributes to
      // the balance but never to the monthly income/expense figures.
      const inCurrentMonth =
        typeof t.Date === "string" && t.Date.slice(0, 7) === currentMonth;
      // Only attribute the balance when the row names an account; a legacy row
      // with no Account contributes to nothing rather than a phantom key.
      const acct = t.Account ? String(t.Account) : "";
      const balanceDeltaCents = transactionBalanceDeltaCents(t);
      if (t.Type === "Income" && inCurrentMonth) summary.incomeCents += amtCents;
      if (t.Type === "Expense" && inCurrentMonth) summary.expenseCents += amtCents;
      if (acct && balanceDeltaCents !== null)
        summary.accountsCents[acct] = (summary.accountsCents[acct] || 0) + balanceDeltaCents;
    });
    Object.values(summaries).forEach((summary) => {
      summary.accounts = Object.fromEntries(
        Object.entries(summary.accountsCents).map(([id, cents]) => [id, centsToAmount(cents)]),
      );
      summary.totalBalance = centsToAmount(
        Object.values(summary.accountsCents).reduce((s, v) => s + v, 0),
      );
      summary.income = centsToAmount(summary.incomeCents);
      summary.expense = centsToAmount(summary.expenseCents);
      delete summary.accountsCents;
      delete summary.incomeCents;
      delete summary.expenseCents;
    });
    return summaries;
    // currentMonth is in the deps so an app left open across a month boundary
    // recomputes the monthly figures on the next render instead of showing
    // last month's numbers.
  }, [wallets, transactions, currentMonth, accounts, serverSummaries, summaryBaseTxns]);
  const transactionBalances = useMemo(
    () => (serverSummaries
      ? calculateWindowedBalancesAfter(transactions, serverSummaries)
      : calculateBalancesAfterTransactions(transactions, wallets, accounts)),
    [transactions, wallets, accounts, serverSummaries],
  );

  // Load one older page for a wallet and merge (dedupe by ID). Rows go into
  // BOTH current state and summary base: server lifetime summary already
  // includes them, so they must not count as a local delta.
  const loadOlderTransactions = useCallback(async (walletId) => {
    if (!walletId || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const cursor = oldestCursor(transactions, walletId);
      const res = await api.getTransactionsPage({
        walletId, beforeDate: cursor.beforeDate, beforeId: cursor.beforeId, limit: OLDER_PAGE_LIMIT,
      });
      if (res?.status === "ERROR") { showAlert(res.message || "পুরোনো লেনদেন লোড হয়নি", "error"); return; }
      const pageRows = res?.transactions || res?.rows || [];
      if (pageRows.length) {
        setTransactions((prev) => mergeTransactions(prev, pageRows));
        setSummaryBaseTxns((prev) => mergeTransactions(prev, pageRows));
      }
      const pageMeta = res?.transactionsMeta || res?.meta || null;
      const hasMore = pageMeta ? metaHasMoreOlder(pageMeta, walletId)
        : (res?.hasMoreOlder ?? res?.hasMore ?? pageRows.length >= OLDER_PAGE_LIMIT);
      setTransactionsMeta((prev) => ({
        ...(prev || {}), ...(pageMeta || {}), windowed: true,
        perWallet: { ...((prev || {}).perWallet || {}), [walletId]: { hasMoreOlder: !!hasMore } },
        hasMoreOlder: !!hasMore,
      }));
    } catch (err) {
      showAlert("পুরোনো লেনদেন লোড হয়নি: " + err, "error");
    } finally {
      setLoadingOlder(false);
    }
  }, [transactions, loadingOlder, showAlert]);

  // Merge one or two returned transaction rows into local state directly —
  // replacing a matching ID if it already exists, appending if it's new —
  // instead of re-fetching the entire dataset after every mutation.
  const upsertTxns = (prev, newTxns) => {
    const byId = new Map(prev.map((t) => [t.ID, t]));
    newTxns.forEach((t) => byId.set(t.ID, t));
    return Array.from(byId.values());
  };

  const upsertWallets = (prev, newWallets) => {
    const byId = new Map(Array.from(prev, (wallet) => [String(wallet.WalletID), wallet]));
    newWallets.forEach((wallet) => byId.set(String(wallet.WalletID), wallet));
    return Array.from(byId.values());
  };

  const closeForm = useCallback(() => setFormModal(null), []);

  const reconcileQueuedSyncResults = useCallback((results) => {
    if (!results || !results.length) return;

    const syncedTxns = [];
    const syncedWallets = [];
    const syncedLoans = [];
    const removedIds = new Set();
    const removedWalletIds = new Set();
    const removedLoanIds = new Set();
    const markedRows = new Map();
    let hasConflict = false;
    let needsReload = false;

    results.forEach((item) => {
      if (!item) return;
      const payload = item.entry?.payload || {};
      const refId = String(
        payload.clientId || payload.requestId || item.entry?.clientId || item.entry?.requestId || "",
      );
      if (refId && (item.status === "rejected" || item.status === "conflict")) {
        markedRows.set(refId, item.status);
      }
      if (item.entry?.operation === "addWallet" && item.status === "done") needsReload = true;
      if (item.entry?.operation === "updateWallet" && item.status === "done") needsReload = true;
      if (item.entry?.operation === "deleteWallet" && item.status === "done") needsReload = true;
      if (!item.result) return;
      if (item.result.status === "ERROR" && item.result.code === "DUPLICATE_REQUEST") {
        hasConflict = true;
        return;
      }
      if (item.result.status !== "SUCCESS") return;
      const transactionRows = [...(item.result.transactions || [])];
      if (item.result.transaction) {
        transactionRows.push(item.result.transaction);
      }
      if (transactionRows.length) {
        syncedTxns.push(...transactionRows.filter(Boolean));
      }

      const walletRows = [...(item.result.wallets || [])];
      if (item.result.wallet) walletRows.push(item.result.wallet);
      if (walletRows.length) syncedWallets.push(...walletRows.filter(Boolean));

      const loanRows = [...(item.result.loans || [])];
      if (item.result.loan) loanRows.push(item.result.loan);
      if (loanRows.length) syncedLoans.push(...loanRows.filter(Boolean));

      if (Array.isArray(item.result.deletedIds)) {
        item.result.deletedIds.forEach((id) => removedIds.add(String(id)));
      }
      if (Array.isArray(item.result.deletedWalletIds)) {
        item.result.deletedWalletIds.forEach((id) => removedWalletIds.add(String(id)));
      }
      if (Array.isArray(item.result.deletedLoanIds)) {
        item.result.deletedLoanIds.forEach((id) => removedLoanIds.add(String(id)));
      }
    });

    if (syncedTxns.length) {
      // The server rows replace the optimistic ones in place. Mark them as
      // confirmed for this session (and record when) so the pending badge turns
      // into "synced" instead of silently disappearing.
      const syncedIds = new Set(syncedTxns.map((row) => String(row?.ID)));
      const syncedAt = new Date().toISOString();
      setTransactions((prev) =>
        upsertTxns(prev, syncedTxns).map((row) =>
          syncedIds.has(String(row?.ID))
            ? { ...row, SyncStatus: "Synced", SyncedAt: syncedAt, ServerReceivedAt: syncedAt }
            : row,
        ),
      );
    }
    if (removedIds.size) {
      setTransactions((prev) => prev.filter((t) => !removedIds.has(String(t.ID))));
    }
    if (syncedWallets.length) {
      setWallets((prev) => upsertWallets(prev, syncedWallets));
    }
    if (removedWalletIds.size) {
      setWallets((prev) => prev.filter((wallet) => !removedWalletIds.has(String(wallet.WalletID))));
    }
    if (syncedLoans.length) {
      setLoans((prev) => upsertLoans(prev, syncedLoans));
    }
    if (removedLoanIds.size) {
      setLoans((prev) => prev.filter((loan) => !removedLoanIds.has(String(loan.id))));
    }
    if (markedRows.size) {
      // A rejected/conflicting local write stays visible (the user must not lose
      // sight of money they entered) but is marked so it can be corrected or
      // re-entered instead of being mistaken for a server-confirmed row.
      setTransactions((prev) => prev.map((transaction) => {
        const rowId = String(transaction?.ID);
        for (const [refId, status] of markedRows) {
          if (rowId === refId || rowId.startsWith(refId + "_")) {
            return { ...transaction, SyncStatus: status };
          }
        }
        return transaction;
      }));
    }
    if (needsReload) {
      // Wallet mutations return only a message/id, not a full row, so a queued
      // create/rename/delete is reflected by re-reading the authorized data.
      void loadData();
    }
    if (hasConflict) {
      showAlert("সার্ভারে একই queued request/edited payload শনাক্ত হয়েছে — ভিন্ন পরিবর্তন এড়িয়ে দেওয়া হয়েছে.", "warning");
    }
  }, [showAlert, loadData]);

  // --- Sync visibility, backoff scheduling and manual retry -----------------
  // The queue itself is durable; this state only mirrors its summary so the UI
  // can show Offline / Syncing / Pending / Failed honestly.
  const [syncSummary, setSyncSummary] = useState({
    pending: 0,
    due: 0,
    failed: 0,
    done: 0,
    lastError: "",
    nextAttemptAt: "",
    oldestPendingAt: "",
    failedItems: [],
  });
  const [syncRunning, setSyncRunning] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState("");

  const refreshSyncSummary = useCallback(async () => {
    const username = currentUser?.username;
    if (!username) {
      setSyncSummary({
        pending: 0, due: 0, failed: 0, done: 0, lastError: "",
        nextAttemptAt: "", oldestPendingAt: "", failedItems: [],
      });
      return;
    }
    try {
      const summary = await getSyncQueueSummary(username);
      setSyncSummary(summary);
    } catch {
      // A summary read failure must never stop the queue from draining.
    }
  }, [currentUser?.username]);

  const runQueuedSync = useCallback(async (options = {}) => {
    const username = currentUser?.username;
    if (!username || isOfflineSession()) return []; // needs online login first
    setSyncRunning(true);
    try {
      const results = await flushSyncQueue(
        (operation, payload) => replayQueuedMutation(operation, payload),
        { username, force: options.force === true, runBatch: replayQueuedBatch },
      );
      if (results && results.length) {
        reconcileQueuedSyncResults(results);
        if (results.some((item) => item.status === "done")) {
          setLastSyncAt(new Date().toISOString());
        }
      }
      return results || [];
    } catch {
      return [];
    } finally {
      setSyncRunning(false);
      void refreshSyncSummary();
    }
  }, [currentUser?.username, replayQueuedMutation, replayQueuedBatch, reconcileQueuedSyncResults, refreshSyncSummary]);

  // Automatic drain on login and whenever connectivity returns.
  useEffect(() => {
    if (!currentUser || !isOnline) return undefined;
    void runQueuedSync();
    return undefined;
  }, [currentUser?.username, isOnline, runQueuedSync]);

  // Keep the badge counts current while writes are queued.
  useEffect(() => {
    if (!currentUser) return undefined;
    void refreshSyncSummary();
    const timer = setInterval(() => void refreshSyncSummary(), 15000);
    const onChange = () => void refreshSyncSummary();
    window.addEventListener("hisab:sync-queue-changed", onChange);
    return () => {
      clearInterval(timer);
      window.removeEventListener("hisab:sync-queue-changed", onChange);
    };
  }, [currentUser?.username, refreshSyncSummary]);

  // 7-day offline credential expiry while the session stays open: without
  // this an offline session opened on day 6 would run forever. At expiry,
  // sign out (queue stays encrypted on device for the next online login).
  useEffect(() => {
    if (!currentUser?.username || !isOfflineSession()) return undefined;
    let timer;
    let cancelled = false;
    getOfflineCredentialRecord(currentUser.username, 0).then((record) => {
      if (cancelled) return;
      const expiresAt = Number(record?.expiresAt || 0);
      if (!expiresAt) return;
      const delay = expiresAt - Date.now();
      if (delay <= 0) {
        showAlert("অফলাইন লগইনের ৭ দিন শেষ। অনলাইনে লগইন করুন।", "warning");
        forceLogout();
        return;
      }
      timer = setTimeout(() => {
        showAlert("অফলাইন লগইনের ৭ দিন শেষ। অনলাইনে লগইন করুন।", "warning");
        forceLogout();
      }, Math.min(delay, 2147483647));
    }).catch(() => {});
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [currentUser?.username, forceLogout, showAlert]);

  // Honour a persisted backoff: when an entry is waiting on nextAttemptAt,
  // schedule one drain for that moment instead of polling the server.
  useEffect(() => {
    if (!currentUser || !isOnline) return undefined;
    const at = Date.parse(syncSummary.nextAttemptAt || "");
    if (!Number.isFinite(at)) return undefined;
    const delay = Math.max(1000, Math.min(60 * 60 * 1000, at - Date.now() + 500));
    const timer = setTimeout(() => void runQueuedSync(), delay);
    return () => clearTimeout(timer);
  }, [currentUser?.username, isOnline, syncSummary.nextAttemptAt, runQueuedSync]);

  // Manual "Sync now": re-queue rejected changes and bypass backoff once.
  const handleManualSync = useCallback(async () => {
    const username = currentUser?.username;
    if (!username) return;
    if (isOfflineSession()) {
      showAlert("আপনি অফলাইন সেশনে আছেন। সিঙ্ক করতে logout করে online login করুন।", "warning");
      return;
    }
    if (!isOnline) {
      showAlert("ইন্টারনেট সংযোগ নেই। সংযোগ ফিরলে স্বয়ংক্রিয়ভাবে সিঙ্ক হবে।", "warning");
      return;
    }
    const retried = await retryFailedSyncOps(username).catch(() => 0);
    const results = await runQueuedSync({ force: true });
    const summary = await getSyncQueueSummary(username).catch(() => null);
    if (summary && (summary.pending > 0 || summary.failed > 0)) {
      showAlert(
        `সিঙ্ক সম্পূর্ণ হয়নি: ${summary.pending} অপেক্ষমাণ, ${summary.failed} ব্যর্থ।`,
        "warning",
      );
      return;
    }
    if (retried > 0 || (results && results.length)) {
      showAlert("সব পরিবর্তন সার্ভারে সিঙ্ক হয়েছে।", "success");
    } else {
      showAlert("সিঙ্ক করার মতো কোনো পরিবর্তন নেই।", "info");
    }
  }, [currentUser?.username, isOnline, runQueuedSync, showAlert]);


  // Logout never silently deletes unsynced financial work. With nothing
  // pending it is the old clean logout; with pending/failed entries the
  // user chooses: sync now, keep the work encrypted on this device for
  // their next login, or explicitly discard it.
  const finishLogout = useCallback((options = {}) => {
    setLogoutPrompt(null);
    // Fire-and-forget: the local session is dropped regardless of the response.
    api.logout().catch(() => {});
    forceLogout(options);
  }, [forceLogout]);

  const handleLogout = useCallback(async () => {
    const username = currentUser?.username;
    if (!username) {
      finishLogout();
      return;
    }
    const unsynced = await countUnsyncedSyncOps(username).catch(() => ({ pending: 0, failed: 0, total: 0 }));
    if (unsynced.total > 0) {
      setLogoutPrompt({ pending: unsynced.pending, failed: unsynced.failed });
      return;
    }
    finishLogout();
  }, [currentUser?.username, finishLogout]);

  const handleLogoutSyncNow = useCallback(async () => {
    const username = currentUser?.username;
    if (!username || logoutBusy) return;
    setLogoutBusy(true);
    try {
      await handleManualSync();
      const unsynced = await countUnsyncedSyncOps(username).catch(() => null);
      if (unsynced && unsynced.total === 0) {
        finishLogout();
      } else if (unsynced) {
        setLogoutPrompt({ pending: unsynced.pending, failed: unsynced.failed });
      }
    } finally {
      setLogoutBusy(false);
    }
  }, [currentUser?.username, logoutBusy, handleManualSync, finishLogout]);

  const handleLogoutDiscard = useCallback(async () => {
    if (logoutBusy) return;
    const ok = await confirm({
      title: "অসিঙ্ক কাজ মুছে ফেলবেন?",
      message: "সার্ভারে পাঠানো হয়নি এমন পরিবর্তনগুলো এই ডিভাইস থেকে স্থায়ীভাবে মুছে যাবে। এগুলো আর ফেরত পাওয়া যাবে না।",
      confirmLabel: "হ্যাঁ, মুছে লগআউট",
      cancelLabel: "বাতিল",
      danger: true,
    });
    if (ok) finishLogout({ discardQueue: true });
  }, [logoutBusy, confirm, finishLogout]);

  const queueTransactionOffline = async (payload, message) => {
    // Preserve the business date together with the local wall-clock time and
    // the device's timezone offset. The server still receives the existing
    // `date` field (yyyy-MM-dd) unchanged; these extra fields make the local
    // record auditable and keep "entered at 12:30" separate from "synced later".
    const createdLocallyAt = new Date();
    const timezoneOffset = -createdLocallyAt.getTimezoneOffset();
    const transactionDateTime = formatTransactionDateTime(payload.date, createdLocallyAt);
    let queued;
    try {
      // The IndexedDB write must succeed before the form is allowed to close or
      // the row is shown as saved. A failed write keeps the form open with the
      // user's input intact.
      queued = await queueOfflineMutation("addTransaction", payload, {
        username: currentUser.username,
        walletId: payload.walletId || payload.fromWalletId,
        createdLocallyAt: createdLocallyAt.toISOString(),
        timezoneOffset,
        transactionDateTime,
      });
    } catch (err) {
      showAlert("লেনদেনটি অফলাইনে সংরক্ষণ করা যায়নি: " + err, "error");
      setLoading(false);
      throw err;
    }

    const optimistic = buildOptimisticTransactions(payload, {
      wallets,
      accounts,
      username: currentUser.username,
      id: queued.clientId || queued.requestId || queued.id,
      createdLocallyAt: createdLocallyAt.toISOString(),
      timezoneOffset,
      transactionDateTime,
    });
    if (optimistic.length) {
      setTransactions((prev) => upsertTransactions(prev, optimistic));
    }
    void refreshSyncSummary();
    showAlert(message, "success");
    setLoading(false);
    return {
      status: "QUEUED",
      message: "অফলাইনে সংরক্ষিত হয়েছে; ইন্টারনেট ফিরলে সিঙ্ক হবে।",
      requestId: queued.requestId,
      clientId: queued.clientId,
    };
  };

  const handleSaveTransaction = async (formData) => {
    setLoading(true);
    const payload = { ...formData, user: currentUser.username };
    if (!isOnline) {
      return await queueTransactionOffline(
        payload,
        "অফলাইনে লেনদেনটি সংরক্ষিত হয়েছে। ইন্টারনেট ফিরে এলে এটি সিঙ্ক হবে।",
      );
    }
    try {
      const res = await api.addTransaction(payload);
      showAlert(res.message, res.status === "ERROR" ? "error" : "success");
      if (res.status === "SUCCESS") {
        const newTxns =
          res.transactions || (res.transaction ? [res.transaction] : []);
        if (newTxns.length)
          setTransactions((prev) => upsertTransactions(prev, newTxns));
      }
      setLoading(false);
      return res;
    } catch (err) {
      if (isNetworkOfflineError(err)) {
        return await queueTransactionOffline(
          payload,
          "ইন্টারনেট নেই, তাই লেনদেনটি অফলাইনে সংরক্ষিত হয়েছে। ইন্টারনেট ফিরলে এটি সিঙ্ক হবে।",
        );
      }
      showAlert("ত্রুটি: " + err, "error");
      setLoading(false);
      throw err;
    }
  };

  // The modal forms close themselves on a successful save; a failed save stays
  // open so the user can correct the input without retyping it.
  const handleModalSave = (formData) =>
    handleSaveTransaction(formData).then((res) => {
      // QUEUED means the encrypted IndexedDB queue write already succeeded, so
      // the popup can close. A rejected queue write throws and leaves it open.
      if (res && (res.status === "SUCCESS" || res.status === "QUEUED")) {
        setFormModal(null);
      }
      return res;
    });

  const handleDeleteTxn = async (id, walletId) => {
    const ok = await confirm({
      message: "আপনি কি এই লেনদেনটি মুছে ফেলতে চান?",
    });
    if (!ok) return;
    setLoading(true);
    const payload = { id, walletId, adminUsername: currentUser.username };

    const queueDeleteOffline = async (message) => {
      try {
        await queueOfflineMutation("deleteTransaction", payload, {
          username: currentUser.username,
          walletId,
        });
      } catch (err) {
        showAlert("ডিলিট অফলাইনে সংরক্ষণ করা যায়নি: " + err, "error");
        setLoading(false);
        return false;
      }
      setTransactions((prev) => applyOptimisticDelete(prev, id));
      showAlert(message, "success");
      setLoading(false);
      return true;
    };

    if (!isOnline) {
      await queueDeleteOffline("অফলাইনে ডিলিট অপারেশনটি সংরক্ষিত হয়েছে। ইন্টারনেট ফিরলে সিঙ্ক হবে।");
      return;
    }
    api
      .deleteTransaction(id, walletId, currentUser.username)
      .then((res) => {
        showAlert(res.message, res.status === "ERROR" ? "error" : "success");
        if (res.status === "SUCCESS") {
          const removedIds = res.deletedIds || [id];
          setTransactions((prev) =>
            removedIds.reduce((list, removedId) => applyOptimisticDelete(list, removedId), prev),
          );
        }
        setLoading(false);
      })
      .catch(async (err) => {
        if (isNetworkOfflineError(err)) {
          await queueDeleteOffline("ইন্টারনেট নেই, তাই ডিলিট অপারেশনটি সংরক্ষিত হয়েছে। ইন্টারনেট ফিরলে সিঙ্ক হবে।");
          return;
        }
        showAlert("ত্রুটি: " + err, "error");
        setLoading(false);
      });
  };

  const handleUpdateTransaction = async (data) => {
    setLoading(true);
    const payload = { ...data, user: currentUser.username };

    const queueUpdateOffline = async (message) => {
      let queued;
      try {
        queued = await queueOfflineMutation("updateTransaction", payload, {
          username: currentUser.username,
          walletId: payload.walletId,
        });
      } catch (err) {
        showAlert("আপডেট অফলাইনে সংরক্ষণ করা যায়নি: " + err, "error");
        setLoading(false);
        throw err;
      }
      setTransactions((prev) => applyOptimisticUpdate(prev, payload, { offline: true }));
      showAlert(message, "success");
      setLoading(false);
      setActiveTab(can("VIEW_TRANSACTIONS") ? "transactions" : "home");
      return {
        status: "QUEUED",
        message: "অফলাইনে সংরক্ষিত হয়েছে; ইন্টারনেট ফিরলে সিঙ্ক হবে।",
        requestId: queued.requestId,
        clientId: queued.clientId,
      };
    };

    if (!isOnline) {
      return await queueUpdateOffline(
        "অফলাইনে আপডেটটি সংরক্ষিত হয়েছে। ইন্টারনেট ফিরলে সিঙ্ক হবে।",
      );
    }
    try {
      const res = await api.updateTransaction(data, currentUser.username);
      showAlert(res.message, res.status === "ERROR" ? "error" : "success");
      if (res.status === "SUCCESS") {
        const updated =
          res.transactions || (res.transaction ? [res.transaction] : []);
        if (updated.length)
          setTransactions((prev) => upsertTxns(prev, updated));
        // A user who came from the profile edit form may not have
        // VIEW_TRANSACTIONS; don't dump them on a gated-off blank tab.
        setActiveTab(can("VIEW_TRANSACTIONS") ? "transactions" : "home");
      }
      setLoading(false);
      return res;
    } catch (err) {
      if (isNetworkOfflineError(err)) {
        return await queueUpdateOffline(
          "ইন্টারনেট নেই, তাই আপডেটটি অফলাইনে সংরক্ষিত হয়েছে। ইন্টারনেট ফিরলে সিঙ্ক হবে।",
        );
      }
      showAlert("ত্রুটি: " + err, "error");
      setLoading(false);
      throw err;
    }
  };

  const handleUserAction = (action, username, value) => {
    setLoading(true);
    const done = (res) => {
      showAlert(res.message, res.status === "ERROR" ? "error" : "success");
      if (res.status === "SUCCESS") loadData();
      else setLoading(false);
    };
    const onErr = (err) => {
      showAlert("ত্রুটি: " + err, "error");
      setLoading(false);
    };
    if (action === "delete")
      api.deleteUser(username, currentUser.username).then(done).catch(onErr);
    else
      api
        .setUserStatus(username, value, currentUser.username)
        .then(done)
        .catch(onErr);
  };

  // Merge returned loan rows into local state by id (replace existing, append new).
  const upsertLoans = (prev, newLoans) => {
    const byId = new Map(Array.from(prev, (l) => [String(l.id), l]));
    newLoans.forEach((l) => byId.set(String(l.id), l));
    return Array.from(byId.values());
  };

  const handleCheckActiveLoans = (identity) => {
    // Quiet server-side check used before creating a NEW loan. The server, not
    // the local loan list, decides whether this person has outstanding loans.
    return api
      .getPersonActiveLoans(currentUser.username, identity)
      .then((res) => {
        if (res && res.status === "ERROR")
          throw new Error(res.message || "লোনের আগের রেকর্ড যাচাই করা যায়নি।");
        return res;
      });
  };

  const handleSaveLoan = (formData) => {
    setLoading(true);
    const payload = { ...formData, user: currentUser.username };
    if (!isOnline) {
      return queueOfflineMutation("addLoan", payload, { username: currentUser.username })
        .then((queued) => {
          const optimisticLoan = {
            ...payload,
            id: payload.id || queued.requestId || queued.clientId,
            requestId: queued.requestId,
            clientId: queued.clientId,
            Offline: true,
          };
          setLoans((prev) => upsertLoans(prev, [optimisticLoan]));
          showAlert("অফলাইনে লোনটি Queue-এ রাখা হয়েছে। ইন্টারনেট ফিরে এলে এটি সিঙ্ক হবে।", "success");
          setLoading(false);
          return { status: "QUEUED", message: "অফলাইনে Queue-এ রাখা হয়েছে।" };
        })
        .catch((err) => {
          showAlert("ত্রুটি: " + err, "error");
          setLoading(false);
          throw err;
        });
    }
    return api
      .addLoan(payload)
      .then((res) => {
        showAlert(res.message, res.status === "ERROR" ? "error" : "success");
        if (res.status === "SUCCESS") {
          if (res.loan) setLoans((prev) => upsertLoans(prev, [res.loan]));
          if (res.transactions?.length)
            setTransactions((prev) => upsertTxns(prev, res.transactions));
        }
        setLoading(false);
        return res;
      })
      .catch(async (err) => {
        if (isNetworkOfflineError(err)) {
          const queued = await queueOfflineMutation("addLoan", payload, { username: currentUser.username });
          const optimisticLoan = {
            ...payload,
            id: payload.id || queued.requestId || queued.clientId,
            requestId: queued.requestId,
            clientId: queued.clientId,
            Offline: true,
          };
          setLoans((prev) => upsertLoans(prev, [optimisticLoan]));
          showAlert("ইন্টারনেট নেই, তাই লোনটি অফলাইনে Queue-এ রাখা হয়েছে।", "success");
          setLoading(false);
          return { status: "QUEUED", message: "অফলাইনে Queue-এ রাখা হয়েছে।" };
        }
        showAlert("ত্রুটি: " + err, "error");
        setLoading(false);
        throw err;
      });
  };

  const handleCreateSavingsPlan = (formData) => {
    setLoading(true);
    const payload = { ...formData, user: currentUser.username };
    if (!isOnline) {
      return queueOfflineMutation("createSavingsPlan", payload, { username: currentUser.username })
        .then((queued) => {
          showAlert("অফলাইনে সঞ্চয় পরিকল্পনাটি Queue-এ রাখা হয়েছে।", "success");
          setLoading(false);
          return { status: "QUEUED", message: "অফলাইনে Queue-এ রাখা হয়েছে।", requestId: queued.requestId };
        })
        .catch((err) => {
          showAlert("ত্রুটি: " + err, "error");
          setLoading(false);
          throw err;
        });
    }
    return api
      .createSavingsPlan(payload)
      .then((res) => {
        showAlert(res.message, res.status === "ERROR" ? "error" : "success");
        setLoading(false);
        return res;
      })
      .catch(async (err) => {
        if (isNetworkOfflineError(err)) {
          const queued = await queueOfflineMutation("createSavingsPlan", payload, { username: currentUser.username });
          showAlert("ইন্টারনেট নেই, তাই সঞ্চয় পরিকল্পনাটি Queue-এ রাখা হয়েছে।", "success");
          setLoading(false);
          return { status: "QUEUED", message: "অফলাইনে Queue-এ রাখা হয়েছে।", requestId: queued.requestId };
        }
        showAlert("ত্রুটি: " + err, "error");
        setLoading(false);
        throw err;
      });
  };

  const handleUpdateLoan = (formData) => {
    setLoading(true);
    const payload = { ...formData, user: currentUser.username };
    if (!isOnline) {
      return queueOfflineMutation("updateLoan", payload, { username: currentUser.username })
        .then((queued) => {
          setLoans((prev) => upsertLoans(prev, [{ ...payload, id: payload.id || queued.requestId || queued.clientId, requestId: queued.requestId, clientId: queued.clientId, Offline: true }]));
          showAlert("অফলাইনে লোন আপডেটটি Queue-এ রাখা হয়েছে।", "success");
          setLoading(false);
          return { status: "QUEUED", message: "অফলাইনে Queue-এ রাখা হয়েছে।" };
        })
        .catch((err) => {
          showAlert("ত্রুটি: " + err, "error");
          setLoading(false);
          throw err;
        });
    }
    return api
      .updateLoan(payload, currentUser.username)
      .then((res) => {
        showAlert(res.message, res.status === "ERROR" ? "error" : "success");
        if (res.status === "SUCCESS") {
          if (res.loan) setLoans((prev) => upsertLoans(prev, [res.loan]));
        }
        setLoading(false);
        return res;
      })
      .catch(async (err) => {
        if (isNetworkOfflineError(err)) {
          const queued = await queueOfflineMutation("updateLoan", payload, { username: currentUser.username });
          setLoans((prev) => upsertLoans(prev, [{ ...payload, id: payload.id || queued.requestId || queued.clientId, requestId: queued.requestId, clientId: queued.clientId, Offline: true }]));
          showAlert("ইন্টারনেট নেই, তাই লোন আপডেটটি Queue-এ রাখা হয়েছে।", "success");
          setLoading(false);
          return { status: "QUEUED", message: "অফলাইনে Queue-এ রাখা হয়েছে।" };
        }
        showAlert("ত্রুটি: " + err, "error");
        setLoading(false);
        throw err;
      });
  };

  const handleLoanRepayment = (loanId, formData) => {
    setLoading(true);
    const payload = { ...formData, loanId, user: currentUser.username };
    if (!isOnline) {
      return queueOfflineMutation("addLoanRepayment", payload, { username: currentUser.username })
        .then((queued) => {
          showAlert("অফলাইনে লোন ফেরত Queue-এ রাখা হয়েছে।", "success");
          setLoading(false);
          return { status: "QUEUED", message: "অফলাইনে Queue-এ রাখা হয়েছে।", requestId: queued.requestId };
        })
        .catch((err) => {
          showAlert("ত্রুটি: " + err, "error");
          setLoading(false);
          throw err;
        });
    }
    return api
      .addLoanRepayment(payload)
      .then((res) => {
        showAlert(res.message, res.status === "ERROR" ? "error" : "success");
        if (res.status === "SUCCESS") {
          if (res.loan) setLoans((prev) => upsertLoans(prev, [res.loan]));
          if (res.transactions?.length)
            setTransactions((prev) => upsertTxns(prev, res.transactions));
        }
        setLoading(false);
        return res;
      })
      .catch(async (err) => {
        if (isNetworkOfflineError(err)) {
          const queued = await queueOfflineMutation("addLoanRepayment", payload, { username: currentUser.username });
          showAlert("ইন্টারনেট নেই, তাই লোন ফেরতটি Queue-এ রাখা হয়েছে।", "success");
          setLoading(false);
          return { status: "QUEUED", message: "অফলাইনে Queue-এ রাখা হয়েছে।", requestId: queued.requestId };
        }
        showAlert("ত্রুটি: " + err, "error");
        setLoading(false);
        throw err;
      });
  };

  // Cancelling a loan is a SOFT delete: the row stays with status CANCELLED and
  // every wallet effect row it created is reversed. loadData() re-pulls
  // transactions/wallets so no balance card still shows the removed money.
  const handleCancelLoan = (loanId) => {
    setLoading(true);
    const payload = { id: loanId, adminUsername: currentUser.username };
    if (!isOnline) {
      return queueOfflineMutation("deleteLoan", payload, { username: currentUser.username })
        .then((queued) => {
          showAlert("অফলাইনে লোন বাতিলকরণ Queue-এ রাখা হয়েছে।", "success");
          setLoading(false);
          return { status: "QUEUED", message: "অফলাইনে Queue-এ রাখা হয়েছে।", requestId: queued.requestId };
        })
        .catch((err) => {
          showAlert("ত্রুটি: " + err, "error");
          setLoading(false);
          throw err;
        });
    }
    return api
      .deleteLoan(loanId, currentUser.username)
      .then((res) => {
        showAlert(res.message, res.status === "ERROR" ? "error" : "success");
        if (res.status === "SUCCESS") {
          if (res.loan) setLoans((prev) => upsertLoans(prev, [res.loan]));
          loadData();
        }
        setLoading(false);
        return res;
      })
      .catch(async (err) => {
        if (isNetworkOfflineError(err)) {
          const queued = await queueOfflineMutation("deleteLoan", payload, { username: currentUser.username });
          showAlert("ইন্টারনেট নেই, তাই লোন বাতিলকরণ Queue-এ রাখা হয়েছে।", "success");
          setLoading(false);
          return { status: "QUEUED", message: "অফলাইনে Queue-এ রাখা হয়েছে।", requestId: queued.requestId };
        }
        showAlert("ত্রুটি: " + err, "error");
        setLoading(false);
        throw err;
      });
  };

  const handleEditLoanRepayment = (formData) => {
    setLoading(true);
    const payload = { ...formData, user: currentUser.username };
    return runOrQueueOffline({
      operation: "updateLoanRepayment",
      payload,
      metadata: { username: currentUser.username },
      online: isOnline,
      execute: () => api.updateLoanRepayment(payload, currentUser.username),
      offlineMessage: "এই আপডেটটি শুধু ইন্টারনেট সংযোগ থাকলে করা যাবে।",
    })
      .then((res) => {
        showAlert(res.message, res.status === "ERROR" ? "error" : "success");
        if (res.status === "SUCCESS") {
          if (res.loan) setLoans((prev) => upsertLoans(prev, [res.loan]));
          if (res.transactions?.length)
            setTransactions((prev) => upsertTxns(prev, res.transactions));
          else if (res.loan) loadData();
        }
        setLoading(false);
        return res;
      })
      .catch((err) => {
        showAlert("ত্রুটি: " + err.message, "error");
        setLoading(false);
        throw err;
      });
  };

  const handleDeleteLoanRepayment = (paymentId) => {
    setLoading(true);
    const payload = { paymentId, user: currentUser.username };
    return runOrQueueOffline({
      operation: "deleteLoanRepayment",
      payload,
      metadata: { username: currentUser.username },
      online: isOnline,
      execute: () => api.deleteLoanRepayment(paymentId, currentUser.username),
      offlineMessage: "এই মুছে ফেলার কাজটি শুধু ইন্টারনেট সংযোগ থাকলে করা যাবে।",
    })
      .then((res) => {
        showAlert(res.message, res.status === "ERROR" ? "error" : "success");
        if (res.status === "SUCCESS") {
          if (res.loan) setLoans((prev) => upsertLoans(prev, [res.loan]));
          if (res.transactions?.length)
            setTransactions((prev) => upsertTxns(prev, res.transactions));
          else if (res.loan) loadData();
        }
        setLoading(false);
        return res;
      })
      .catch((err) => {
        showAlert("ত্রুটি: " + err.message, "error");
        setLoading(false);
        throw err;
      });
  };

  const handleAddLoanAddition = (loanId, formData) => {
    setLoading(true);
    const payload = { ...formData, loanId, user: currentUser.username };
    return runOrQueueOffline({
      operation: "addLoanAddition",
      payload,
      metadata: { username: currentUser.username },
      online: isOnline,
      execute: () => api.addLoanAddition(payload),
      offlineMessage: "অফলাইনে লোনের সংযোজন Queue-এ রাখা হয়েছে। ইন্টারনেট ফিরে এলে এটি সিঙ্ক হবে।",
    })
      .then((res) => {
        if (res.status === "QUEUED") {
          showAlert(res.message, "success");
          setLoading(false);
          return res;
        }
        showAlert(res.message, res.status === "ERROR" ? "error" : "success");
        if (res.status === "SUCCESS") {
          if (res.loan) setLoans((prev) => upsertLoans(prev, [res.loan]));
          if (res.transactions?.length)
            setTransactions((prev) => upsertTxns(prev, res.transactions));
        }
        setLoading(false);
        return res;
      })
      .catch((err) => {
        showAlert("ত্রুটি: " + err.message, "error");
        setLoading(false);
        throw err;
      });
  };

  const handleEditLoanAddition = (formData) => {
    setLoading(true);
    const payload = { ...formData, user: currentUser.username };
    return runOrQueueOffline({
      operation: "editLoanAddition",
      payload,
      metadata: { username: currentUser.username },
      online: isOnline,
      execute: () => api.editLoanAddition(payload, currentUser.username),
      offlineMessage: "এই সম্পাদনা শুধু ইন্টারনেট সংযোগ থাকলে করা যাবে।",
    })
      .then((res) => {
        showAlert(res.message, res.status === "ERROR" ? "error" : "success");
        if (res.status === "SUCCESS") {
          if (res.loan) setLoans((prev) => upsertLoans(prev, [res.loan]));
          if (res.transactions?.length)
            setTransactions((prev) => upsertTxns(prev, res.transactions));
          else if (res.loan)
            // The wallet effect row was updated in place (no new transaction is
            // returned), so re-pull transactions/wallets or balance cards stay stale.
            loadData();
        }
        setLoading(false);
        return res;
      })
      .catch((err) => {
        showAlert("ত্রুটি: " + err.message, "error");
        setLoading(false);
        throw err;
      });
  };

  const handleDeleteLoanAddition = (additionId) => {
    setLoading(true);
    const payload = { additionId, user: currentUser.username };
    return runOrQueueOffline({
      operation: "deleteLoanAddition",
      payload,
      metadata: { username: currentUser.username },
      online: isOnline,
      execute: () => api.deleteLoanAddition(additionId, currentUser.username),
      offlineMessage: "এই মুছে ফেলার কাজটি শুধু ইন্টারনেট সংযোগ থাকলে করা যাবে।",
    })
      .then((res) => {
        showAlert(res.message, res.status === "ERROR" ? "error" : "success");
        if (res.status === "SUCCESS") {
          if (res.loan) setLoans((prev) => upsertLoans(prev, [res.loan]));
          if (res.transactions?.length)
            setTransactions((prev) => upsertTxns(prev, res.transactions));
          else if (res.loan)
            // Deleting an addition reverses the wallet effect row in place, so
            // re-pull transactions/wallets to keep balance cards accurate.
            loadData();
        }
        setLoading(false);
        return res;
      })
      .catch((err) => {
        showAlert("ত্রুটি: " + err.message, "error");
        setLoading(false);
        throw err;
      });
  };

  const handleImportBackup = (backup) => {
    setLoading(true);
    api
      .importBackup(backup, currentUser.username)
      .then((res) => {
        showAlert(res.message, res.status === "ERROR" ? "error" : "success");
        // Backup restore rewrites transaction data across multiple wallets at
        // once, so a full reload here is the reliable option, unlike the
        // single-transaction mutations above.
        if (res.status === "SUCCESS") loadData();
        else setLoading(false);
      })
      .catch((err) => {
        showAlert("ত্রুটি: " + err, "error");
        setLoading(false);
      });
  };

  const handleProfileUpdate = (data) => {
    setLoading(true);
    api
      .updateUserProfile({ ...data, username: currentUser.username })
      .then((res) => {
        showAlert(res.message, res.status === "ERROR" ? "error" : "success");
        if (res.status === "SUCCESS") {
          // Changing your own PIN invalidates every session for the account on
          // the server, including this one. Sign out locally right away instead
          // of waiting for the next request to fail.
          if (res.sessionInvalidated) {
            // PIN change: re-wrap the same per-user offline key under the
            // new PIN first, so preserved unsynced work stays readable at
            // the next login. Forced logout then preserves the queue.
            const finish = () => {
              api.logout().catch(() => {});
              forceLogout();
            };
            if (data.currentPin && data.pin) {
              rewrapOfflineCredential(currentUser.username, data.currentPin, data.pin)
                .catch(() => false)
                .finally(finish);
            } else {
              finish();
            }
            return;
          }
          const { currentPin, pin, ...safeData } = data;
          const updatedUser = {
            ...currentUser,
            ...safeData,
            username: res.username || currentUser.username,
          };
          setCurrentUser(updatedUser);
        }
        setLoading(false);
      })
      .catch((err) => {
        // The token was already cleared by api.js for a dead session; the
        // auth-failure listener performs the sign-out.
        if (err && AUTH_FAILURE_CODES.includes(err.code)) return;
        showAlert("ত্রুটি: " + err, "error");
        setLoading(false);
      });
  };

  // Pull-to-refresh
  const pullTouchStart = useCallback((e) => {
    if (window.scrollY === 0)
      e.currentTarget.dataset.startY = e.touches[0].clientY;
  }, []);

  const pullTouchMove = useCallback(
    (e) => {
      const startY = parseFloat(e.currentTarget.dataset.startY);
      if (!startY) return;
      const diff = e.touches[0].clientY - startY;
      if (diff > 80 && !loading && !pullRefreshing) {
        setPullRefreshing(true);
        loadData();
        e.currentTarget.dataset.startY = "";
      }
    },
    [loading, pullRefreshing, loadData],
  );

  const pullTouchEnd = useCallback(() => {
    setTimeout(() => setPullRefreshing(false), 1000);
  }, []);

  // Android hardware Back button. The app has no URL router - every screen is
  // a value of `activeTab` - so Back walks that tab history backwards and only
  // lets the press fall through to the app root (where it minimizes) once the
  // user is actually on Home. Reads the latest state through refs, so the
  // native listener is registered exactly once and never goes stale.
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const canRef = useRef(can);
  canRef.current = can;

  const handleSystemBack = useCallback(() => {
    const tab = activeTabRef.current;
    if (tab === "home") return false;
    if (tab.indexOf("edit-") === 0) {
      setActiveTab(
        canRef.current("VIEW_TRANSACTIONS") ? "transactions" : "home",
      );
      return true;
    }
    if (tab === "loan-add") {
      setActiveTab("loans");
      return true;
    }
    if (tab.indexOf("loan-details-") === 0) {
      setActiveTab("loans");
      return true;
    }
    if (tab.indexOf("loan-edit-") === 0) {
      setActiveTab("loan-details-" + tab.slice("loan-edit-".length));
      return true;
    }
    if (tab.indexOf("loan-") === 0) {
      setActiveTab("loans");
      return true;
    }
    if (tab.indexOf("savings-details-") === 0) {
      setActiveTab("savings");
      return true;
    }
    if (tab === "savings-add") {
      setActiveTab("savings");
      return true;
    }
    if (tab.indexOf("shop-ledger-report-") === 0) {
      const shopId = tab.slice("shop-ledger-report-".length).split("|")[0];
      setActiveTab("shop-ledger-details-" + shopId);
      return true;
    }
    if (tab.indexOf("shop-ledger-details-") === 0) {
      setActiveTab("shop-ledger");
      return true;
    }
    if (tab === "backup") {
      setActiveTab("profile");
      return true;
    }
    // Every other top-level tab returns to Home.
    setActiveTab("home");
    return true;
  }, []);

  useEffect(() => {
    const onPop = () => { handleSystemBack(); };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [handleSystemBack]);

  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-[var(--ah-header-2)] flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <Suspense fallback={<PageFallback />}>
        <LoginScreen
          onReady={markLoginReady}
          onLogin={async (user, token, password) => {
            sessionEpoch.current += 1;
            resetUiState();
            session.save(token);
            hydratedUserRef.current = "";
            if (user?.username && password) {
              // A storage/crypto failure here must never block an otherwise
              // valid server login: the user just loses offline login until the
              // next successful online sign-in, which is far better than being
              // unable to enter the app at all.
              try {
                // The device key must exist before the first encrypted write: the
                // credential record itself is stored in a sensitive store.
                await ensureOfflineCryptoKey();
                // Load the legacy password-derived fallback key BEFORE the
                // credential is refreshed below. storeOfflineCredential rotates
                // the salt and wrapped key, so refreshing first would make records
                // written by an older build unreadable forever.
                await initializeOfflineCrypto(user.username, password);
                // An offline login already validated the existing encrypted
                // credential. Re-storing it would silently extend the maximum
                // seven-day offline window, so only a real online login refreshes
                // the credential/session snapshot.
                if (token !== "offline-local-auth") {
                  const expiresAt = Date.now() + (7 * 24 * 60 * 60 * 1000);
                  const snapshot = {
                    username: user.username,
                    role: user.role || "USER",
                    permissions: Array.isArray(user.permissions) ? user.permissions.slice() : [],
                    walletAccess: Array.isArray(user.walletAccess) ? user.walletAccess.slice() : [],
                    fullName: user.fullName || user.username,
                  };
                  await storeOfflineCredential(user.username, password, expiresAt);
                  await storeOfflineSessionSnapshot(user.username, password, snapshot, expiresAt);
                  // One-way, non-destructive migration of legacy records to the
                  // non-extractable device key. Runs after the fallback key is
                  // loaded and never deletes a record it cannot decrypt.
                  await migrateOfflineStoresToDeviceKey(user.username);
                }
              } catch {
                // Offline credential refresh is best-effort.
              }
            }
            setCurrentUser(user);
            // Namespace the encrypted read cache to this user before any view
            // starts fetching its data.
            setApiCacheUser(user?.username || "");
            if (user?.username) void pruneApiCache(user.username);
            // Currency registry for dropdowns and money formatting. Fire-and-forget
            // for the same reason as the session-restore path above.
            if (user?.username) loadCurrencies(user.username);
          }}
        />
      </Suspense>
    );
  }

  return (
    <div className="mobile-container flex flex-col min-h-screen border-x border-[var(--ah-border)] transition-colors">
      {/* Header */}
      <header
        className="app-header sticky top-0 z-30 px-4 pb-4 flex items-center justify-between"
        style={{
          background:
            "linear-gradient(135deg, var(--ah-header) 0%, var(--ah-header-2) 100%)",
          boxShadow: "var(--ah-shadow)",
        }}
      >
        <button
          onClick={() => setActiveTab("home")}
          className="flex items-center gap-2.5 min-w-0 text-left"
        >
          <span
            className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
            style={{
              background: "rgba(255,255,255,.14)",
              color: "var(--ah-header-text)",
              border: "1px solid rgba(255,255,255,.16)",
            }}
          >
            <Icon name="wallet" />
          </span>
          <span className="min-w-0">
            <span
              className="block text-[17px] font-bold leading-tight truncate"
              style={{ color: "var(--ah-header-text)" }}
            >
              মাই হিসাব
            </span>
            <span
              className="block text-[12px] leading-tight truncate"
              style={{ color: "var(--ah-header-text-2)" }}
            >
              মাই পার্সোনাল হিসাব
            </span>
          </span>
        </button>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() =>
              setThemeMode((m) => {
                const next = THEME_MODES[(THEME_MODES.indexOf(m) + 1) % THEME_MODES.length];
                return next;
              })
            }
            aria-label="থিম পরিবর্তন"
            title={
              themeMode === "system"
                ? "সিস্টেম থিম"
                : themeMode === "light"
                  ? "লাইট থিম"
                  : "ডার্ক থিম"
            }
            className="w-9 h-9 rounded-xl flex items-center justify-center"
            style={{
              background: "rgba(255,255,255,.12)",
              color: "var(--ah-header-text)",
              border: "1px solid rgba(255,255,255,.14)",
            }}
          >
            <Icon name={themeMode === "system" ? "contrast" : resolvedTheme === "dark" ? "moon" : "sun"} />
          </button>

          <button
            onClick={() => setActiveTab("profile")}
            className="flex items-center gap-2 pl-1 pr-3 py-1 rounded-full"
            style={{
              background: "rgba(255,255,255,.12)",
              border: "1px solid rgba(255,255,255,.14)",
            }}
          >
            <span
              className="w-7 h-7 rounded-full flex items-center justify-center text-[13px] font-bold"
              style={{ background: "var(--ah-brand)", color: "#fff" }}
            >
              {String(currentUser.fullName || currentUser.username || "U")
                .charAt(0)
                .toUpperCase()}
            </span>
            <span
              className="text-[13px] font-semibold max-w-[90px] truncate"
              style={{ color: "var(--ah-header-text)" }}
            >
              {currentUser.fullName || currentUser.username}
            </span>
          </button>
        </div>
      </header>

      {currentUser.pinChangeRequired && (
        <button
          type="button"
          onClick={() => setActiveTab("profile")}
          className="px-3 py-2 text-left text-[13px] font-medium"
          style={{ background: "var(--ah-warning-soft, #fef3c7)", color: "var(--ah-warning, #92400e)" }}
        >
          Your PIN is shorter than the new 6-character minimum. Tap here to change it in your profile.
        </button>
      )}

      <SyncStatusBar
        online={isOnline}
        syncing={syncRunning}
        summary={syncSummary}
        lastSyncAt={lastSyncAt}
        onSync={handleManualSync}
        offlineSession={isOfflineSession()}
      />

      <div
        className="px-3 py-2 flex justify-between items-center"
        style={{
          background: "var(--ah-surface)",
          borderBottom: "1px solid var(--ah-border)",
        }}
      >
        <span className="text-[13px] text-ink-2 font-medium">
          {new Date().toLocaleDateString("bn-BD", {
            year: "numeric",
            month: "long",
            day: "numeric",
            weekday: "long",
          })}
        </span>
        <span
          className="badge"
          style={{
            background: "var(--ah-brand-soft)",
            color: "var(--ah-brand-strong)",
          }}
        >
          <Icon name="shield-half" />
          {currentUser.role}
        </span>
      </div>

      {loading && (
        <div className="w-full h-1 overflow-hidden" style={{ background: "var(--ah-brand-soft)" }}>
          <div
            className="h-full w-full animate-pulse"
            style={{ background: "var(--ah-brand)" }}
          />
        </div>
      )}

      {dataRefreshing && (
        <div className="flex w-full items-center justify-center gap-2 px-3 py-1.5 text-center text-[16px] font-semibold text-[var(--ah-brand)]" role="status">
          <Icon name="refresh-cw" className="animate-spin text-[16px]" /> আপডেট হচ্ছে…
        </div>
      )}
      <main
        className="flex-1 p-3 md:p-6 overflow-y-auto custom-scrollbar"
        onTouchStart={pullTouchStart}
        onTouchMove={pullTouchMove}
        onTouchEnd={pullTouchEnd}
      >
        {pullRefreshing && (
          <div className="text-center py-2 text-xs text-[var(--ah-success)]">
            <Icon name="refresh-cw" className="me-1 animate-spin" />{" "}
            রিফ্রেশ হচ্ছে...
          </div>
        )}
        {loading && wallets.length === 0 ? (
          <div className="space-y-3" aria-label="লোড হচ্ছে">
            {[0, 1, 2].map((i) => (
              <div key={i} className="card p-4 animate-pulse">
                <div className="h-4 w-1/3 rounded" style={{ background: "var(--ah-surface-3)" }} />
                <div className="h-8 w-1/2 rounded mt-3" style={{ background: "var(--ah-surface-3)" }} />
                <div className="h-3 w-2/3 rounded mt-3" style={{ background: "var(--ah-surface-3)" }} />
              </div>
            ))}
          </div>
        ) : (
        <ErrorBoundary>
          <Suspense fallback={<PageFallback />}>
            {activeTab === "home" && can("VIEW_DASHBOARD") && (
              <DashboardView
                wallets={wallets}
                walletSummaries={walletSummaries}
                setActiveTab={setActiveTab}
                setFilterWallet={setFilterWallet}
                can={can}
              />
            )}

            {can("VIEW_TRANSACTIONS") && activeTab === "transactions" && (
              <TransactionsView
                transactions={transactions}
                transactionBalances={transactionBalances}
                wallets={wallets}
                onDelete={handleDeleteTxn}
                onEdit={(txn) => setActiveTab("edit-" + txn.ID)}
                canEdit={can("MANAGE_TRANSACTIONS")}
                canDelete={can("MANAGE_TRANSACTIONS")}
                searchTerm={searchTerm}
                setSearchTerm={setSearchTerm}
                filterType={filterType}
                setFilterType={setFilterType}
                filterWallet={filterWallet}
                setFilterWallet={setFilterWallet}
                filterUser={filterUser}
                setFilterUser={setFilterUser}
                filterAccount={filterAccount}
                setFilterAccount={setFilterAccount}
                canViewUsers={canManageUsers}
                users={usersList}
                transactionsMeta={transactionsMeta}
                onLoadOlder={loadOlderTransactions}
                loadingOlder={loadingOlder}
              />
            )}

            {activeTab.indexOf("edit-") === 0 &&
              can("MANAGE_TRANSACTIONS") &&
              (() => {
                const editTxn = transactions.find(
                  (t) => String(t.ID) === activeTab.slice(5),
                );
                const postEdit = () =>
                  setActiveTab(
                    can("VIEW_TRANSACTIONS") ? "transactions" : "home",
                  );
                if (!editTxn)
                  return (
                    <EditTransactionForm
                      transaction={null}
                      onSave={handleUpdateTransaction}
                      onCancel={postEdit}
                    />
                  );
                if (
                  editTxn.Type === "Transfer Out" ||
                  editTxn.Type === "Transfer In"
                ) {
                  return (
                    <EditTransferForm
                      key={editTxn.ID}
                      transaction={editTxn}
                      currentUser={currentUser}
                      onSave={handleUpdateTransaction}
                      onCancel={postEdit}
                    />
                  );
                }
                return (
                  <EditTransactionForm
                    key={editTxn.ID}
                    transaction={editTxn}
                    onSave={handleUpdateTransaction}
                    onCancel={postEdit}
                  />
                );
              })()}

            {activeTab.indexOf("edit-") === 0 &&
              !can("MANAGE_TRANSACTIONS") && (
                <div className="text-center py-16 px-4">
                  <Icon name="lock" className="text-3xl text-ink-3 dark:text-ink-2 mb-3" />
                  <div className="text-sm font-semibold text-ink-2">
                    লেনদেন এডিট করার অনুমতি নেই
                  </div>
                  <button
                    onClick={() => setActiveTab("transactions")}
                    className="mt-3 bg-[var(--ah-header)] text-white text-xs font-semibold px-4 py-2 rounded-xl"
                  >
                    লেনদেনে ফিরে যান
                  </button>
                </div>
              )}

            {canLoan && activeTab === "loans" && (
              <LoanDashboardView
                loans={loans}
                currentUser={currentUser}
                users={usersList}
                can={can}
                onLoansChange={setLoans}
                onAdd={() => setActiveTab("loan-add")}
                onSelect={(loanId) => setActiveTab("loan-details-" + loanId)}
              />
            )}

            {canAddLoan && activeTab === "loan-add" && (
              <LoanForm
                can={can}
                wallets={wallets}
                loans={loans}
                currentUser={currentUser}
                onSave={handleSaveLoan}
                onAddToLoan={handleAddLoanAddition}
                onCheckActive={handleCheckActiveLoans}
                onCancel={() => setActiveTab("loans")}
                onDone={() => setActiveTab("loans")}
                onGoHome={() => setActiveTab("home")}
                onShow={(l) => {
                  if (l?.id) setActiveTab("loan-details-" + l.id);
                }}
              />
            )}

            {canLoan &&
              activeTab.indexOf("loan-details-") === 0 &&
              (() => {
                const loanId = activeTab.slice("loan-details-".length);
                const found = loans.find(
                  (l) => String(l.id) === String(loanId),
                );
                return (
                  <LoanDetailsView
                    key={"details-" + loanId}
                    loan={found || { id: loanId }}
                    wallets={wallets}
                    currentUser={currentUser}
                    can={can}
                    showAlert={showAlert}
                    onBack={() => setActiveTab("loans")}
                    onGoHome={() => setActiveTab("home")}
                    onEdit={() => setActiveTab("loan-edit-" + loanId)}
                    onRepayment={handleLoanRepayment}
                    onAddAddition={handleAddLoanAddition}
                    onEditAddition={handleEditLoanAddition}
                    onDeleteAddition={handleDeleteLoanAddition}
                    onEditRepayment={handleEditLoanRepayment}
                    onDeleteRepayment={handleDeleteLoanRepayment}
                    onCancelLoan={handleCancelLoan}
                  />
                );
              })()}

            {canEditLoan &&
              activeTab.indexOf("loan-edit-") === 0 &&
              (() => {
                const loanId = activeTab.slice("loan-edit-".length);
                const found = loans.find(
                  (l) => String(l.id) === String(loanId),
                );
                if (!found) {
                  return (
                    <div className="bg-[var(--ah-surface)] rounded-2xl border border-[var(--ah-border)] p-4 text-center">
                      <div className="text-sm text-ink-3 py-4">
                        লোন পাওয়া যায়নি।
                      </div>
                      <button
                        onClick={() => setActiveTab("loans")}
                        className="w-full bg-[var(--ah-brand)] text-white font-bold py-2.5 rounded-xl text-xs"
                      >
                        লিষ্টে ফিরে যান
                      </button>
                    </div>
                  );
                }
                return (
                  <LoanForm
                    key={"edit-" + found.id}
                    loan={found}
                    wallets={wallets}
                    loans={loans}
                    currentUser={currentUser}
                    onSave={handleUpdateLoan}
                    onCancel={() => setActiveTab("loan-details-" + loanId)}
                    onDone={() => setActiveTab("loan-details-" + loanId)}
                    onGoHome={() => setActiveTab("home")}
                    onShow={(l) => {
                      if (l?.id) setActiveTab("loan-details-" + l.id);
                    }}
                  />
                );
              })()}

            {canLoan &&
              activeTab.indexOf("loan-") === 0 &&
              activeTab !== "loans" &&
              activeTab !== "loan-add" &&
              activeTab.indexOf("loan-details-") !== 0 &&
              activeTab.indexOf("loan-edit-") !== 0 && (
                <div className="text-center py-16 px-4">
                  <Icon name="hand-coins" className="text-3xl text-ink-3 dark:text-ink-2 mb-3" />
                  <div className="text-sm font-semibold text-ink-2">
                    হাওলাত বিভাগ
                  </div>
                  <button
                    onClick={() => setActiveTab("loans")}
                    className="mt-3 bg-[var(--ah-header)] text-white text-xs font-semibold px-4 py-2 rounded-xl"
                  >
                    হাওলাত লিষ্ট
                  </button>
                </div>
              )}

            {canSavings && activeTab === "savings" && (
              <SavingsDashboardView
                currentUser={currentUser}
                users={usersList}
                canCreate={canCreateSavings}
                onAdd={() => setActiveTab("savings-add")}
                onOpenDetails={(planId) =>
                  setActiveTab("savings-details-" + planId)
                }
              />
            )}

            {canSavings && activeTab === "savings-add" && (
              <SavingsForm
                can={can}
                wallets={wallets}
                currentUser={currentUser}
                onSave={handleCreateSavingsPlan}
                onCancel={() => setActiveTab("savings")}
                onDone={() => setActiveTab("savings")}
                onGoHome={() => setActiveTab("home")}
                onShow={(p) => {
                  if (p?.PlanID) setActiveTab("savings-details-" + p.PlanID);
                  else setActiveTab("savings");
                }}
              />
            )}

            {canSavings &&
              activeTab.indexOf("savings-details-") === 0 &&
              (() => {
                const planId = activeTab.slice("savings-details-".length);
                return (
                  <SavingsDetailsView
                    key={"savings-details-" + planId}
                    planId={planId}
                    currentUser={currentUser}
                    wallets={wallets}
                    can={can}
                    showAlert={showAlert}
                    onRefresh={loadData}
                    onBack={() => setActiveTab("savings")}
                    online={isOnline}
                  />
                );
              })()}

            {can("VIEW_REPORTS") && activeTab === "reports" && (
              <ReportsView
                wallets={wallets}
                currentUser={currentUser}
                users={usersList}
                showAlert={showAlert}
              />
            )}

            {canShopLedger && activeTab === "shop-ledger" && (
              <ShopCreditLedgerDashboardView
                wallets={wallets}
                can={can}
                showAlert={showAlert}
                currentUser={currentUser}
                online={isOnline}
                onOpenShop={(shopId, tab, action) => {
                  const suffix = [
                    tab && tab !== "markets" ? tab : "",
                    action || "",
                  ].filter(Boolean).join("|");
                  setActiveTab(
                    "shop-ledger-details-" + shopId + (suffix ? "|" + suffix : ""),
                  );
                }}
              />
            )}

            {canShopLedger &&
              activeTab.indexOf("shop-ledger-details-") === 0 &&
              (() => {
                const [shopId, initialTab, initialAction] = activeTab
                  .slice("shop-ledger-details-".length)
                  .split("|");
                return (
                  <ShopLedgerDetailsView
                    key={"shop-ledger-details-" + shopId}
                    shopId={shopId}
                    can={can}
                    showAlert={showAlert}
                    users={usersList}
                    currentUser={currentUser}
                    online={isOnline}
                    initialTab={initialTab || "markets"}
                    initialAction={initialAction || ""}
                    onBack={() => setActiveTab("shop-ledger")}
                    onOpenReport={() =>
                      setActiveTab("shop-ledger-report-" + shopId)
                    }
                  />
                );
              })()}

            {canShopLedger &&
              can("VIEW_SHOP_REPORTS") &&
              activeTab.indexOf("shop-ledger-report-") === 0 &&
              (() => {
                const shopId = activeTab
                  .slice("shop-ledger-report-".length)
                  .split("|")[0];
                return (
                  <ShopLedgerReportView
                    key={"shop-ledger-report-" + shopId}
                    shopId={shopId}
                    can={can}
                    showAlert={showAlert}
                    onBack={() =>
                      setActiveTab("shop-ledger-details-" + shopId)
                    }
                  />
                );
              })()}

            {canManageUsers && activeTab === "users" && (
              <UserManagementView
                users={usersList}
                wallets={wallets}
                onRefresh={loadData}
                showAlert={showAlert}
                currentUser={currentUser}
                onUserAction={handleUserAction}
                can={can}
              />
            )}

            {canManageWallets && activeTab === "wallets" && (
              <WalletManagementView
                currentUser={currentUser}
                can={can}
                showAlert={showAlert}
                walletSummaries={walletSummaries}
                users={usersList}
                onRefresh={loadData}
              />
            )}

            {can("VIEW_AUDIT_LOG") && activeTab === "auditlog" && (
              <AuditLogView
                currentUser={currentUser}
                onCancel={() => setActiveTab("home")}
              />
            )}

            {canManageSettings && activeTab === "settings" && (
              <SettingsView
                showAlert={showAlert}
                currentUser={currentUser}
                can={can}
                wallets={wallets}
              />
            )}

            {can("BACKUP_RESTORE") && activeTab === "backup" && (
              <BackupRestoreView
                currentUser={currentUser}
                showAlert={showAlert}
                onImport={handleImportBackup}
                can={can}
                onCancel={() => setActiveTab("profile")}
              />
            )}

            {activeTab === "profile" && (
              <UserProfileView
                currentUser={currentUser}
                transactions={transactions}
                transactionBalances={transactionBalances}
                wallets={wallets}
                darkMode={resolvedTheme === "dark"}
                onSetDark={(v) => setThemeMode(v ? "dark" : "light")}
                themeMode={themeMode}
                onSetTheme={setThemeMode}
                can={can}
                onSave={handleProfileUpdate}
                onCancel={() => setActiveTab("home")}
                onEditTxn={(txn) => setActiveTab("edit-" + txn.ID)}
                onDeleteTxn={handleDeleteTxn}
                onLogout={handleLogout}
                setActiveTab={setActiveTab}
              />
            )}

            {activeTab === "home" && !can("VIEW_DASHBOARD") && (
              <div className="text-center py-16 px-4">
                <Icon name="lock" className="text-3xl text-ink-3 dark:text-ink-2 mb-3" />
                <div className="text-sm font-semibold text-ink-2">
                  ড্যাশবোর্ড দেখার অনুমতি নেই
                </div>
                <div className="text-xs text-ink-3 mt-1">
                  নিচের মেনু থেকে আপনার অনুমোদিত পেজ ব্যবহার করুন।
                </div>
              </div>
            )}

            {!currentUser.permissions?.length && activeTab === "home" && (
              <div className="text-center py-16 px-4">
                <Icon name="lock" className="text-3xl text-ink-3 dark:text-ink-2 mb-3" />
                <div className="text-sm font-semibold text-ink-2">
                  এখনো কোনো অনুমতি দেওয়া হয়নি
                </div>
                <div className="text-xs text-ink-3 mt-1">
                  আপনার অ্যাকাউন্টে কোনো Permission সেট করা নেই। Admin এর সাথে
                  যোগাযোগ করুন।
                </div>
              </div>
            )}
          </Suspense>
        </ErrorBoundary>
        )}
      </main>

      {activeTab === "home" && (can("ADD_INCOME") || can("ADD_EXPENSE")) && (
        <div className="fixed bottom-[calc(84px+env(safe-area-inset-bottom,0px))] left-0 right-0 max-w-[480px] md:max-w-[1000px] mx-auto px-4 flex flex-col items-end gap-2.5 z-40 pointer-events-none">
          {can("ADD_INCOME") && (
            <button
              onClick={() => setFormModal("income")}
              aria-label="Income"
              title="Income (আয়)"
              className="fab fab-income pointer-events-auto"
            >
              <Icon name="plus" className="text-lg" />
            </button>
          )}
          {can("ADD_EXPENSE") && (
            <button
              onClick={() => setFormModal("expense")}
              aria-label="Expense"
              title="Expense (খরচ)"
              className="fab fab-expense pointer-events-auto"
            >
              <Icon name="minus" className="text-lg" />
            </button>
          )}
        </div>
      )}

      {/* Income / Expense / Transfer popups */}
      <Suspense fallback={null}>
        {can("ADD_INCOME") && formModal === "income" && (
          <Popup open title="Income (আয় যোগ করুন)" onClose={closeForm} maxWidth="max-w-md">
            <TransactionEntryForm
              embedded
              variant="income"
              wallets={wallets}
              categories={categories}
              categoriesLoading={categoriesLoading}
              onSave={handleModalSave}
              onCancel={closeForm}
            />
          </Popup>
        )}
        {can("ADD_EXPENSE") && formModal === "expense" && (
          <Popup open title="Expense (খরচ যোগ করুন)" onClose={closeForm} maxWidth="max-w-md">
            <TransactionEntryForm
              embedded
              variant="expense"
              wallets={wallets}
              categories={categories}
              categoriesLoading={categoriesLoading}
              onSave={handleModalSave}
              onCancel={closeForm}
            />
          </Popup>
        )}
        {(can("TRANSFER_MONEY") || can("BANK_OPERATIONS")) && formModal === "transfer" && (
          <Popup open title="Transfer (ট্রান্সফার)" onClose={closeForm} maxWidth="max-w-md">
            <MoveMoneyForm
              embedded
              wallets={wallets}
              currentUser={currentUser}
              can={can}
              onSave={handleModalSave}
              onCancel={closeForm}
            />
          </Popup>
        )}
      </Suspense>

      {/* Unsynced-work logout dialog: pending financial changes are never
          deleted silently — sync, keep encrypted for next login, or discard
          explicitly. */}
      {logoutPrompt && (
        <Popup
          open
          title="অসিঙ্ক পরিবর্তন আছে"
          onClose={() => { if (!logoutBusy) setLogoutPrompt(null); }}
          maxWidth="max-w-md"
        >
          <div className="space-y-3">
            <p className="text-[15px] leading-relaxed text-ink-2">
              সার্ভারে এখনো পাঠানো হয়নি এমন{" "}
              <strong className="text-ink">
                {logoutPrompt.pending + logoutPrompt.failed}টি পরিবর্তন
              </strong>{" "}
              এই ডিভাইসে আছে
              {logoutPrompt.failed > 0
                ? ` (অপেক্ষমাণ ${logoutPrompt.pending}টি, ব্যর্থ ${logoutPrompt.failed}টি)`
                : ""}
              । লগআউটের আগে কী করবেন?
            </p>
            <button
              type="button"
              className="btn btn-primary btn-block !py-3"
              disabled={logoutBusy || !isOnline}
              onClick={handleLogoutSyncNow}
            >
              {logoutBusy ? "সিঙ্ক হচ্ছে…" : isOnline ? "এখনই সিঙ্ক করে লগআউট" : "ইন্টারনেট নেই — সিঙ্ক করা যাচ্ছে না"}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-block !py-3"
              disabled={logoutBusy}
              onClick={() => finishLogout()}
            >
              ডিভাইসে এনক্রিপ্ট করে রেখে লগআউট
            </button>
            <p className="text-[13px] leading-relaxed text-ink-3">
              রেখে লগআউট করলে পরিবর্তনগুলো আপনার PIN দিয়ে এনক্রিপ্ট করা থাকবে।
              পরের বার আপনি লগইন করলেই সেগুলো সিঙ্ক হবে; অন্য ব্যবহারকারী দেখতে
              বা পাঠাতে পারবেন না।
            </p>
            <button
              type="button"
              className="btn btn-danger btn-block !py-3"
              disabled={logoutBusy}
              onClick={handleLogoutDiscard}
            >
              পরিবর্তন মুছে ফেলে লগআউট
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-block !py-3"
              disabled={logoutBusy}
              onClick={() => setLogoutPrompt(null)}
            >
              বাতিল — লগইন থাকুন
            </button>
          </div>
        </Popup>
      )}

      {/* Bottom Nav */}
      <nav
        className="app-bottom-nav fixed bottom-0 left-0 right-0 max-w-[480px] md:max-w-[1000px] mx-auto flex items-stretch pt-2 z-40 overflow-x-auto"
        style={{
          background: "var(--ah-nav)",
          borderTop: "1px solid var(--ah-nav-border)",
          boxShadow: "0 -6px 22px -14px rgba(12,26,20,.35)",
        }}
      >
        <NavItem
          icon="house"
          label="Home"
          active={activeTab === "home"}
          onClick={() => setActiveTab("home")}
        />
        {can("VIEW_TRANSACTIONS") && (
          <NavItem
            icon="list-checks"
            label="Txn"
            active={
              activeTab === "transactions" || activeTab.indexOf("edit-") === 0
            }
            onClick={() => setActiveTab("transactions")}
          />
        )}
        {(can("TRANSFER_MONEY") || can("BANK_OPERATIONS")) && (
          <NavItem
            icon="arrow-left-right"
            label="Transfer"
            active={formModal === "transfer"}
            onClick={() => setFormModal("transfer")}
          />
        )}
        {canLoan && (
          <NavItem
            icon="hand-coins"
            label="Loan"
            active={activeTab === "loans"}
            onClick={() => setActiveTab("loans")}
          />
        )}
        {canSavings && (
          <NavItem
            icon="piggy-bank"
            label="Savings"
            active={
              activeTab === "savings" || activeTab.indexOf("savings-details-") === 0
            }
            onClick={() => setActiveTab("savings")}
          />
        )}
        {canShopLedger && (
          <NavItem
            icon="store"
            label="বাকির খাতা"
            active={activeTab.indexOf("shop-ledger") === 0}
            onClick={() => setActiveTab("shop-ledger")}
          />
        )}
        {can("VIEW_REPORTS") && (
          <NavItem
            icon="chart-pie"
            label="Reports"
            active={activeTab === "reports"}
            onClick={() => setActiveTab("reports")}
          />
        )}
        {(canManageUsers || canManageWallets || canManageSettings || can("VIEW_AUDIT_LOG") || can("BACKUP_RESTORE")) && (
          <NavItem
            icon="sliders-horizontal"
            label="আরও"
            active={["users", "wallets", "settings", "auditlog", "backup"].includes(activeTab)}
            onClick={() => setMoreOpen(true)}
          />
        )}
      </nav>

      {/* Admin/management pages reachable without VIEW_DASHBOARD (they were
          Dashboard-shortcut-only before). Each entry keeps its own gate. */}
      <Popup open={moreOpen} title="আরও" onClose={() => setMoreOpen(false)} maxWidth="max-w-sm">
        <div className="space-y-2">
          {canManageUsers && (
            <button type="button" className="btn btn-secondary btn-block" onClick={() => { setMoreOpen(false); setActiveTab("users"); }}>
              <Icon name="users" /> ইউজার ম্যানেজমেন্ট
            </button>
          )}
          {canManageWallets && (
            <button type="button" className="btn btn-secondary btn-block" onClick={() => { setMoreOpen(false); setActiveTab("wallets"); }}>
              <Icon name="vault" /> Wallet ম্যানেজমেন্ট
            </button>
          )}
          {canManageSettings && (
            <button type="button" className="btn btn-secondary btn-block" onClick={() => { setMoreOpen(false); setActiveTab("settings"); }}>
              <Icon name="settings" /> সেটিংস
            </button>
          )}
          {can("VIEW_AUDIT_LOG") && (
            <button type="button" className="btn btn-secondary btn-block" onClick={() => { setMoreOpen(false); setActiveTab("auditlog"); }}>
              <Icon name="history" /> Audit Log
            </button>
          )}
          {can("BACKUP_RESTORE") && (
            <button type="button" className="btn btn-secondary btn-block" onClick={() => { setMoreOpen(false); setActiveTab("backup"); }}>
              <Icon name="cloud-download" /> Backup &amp; Restore
            </button>
          )}
        </div>
      </Popup>
    </div>
  );
}

// One bottom-navigation entry. The active item is marked with a brand pill
// behind the icon, so the current section is obvious at a glance.
function NavItem({ icon, label, active, onClick }) {
  return (
    <button
      onClick={onClick}
      className="flex flex-1 basis-0 min-w-0 flex-col items-center gap-1 px-0.5"
      style={{ color: active ? "var(--ah-brand)" : "var(--ah-text-3)" }}
    >
      <span
        className="flex items-center justify-center rounded-full transition-all"
        style={{
          width: active ? "2.9rem" : "2.25rem",
          height: "1.95rem",
          fontSize: active ? "20px" : "17px",
          background: active ? "var(--ah-brand)" : "transparent",
          color: active ? "var(--ah-brand-contrast)" : undefined,
          boxShadow: active ? "var(--ah-shadow-sm)" : "none",
        }}
      >
        <Icon name={icon} />
      </span>
      <span className="text-[12px] font-semibold leading-none max-w-full truncate">{label}</span>
    </button>
  );
}
