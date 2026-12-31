// Pure helpers that turn an offline transaction form payload into the exact row
// shape the backend returns (UPPER-CASE fields, numeric Amount, pair IDs). The
// optimistic rows are replaced in place by the server rows after a successful
// sync because both sides use the same clientId-derived IDs.
const PAIR_SUFFIX_RE = /_(OUT|IN|1|2)$/;

function text(value) {
  if (value === undefined || value === null) return "";
  return String(value);
}

function amount(value) {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : value;
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

// The business date plus the local wall-clock time it was entered. Kept on the
// row so a transaction entered on 10 October still reads as 10 October when it
// reaches the server a week later, and so the exact entry time is visible.
export function formatTransactionDateTime(dateValue, instant = new Date()) {
  const when = instant instanceof Date && !Number.isNaN(instant.getTime()) ? instant : new Date();
  const date = text(dateValue) || when.toISOString().slice(0, 10);
  return `${date} ${pad2(when.getHours())}:${pad2(when.getMinutes())}`;
}

// Minutes east of UTC (UTC+6 -> 360). The sign matches the "offset" wording of
// the sync spec, not JavaScript's inverted getTimezoneOffset().
function timezoneOffsetMinutes(instant) {
  return -instant.getTimezoneOffset();
}

// Timestamp/state fields every optimistic row carries. They let the list show
// "pending sync" instead of pretending the row is server-confirmed, and keep
// the local creation instant separate from the business date.
function localSyncFields(options = {}, dateValue) {
  const rawCreated = options.createdLocallyAt ? new Date(options.createdLocallyAt) : new Date();
  const created = Number.isNaN(rawCreated.getTime()) ? new Date() : rawCreated;
  const offset = Number(options.timezoneOffset);
  return {
    ClientID: text(options.id || options.clientId || options.requestId),
    TransactionDateTime:
      text(options.transactionDateTime) || formatTransactionDateTime(dateValue, created),
    CreatedLocallyAt: created.toISOString(),
    TimezoneOffset: Number.isFinite(offset) ? offset : timezoneOffsetMinutes(created),
    SyncStatus: text(options.syncStatus) || "Pending",
    SyncedAt: "",
    ServerReceivedAt: "",
  };
}

function walletFor(wallets, walletId) {
  return (wallets || []).find((wallet) => String(wallet?.WalletID) === String(walletId)) || null;
}

function accountName(accounts, walletId, accountId) {
  if (!accountId) return "";
  const match = (accounts || []).find(
    (account) =>
      String(account?.AccountID) === String(accountId) &&
      String(account?.WalletID) === String(walletId),
  );
  return match?.Name || String(accountId);
}

function baseRow(payload, options, walletId) {
  const wallet = walletFor(options.wallets, walletId);
  const date = text(payload.date) || new Date().toISOString().slice(0, 10);
  return {
    Date: date,
    ...localSyncFields(options, date),
    Currency: text(payload.currency) || text(wallet?.Currency),
    User: text(payload.user) || text(options.username),
    WalletID: walletId,
    WalletName: text(wallet?.WalletName) || text(walletId),
    Note: text(payload.note),
    Timestamp: text(payload.timestamp) || new Date().toISOString(),
    Offline: options.offline !== false,
  };
}

// Builds one or two optimistic rows for an offline add. Supported types mirror
// backend/Transactions.gs: Income/Expense (one row), Transfer (_OUT/_IN) and
// Bank Operation/Bank Deposit/Bank Withdraw (_1/_2).
export function buildOptimisticTransactions(payload, options = {}) {
  if (!payload || typeof payload !== "object") return [];
  const type = text(payload.type);
  const clientId = text(options.id || payload.clientId || payload.requestId || payload.id);
  if (!clientId) return [];

  if (type === "Transfer") {
    const fromWalletId = text(payload.fromWalletId || payload.walletId);
    const toWalletId = text(payload.toWalletId || fromWalletId);
    const fromWallet = walletFor(options.wallets, fromWalletId);
    const toWallet = walletFor(options.wallets, toWalletId);
    const fromDescription =
      text(payload.description) || `Transfer to ${text(toWallet?.WalletName || toWalletId)}`;
    const inDescription =
      text(payload.description) || `Transfer from ${text(fromWallet?.WalletName || fromWalletId)}`;
    const dateStr = text(payload.date) || new Date().toISOString().slice(0, 10);
    const common = {
      Date: dateStr,
      ...localSyncFields(options, dateStr),
      User: text(payload.user) || text(options.username),
      Note: text(payload.note),
      Timestamp: text(payload.timestamp) || new Date().toISOString(),
      SourceCategory: "Transfer",
      Offline: options.offline !== false,
    };
    return [
      {
        ...common,
        ID: `${clientId}_OUT`,
        Type: "Transfer Out",
        WalletID: fromWalletId,
        WalletName: text(fromWallet?.WalletName || fromWalletId),
        Account: text(payload.fromAccount),
        Amount: amount(payload.fromAmount),
        Currency: text(payload.fromCurrency) || text(fromWallet?.Currency),
        WhereVendor: text(toWallet?.WalletName || toWalletId),
        Description: fromDescription,
      },
      {
        ...common,
        ID: `${clientId}_IN`,
        Type: "Transfer In",
        WalletID: toWalletId,
        WalletName: text(toWallet?.WalletName || toWalletId),
        Account: text(payload.toAccount),
        Amount: amount(payload.toAmount || payload.fromAmount),
        Currency: text(payload.toCurrency) || text(toWallet?.Currency),
        WhereVendor: text(fromWallet?.WalletName || fromWalletId),
        Description: inDescription,
      },
    ];
  }

  if (type === "Bank Operation" || type === "Bank Deposit" || type === "Bank Withdraw") {
    const walletId = text(payload.walletId || payload.fromWalletId);
    const isWithdraw = type === "Bank Withdraw";
    const isDeposit = type === "Bank Deposit";
    // V2: both accounts are explicit user-chosen accounts; never default to Cash/Bank.
    const fromAccount = text(payload.fromAccount);
    const toAccount = text(payload.toAccount);
    const row = baseRow(payload, options, walletId);
    const description =
      text(payload.description) || type || `${accountName(options.accounts, walletId, fromAccount)} → ${accountName(options.accounts, walletId, toAccount)}`;
    const common = {
      ...row,
      SourceCategory: "Bank Operation",
      Type: "Transfer Out",
      Amount: amount(payload.amount),
      Description: description,
    };
    return [
      {
        ...common,
        ID: `${clientId}_1`,
        Account: fromAccount,
        WhereVendor: `To ${accountName(options.accounts, walletId, toAccount)}`,
      },
      {
        ...common,
        ID: `${clientId}_2`,
        Type: "Transfer In",
        Account: toAccount,
        WhereVendor: `From ${accountName(options.accounts, walletId, fromAccount)}`,
      },
    ];
  }

  const walletId = text(payload.walletId);
  const row = baseRow(payload, options, walletId);
  return [
    {
      ...row,
      ID: clientId,
      Type: type,
      Account: text(payload.account),
      Amount: amount(payload.amount),
      SourceCategory: text(payload.sourceCategory) || "Other",
      WhereVendor: text(payload.whereVendor),
      Description: text(payload.description),
    },
  ];
}

function transactionPairBase(id) {
  return text(id).replace(PAIR_SUFFIX_RE, "");
}

function transactionPairSide(id) {
  const match = text(id).match(PAIR_SUFFIX_RE);
  return match ? match[1] : null;
}

export function upsertTransactions(previous, incoming) {
  const byId = new Map((previous || []).map((transaction) => [String(transaction?.ID), transaction]));
  (incoming || []).forEach((transaction) => {
    if (!transaction || transaction.ID === undefined || transaction.ID === null) return;
    byId.set(String(transaction.ID), transaction);
  });
  return Array.from(byId.values());
}

// Applies an offline edit locally. A transfer edit updates both sides of the
// pair, so the list never shows the new amount on one side and the old amount on
// the other while the queued update waits for the network.
export function applyOptimisticUpdate(previous, payload, options = {}) {
  const targetId = text(payload?.id || payload?.clientId || payload?.requestId);
  if (!targetId) return previous || [];
  const targetBase = transactionPairBase(targetId);
  const pairEdit = payload.fromAmount !== undefined || payload.toAmount !== undefined;

  return (previous || []).map((transaction) => {
    const rowId = text(transaction?.ID);
    const sameRow = rowId === targetId;
    const samePair = transactionPairSide(rowId) !== null && transactionPairBase(rowId) === targetBase;
    if (!sameRow && !(pairEdit && samePair)) return transaction;

    const next = {
      ...transaction,
      Date: payload.date !== undefined ? text(payload.date) : transaction.Date,
      Note: payload.note !== undefined ? text(payload.note) : transaction.Note,
      Offline: options.offline !== false,
      // The edit itself is a new unsynced change, so the row goes back to
      // "pending" until the server accepts the update.
      SyncStatus: options.syncStatus || "Pending",
      SyncedAt: "",
      ServerReceivedAt: "",
    };

    if (pairEdit) {
      if (transaction.Type === "Transfer Out" && payload.fromAmount !== undefined) {
        next.Amount = amount(payload.fromAmount);
      }
      if (transaction.Type === "Transfer In" && payload.toAmount !== undefined) {
        next.Amount = amount(payload.toAmount);
      }
      if (payload.description !== undefined) next.Description = text(payload.description);
      return next;
    }

    if (payload.type) next.Type = text(payload.type);
    if (payload.currency) next.Currency = text(payload.currency);
    if (payload.account !== undefined) next.Account = text(payload.account);
    if (payload.amount !== undefined) next.Amount = amount(payload.amount);
    if (payload.sourceCategory !== undefined) next.SourceCategory = text(payload.sourceCategory);
    if (payload.whereVendor !== undefined) next.WhereVendor = text(payload.whereVendor);
    if (payload.description !== undefined) next.Description = text(payload.description);
    return next;
  });
}

export function applyOptimisticDelete(previous, id) {
  const targetId = text(id);
  if (!targetId) return previous || [];
  const targetIsPairSide = transactionPairSide(targetId) !== null;
  const targetBase = transactionPairBase(targetId);

  return (previous || []).filter((transaction) => {
    const rowId = text(transaction?.ID);
    if (rowId === targetId) return false;
    // Deleting either side of a transfer/bank operation removes both rows,
    // matching the backend's paired delete.
    if (
      targetIsPairSide &&
      transactionPairSide(rowId) !== null &&
      transactionPairBase(rowId) === targetBase
    ) {
      return false;
    }
    return true;
  });
}

function entryActor(entry) {
  return text(
    entry?.actor ||
      entry?.payload?.username ||
      entry?.payload?.user ||
      entry?.payload?.adminUsername,
  );
}

function canApplyForUser(entry, options) {
  const actor = entryActor(entry);
  if (options.username && actor && actor !== text(options.username)) return false;
  const payload = entry?.payload || {};
  if (Array.isArray(options.wallets) && options.wallets.length) {
    const allowed = new Set(options.wallets.map((wallet) => String(wallet?.WalletID ?? wallet?.WalletId ?? wallet?.id ?? "")));
    const walletIds = [payload.walletId, payload.fromWalletId, payload.toWalletId]
      .filter((id) => id !== undefined && id !== null && id !== "")
      .map(String);
    if (walletIds.some((id) => !allowed.has(id))) return false;
  }
  return true;
}

// Replays still-pending queue entries over a base list (a server snapshot or the
// encrypted offline snapshot) so an offline write survives a restart even before
// the queue drains. Entries are applied in queue order.
export function applyPendingTransactionEntries(baseTransactions, entries, options = {}) {
  let transactions = [...(baseTransactions || [])];
  const ordered = [...(entries || [])].sort((a, b) => {
    const at = text(a?.createdAt);
    const bt = text(b?.createdAt);
    if (at !== bt) return at < bt ? -1 : 1;
    return text(a?.id).localeCompare(text(b?.id));
  });

  ordered.forEach((entry) => {
    if (!entry || !canApplyForUser(entry, options)) return;
    const payload = entry.payload || {};
    if (entry.operation === "addTransaction") {
      const id =
        text(payload.clientId) ||
        text(entry.clientId) ||
        text(payload.requestId) ||
        text(entry.requestId) ||
        text(entry.id);
      transactions = upsertTransactions(
        transactions,
        buildOptimisticTransactions(payload, {
          ...options,
          id,
          createdLocallyAt: entry.createdLocallyAt || payload.createdLocallyAt,
          timezoneOffset: entry.timezoneOffset ?? payload.timezoneOffset,
          transactionDateTime: entry.transactionDateTime || payload.transactionDateTime,
        }),
      );
      return;
    }
    if (entry.operation === "updateTransaction") {
      transactions = applyOptimisticUpdate(transactions, payload, options);
      return;
    }
    if (entry.operation === "deleteTransaction") {
      transactions = applyOptimisticDelete(transactions, payload.id);
    }
  });

  return transactions;
}
