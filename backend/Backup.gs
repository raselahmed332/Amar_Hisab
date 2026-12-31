// ---------------- BACKUP ----------------

// 0-based indexes into the loan sheets, used by the scoped restore to decide
// which existing rows belong to a wallet the caller cannot reach and must
// therefore be preserved instead of wiped.
var LOAN_COL_WALLET_ID = 9; // LoanID User Type PersonID PersonName Phone Amount Currency LoanDate WalletID ...
var LOAN_PAYMENT_COL_LOAN_ID = 1; // PaymentID LoanID ...
var LOAN_ADDITION_COL_LOAN_ID = 1; // AdditionID LoanID ...

function ensureSheetWithHeaders_(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (!headers || !headers.length) return sheet;
  var lastCol = Math.max(sheet.getLastColumn(), headers.length);
  var existing = sheet.getLastRow() >= 1 ? sheet.getRange(1, 1, 1, lastCol).getValues()[0] : [];
  var same = existing.length >= headers.length;
  for (var i = 0; i < headers.length && same; i++) {
    if (String(existing[i] || '') !== String(headers[i])) same = false;
  }
  if (!same) {
    // Write canonical headers; preserve extra columns if any (rare) by leaving them after.
    sheet.getRange(1, 1, 1, headers.length).setValues([headers.slice()]);
  }
  return sheet;
}

// Wipes every row from `startRow` down (used before a restore so the target
// sheet's last row reflects the restored data instead of stale cleared rows).
function wipeRows_(sheet, startRow) {
  var lastRow = sheet.getLastRow();
  if (lastRow >= startRow) sheet.deleteRows(startRow, lastRow - startRow + 1);
}

// Number of populated rows from `startRow` down (empty/skipped cells don't count).

// V2: opening balances are stored per-account in each wallet's Accounts sheet,
// never in the master WalletRegistry or a transaction sheet header block. The
// legacy restoreWalletOpeningBalances_ helper was removed because writing
// OpeningCash/OpeningBank into WalletRegistry columns 8-9 would corrupt
// SchemaVersion/CreatedBy and called a deleted single-spreadsheet helper.

// Convert a shopLedgerRows_ record OBJECT (keyed by header, plus _row) into
// the raw array row the backup format / restore validator expect. The export
// used to treat these objects as arrays (row[0] === undefined), which made
// every backup containing a shop unrestorable.
function shopRecordToRow_(record, headers) {
  return headers.map(function (h) {
    var v = record ? record[h] : "";
    return v === undefined || v === null ? "" : v;
  });
}

function backupSafeRow_(row) {
  return (row || []).map(function (cell) {
    return typeof cell === "string" ? spreadsheetSafeText_(cell) : cell;
  });
}

// Section completeness contract: every section an export emits is marked
// complete only when the exporter could actually read all of it (permission
// + no per-wallet read errors). Restore refuses to apply an incomplete
// section, so an empty-but-present section from a permission-limited export
// can never wipe live data.
function backupSectionComplete_(backup, section) {
  var sections = backup && backup.sectionStatus;
  if (!sections || typeof sections !== "object") return null; // legacy: unknown
  var st = sections[section];
  if (!st || typeof st !== "object") return null;
  return st.complete === true;
}

// ---------------- LOAN BACKUP SHAPING ----------------

function loanToBackupObj_(l) {
  return {
    id: l.id, user: l.user, type: l.typeStr, personId: l.personId, personName: l.personName,
    phone: l.phone, amount: l.amount, currency: l.currency, loanDate: l.loanDate,
    walletId: l.walletId, account: l.account, dueDate: l.dueDate, reminderDate: l.reminderDate,
    note: l.note, totalRepaid: l.totalRepaid, remainingAmount: l.remainingAmount,
    status: l.status, createdBy: l.createdBy, createdAt: l.createdAt, updatedAt: l.updatedAt,
    requestId: l.requestId,
  };
}

function paymentToBackupObj_(p) {
  return {
    id: p.id, loanId: p.loanId, user: p.user, type: p.type, amount: p.amount,
    currency: p.currency, walletId: p.walletId, account: p.account,
    paymentDate: p.paymentDate, note: p.note, createdBy: p.createdBy,
    createdAt: p.createdAt, requestId: p.requestId,
  };
}

function loanBackupRow_(l) {
  var loanType = String(l.type || "").toUpperCase();
  return backupSafeRow_([
    l.id, l.user, loanType, l.personId || "", l.personName || "", l.phone || "",
    amountOf_(centsOf_(l.amount)), l.currency, l.loanDate || "", l.walletId, l.account || "",
    l.dueDate || "", l.reminderDate || "", l.note || "",
    amountOf_(centsOf_(l.totalRepaid)), amountOf_(centsOf_(l.remainingAmount)), l.status || "ACTIVE",
    l.createdBy || l.user, l.createdAt || "", l.updatedAt || "", l.requestId || "",
  ]);
}

function paymentBackupRow_(p) {
  var payType = String(p.type || "PAID").toUpperCase();
  return backupSafeRow_([
    p.id, p.loanId, p.user, payType, amountOf_(centsOf_(p.amount)), p.currency,
    p.walletId, p.account, p.paymentDate || "", p.note || "",
    p.createdBy || p.user, p.createdAt || "", p.requestId || "",
  ]);
}

function additionToBackupObj_(a) {
  return {
    id: a.id, loanId: a.loanId, user: a.user, amount: a.amount,
    currency: a.currency, date: a.date, walletId: a.walletId, account: a.account,
    note: a.note, createdBy: a.createdBy, createdAt: a.createdAt, updatedAt: a.updatedAt,
    requestId: a.requestId, personId: a.personId,
  };
}

function additionBackupRow_(a) {
  return backupSafeRow_([
    a.id, a.loanId, a.user, amountOf_(centsOf_(a.amount)), a.currency, a.date || "",
    a.walletId, a.account || "", a.note || "", a.createdBy || a.user,
    a.createdAt || "", a.updatedAt || "", a.requestId || "", a.personId || "",
  ]);
}

// Validates a backup's loan/payment payload without mutating anything.
// Returns { error } on failure, { skip: true } when the backup carries no
// loan data (legacy backups must NOT touch the loan sheets).
//
//   { skip: true }                          no loan array at all -> do not touch
//                                           the loan sheets
//   { error: "..." }                       payload is unusable
//   { skip: false, loanWalletIds: {...} }   valid; loanWalletIds lists every
//                                           wallet the loan data touches
//
// Every payment/addition is checked against the loan it belongs to, not just
// against the wallet sheet, so a crafted backup cannot park a payment in one
// wallet while claiming it belongs to a loan in another.
var VALID_LOAN_STATUSES = ["ACTIVE", "PARTIAL", "PAID", "OVERDUE", "CANCELLED"];

function validateLoanBackup_(loans, payments, additions, adminUsername, walletCache, backupAccountsByWallet) {
  if (!Array.isArray(loans)) return { skip: true };

  function walletOf_(walletId, where) {
    if (!walletId) return { error: where + ": Wallet ID is missing." };
    var w = walletCache[walletId] !== undefined ? walletCache[walletId] : getWalletById_(walletId);
    walletCache[walletId] = w;
    if (!w) return { error: where + ": Wallet does not exist." };
    if (!hasWalletAccess_(adminUsername, w.WalletID)) return { error: where + ": You do not have access to this wallet." };
    if (String(w.Status) !== "Active") return { error: where + ": Wallet is inactive." };
    return { wallet: w };
  }

  var loanWalletIds = {};
  var seenIds = {};
  var loanById = {};
  for (var i = 0; i < loans.length; i++) {
    var l = loans[i];
    var where = "Loan #" + (i + 1) + (l && l.id ? " (ID " + l.id + ")" : "");

    if (!l || !l.id) return { error: where + ": Loan ID is missing." };
    if (seenIds[l.id]) return { error: where + ": Duplicate loan ID in backup (" + l.id + ")." };
    seenIds[l.id] = true;

    var loanType = String(l.type || "").toUpperCase();
    if (loanType !== "GIVEN" && loanType !== "TAKEN") {
      return { error: where + ": Invalid loan type." };
    }
    if (!isValidAmount_(l.amount)) return { error: where + ": Invalid amount." };
    if (!isValidTransactionDate_(l.loanDate)) return { error: where + ": Invalid date." };
    if (l.dueDate && !isValidTransactionDate_(l.dueDate)) return { error: where + ": Invalid due date." };
    if (l.reminderDate && !isValidTransactionDate_(l.reminderDate)) return { error: where + ": Invalid reminder date." };
    if (l.dueDate && String(l.dueDate) < String(l.loanDate)) {
      return { error: where + ": Due date is before the loan date." };
    }
    if (l.reminderDate && String(l.reminderDate) < String(l.loanDate)) {
      return { error: where + ": Reminder date is before the loan date." };
    }
    if (!accountKnownInWallet_(l.walletId, l.account, backupAccountsByWallet)) return { error: where + ": Invalid account for its wallet." };
    if (!isLoanCurrency_(l.currency)) {
      return { error: where + ": Loan currency (" + l.currency + ") is not enabled for loans." };
    }
    if (l.status !== undefined && l.status !== null && l.status !== "" &&
        VALID_LOAN_STATUSES.indexOf(String(l.status).toUpperCase()) === -1) {
      return { error: where + ": Invalid loan status (" + l.status + ")." };
    }

    var w = walletOf_(l.walletId, where);
    if (w.error) return { error: w.error };
    if (l.currency !== w.wallet.Currency) {
      return { error: where + ": Loan currency (" + l.currency + ") does not match Wallet currency (" + w.wallet.Currency + ")." };
    }
    loanById[l.id] = l;
    loanWalletIds[String(l.walletId)] = true;
  }

  if (payments !== undefined && payments !== null && !Array.isArray(payments)) {
    return { error: "Backup loanPayments section is malformed (not an array)." };
  }
  if (additions !== undefined && additions !== null && !Array.isArray(additions)) {
    return { error: "Backup loanAdditions section is malformed (not an array)." };
  }
  var payArr = Array.isArray(payments) ? payments : [];
  var paySeen = {};
  // Cent-exact per-loan totals, used for the aggregate overpayment check below.
  var payCentsByLoan = {};
  for (var j = 0; j < payArr.length; j++) {
    var p = payArr[j];
    var pWhere = "Payment #" + (j + 1) + (p && p.id ? " (ID " + p.id + ")" : "");

    if (!p || !p.id) return { error: pWhere + ": Payment ID is missing." };
    if (paySeen[p.id]) return { error: pWhere + ": Duplicate payment ID in backup (" + p.id + ")." };
    paySeen[p.id] = true;

    if (!loanById[p.loanId]) return { error: pWhere + ": References a loan that is not in the backup." };
    var parentLoan = loanById[p.loanId];
    if (!isValidAmount_(p.amount)) return { error: pWhere + ": Invalid amount." };
    var payType = String(p.type || "").toUpperCase();
    if (payType !== "RECEIVED" && payType !== "PAID") return { error: pWhere + ": Invalid payment type." };
    // The only writer of a payment row derives its type purely from the parent
    // loan (addLoanPayment_: loan.typeStr === "GIVEN" ? "RECEIVED" : "PAID"), so
    // a GIVEN loan can never hold a "PAID" row and a TAKEN loan can never hold a
    // "RECEIVED" one. Accepting the cross-pairing let a hand-edited backup create
    // a repayment whose stored direction contradicts the loan it belongs to.
    var parentLoanType = String(parentLoan.type).toUpperCase();
    var expectedPayType = parentLoanType === "GIVEN" ? "RECEIVED" : "PAID";
    if (payType !== expectedPayType) {
      return { error: pWhere + ": Payment type (" + payType + ") does not match its " + parentLoanType + " loan (expected " + expectedPayType + ")." };
    }
    if (!isValidTransactionDate_(p.paymentDate)) return { error: pWhere + ": Invalid date." };
    if (String(p.paymentDate) < String(parentLoan.loanDate)) {
      return { error: pWhere + ": Payment date is before the loan date." };
    }
    if (p.currency !== parentLoan.currency) {
      return { error: pWhere + ": Payment currency does not match its loan's currency." };
    }
    // Without this a backup could write a repayment against an account the
    // live loan screens reject.
    if (!accountKnownInWallet_(p.walletId, p.account, backupAccountsByWallet)) return { error: pWhere + ": Invalid account for its wallet." };

    var pw = walletOf_(p.walletId, pWhere);
    if (pw.error) return { error: pw.error };
    if (p.currency !== pw.wallet.Currency) {
      return { error: pWhere + ": Payment currency does not match its Wallet currency." };
    }
    // A repayment moves money against the loan's own wallet. A different
    // wallet here would desynchronise the loan ledger from the wallet the loan
    // is actually tracked in.
    if (String(p.walletId) !== String(parentLoan.walletId)) {
      return { error: pWhere + ": Payment wallet (" + p.walletId + ") does not match its loan's wallet (" + parentLoan.walletId + ")." };
    }
    payCentsByLoan[String(p.loanId)] = (payCentsByLoan[String(p.loanId)] || 0) + toCents_(p.amount);
  }

  var addArr = Array.isArray(additions) ? additions : [];
  var addSeen = {};
  var addCentsByLoan = {};
  for (var k = 0; k < addArr.length; k++) {
    var a = addArr[k];
    var aWhere = "Addition #" + (k + 1) + (a && a.id ? " (ID " + a.id + ")" : "");

    if (!a || !a.id) return { error: aWhere + ": Addition ID is missing." };
    if (addSeen[a.id]) return { error: aWhere + ": Duplicate addition ID in backup (" + a.id + ")." };
    addSeen[a.id] = true;

    if (!loanById[a.loanId]) return { error: aWhere + ": References a loan that is not in the backup." };
    var addLoan = loanById[a.loanId];
    if (!isValidAmount_(a.amount)) return { error: aWhere + ": Invalid amount." };
    if (!isValidTransactionDate_(a.date)) return { error: aWhere + ": Invalid date." };
    if (String(a.date) < String(addLoan.loanDate)) {
      return { error: aWhere + ": Addition date is before the loan date." };
    }
    if (a.currency !== addLoan.currency) {
      return { error: aWhere + ": Addition currency does not match its loan's currency." };
    }
    if (!accountKnownInWallet_(a.walletId, a.account, backupAccountsByWallet)) return { error: aWhere + ": Invalid account for its wallet." };

    var aw = walletOf_(a.walletId, aWhere);
    if (aw.error) return { error: aw.error };
    if (a.currency !== aw.wallet.Currency) {
      return { error: aWhere + ": Addition currency does not match its Wallet currency." };
    }
    if (String(a.walletId) !== String(addLoan.walletId)) {
      return { error: aWhere + ": Addition wallet (" + a.walletId + ") does not match its loan's wallet (" + addLoan.walletId + ")." };
    }
    addCentsByLoan[String(a.loanId)] = (addCentsByLoan[String(a.loanId)] || 0) + toCents_(a.amount);
  }

  // Mirror the live "never overpay" rule (addLoanPayment_: amount > remaining is
  // REJECTED, cent-exact, never clamped) at the aggregate level. Every mutating
  // path enforces remaining >= 0, so a backup whose repayments outrun
  // originalAmount + additions would restore a negative remaining that the live
  // ledger can never produce. Recomputed here in integer minor units from the rows
  // being restored, never from the backup's own TotalRepaid column.
  for (var li = 0; li < loans.length; li++) {
    var lk = loans[li];
    var lkId = String(lk.id);
    var totalLoanCents = toCents_(lk.amount) + (addCentsByLoan[lkId] || 0);
    var paidCents = payCentsByLoan[lkId] || 0;
    if (paidCents > totalLoanCents) {
      return {
        error: "Loan #" + (li + 1) + " (ID " + lk.id + "): Total repayments (" + amountOf_(paidCents) +
          " " + lk.currency + ") exceed the loan total (" + amountOf_(totalLoanCents) + " " + lk.currency + ").",
      };
    }
  }

  // A loan's own TotalRepaid/RemainingAmount/Status in the backup are never
  // trusted: they are re-derived from the restored payment/addition rows by
  // recalcLoan_() after the write, so a backup cannot desynchronise the loan
  // ledger by shipping hand-edited totals.
  return { skip: false, loanWalletIds: loanWalletIds };
}

// ----------------- SAVINGS BACKUP SHAPING -----------------
//
// Savings sheets are simple, PlanID-keyed tables. A backup ships each plan row
// (with its owning wallet id, so scope can be enforced) plus every child ledger
// row that hangs off an in-scope plan. Rows travel as raw arrays so the restore
// path can write them back verbatim.

function savingsRawRows_(sheet, headers) {
  var out = [];
  if (sheet.getLastRow() >= 2) {
    var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length).getValues();
    for (var i = 0; i < data.length; i++) {
      if (data[i][0]) out.push(data[i]);
    }
  }
  return out;
}

// Captures the entire two-layer V2 database for a full Admin backup:
// Master control-plane sheets + every wallet's dedicated spreadsheet sheets.
// Missing/unavailable spreadsheets are reported explicitly so the export can
// never be mistaken for a complete backup when a wallet file is inaccessible.
function backupSheetSnapshot_(sheet, headers) {
  if (!sheet) return { headers: headers || [], rows: [] };
  var rows = [];
  var last = sheet.getLastRow();
  if (last >= 2) {
    var data = sheet.getRange(2, 1, last - 1, (headers || []).length).getValues();
    for (var i = 0; i < data.length; i++) {
      if (data[i][0] !== "" && data[i][0] !== null && data[i][0] !== undefined) rows.push(data[i]);
    }
  }
  return { headers: headers || [], rows: rows };
}

function captureCompleteV2Backup_(walletIds) {
  var master = ss_();
  var masterSpecs = [
    ['Users', USER_HEADERS],
    ['WalletRegistry', WALLET_HEADERS],
    ['WalletAccess', WALLET_ACCESS_HEADERS],
    ['Currencies', CURRENCY_HEADERS],
    ['AccountTypes', ACCOUNT_TYPE_HEADERS],
    ['Categories', CATEGORY_HEADERS],
    ['AuditLog', AUDIT_HEADERS],
    ['ProvisioningLog', PROVISIONING_LOG_HEADERS],
    ['RequestJournal', REQUEST_JOURNAL_HEADERS],
  ];
  var masterSheets = {};
  var missingSheets = [];
  masterSpecs.forEach(function (spec) {
    try {
      // Ensure (lazily-created sheets like RequestJournal may not exist yet)
      // so the snapshot always carries every master sheet, empty if unused.
      var sheet = ensureSheetWithHeaders_(master, spec[0], spec[1]);
      masterSheets[spec[0]] = backupSheetSnapshot_(sheet, spec[1]);
    } catch (e) { missingSheets.push("master:" + spec[0]); }
  });
  var walletSpecs = [
    ['WalletInfo', ['WalletID','WalletName','Currency','Status','SchemaVersion','CreatedAt','UpdatedAt']],
    ['Transactions', TRANSACTION_HEADERS],
    ['Accounts', FINANCIAL_ACCOUNT_HEADERS],
    ['Loans', LOAN_HEADERS],
    ['LoanPayments', LOAN_PAYMENT_HEADERS],
    ['LoanAdditions', LOAN_ADDITION_HEADERS],
    ['SavingsPlans', SAVINGS_PLAN_HEADERS],
    ['SavingsGroupMembers', SAVINGS_GROUP_MEMBER_HEADERS],
    ['SavingsGroupObligations', SAVINGS_GROUP_OBLIGATION_HEADERS],
    ['SavingsGroupRounds', SAVINGS_GROUP_ROUND_HEADERS],
    ['SavingsFixedInstallments', SAVINGS_FIXED_INSTALLMENT_HEADERS],
    ['SavingsFlexDeposits', SAVINGS_FLEX_DEPOSIT_HEADERS],
    ['SavingsFlexWithdrawals', SAVINGS_FLEX_WITHDRAWAL_HEADERS],
    ['ShopLedgers', SHOP_LEDGER_HEADERS],
    ['ShopMarkets', SHOP_MARKET_HEADERS],
    ['ShopPayments', SHOP_PAYMENT_HEADERS],
    ['ShopLedgerHistory', SHOP_LEDGER_HISTORY_HEADERS],
    ['ShopLedgerOperations', SHOP_LEDGER_OPERATION_HEADERS],
    ['TransferLedger', ['TransferID','RequestID','FromWalletID','ToWalletID','FromAccount','ToAccount','Amount','Currency','FromTxnID','ToTxnID','Status','LastError','CreatedBy','CreatedAt','UpdatedAt']],
    ['WalletSettings', ['Key','ValueJSON','UpdatedAt']],
  ];
  var wallets = {};
  var missing = [];
  var allIds = getAllWalletIds_();
  allIds.forEach(function (walletId) {
    if (walletIds.indexOf(String(walletId)) === -1) return;
    var ss = null;
    try { ss = getWalletSpreadsheet_(walletId); } catch (e) { missing.push(String(walletId)); return; }
    var sheets = {};
    walletSpecs.forEach(function (spec) {
      try {
        var sh = ensureSheetWithHeaders_(ss, spec[0], spec[1]);
        sheets[spec[0]] = backupSheetSnapshot_(sh, spec[1]);
      } catch (e) { missingSheets.push(String(walletId) + ":" + spec[0]); }
    });
    sheets['_spreadsheetId'] = String(getWalletById_(walletId).SpreadsheetID || '');
    wallets[String(walletId)] = sheets;
  });
  return {
    master: { schemaVersion: '2.0', exportedAt: nowStr(), sheets: masterSheets },
    wallets: wallets,
    missingWalletSpreadsheets: missing,
    missingSheets: missingSheets,
    complete: missing.length === 0 && missingSheets.length === 0,
  };
}

function getBackupData(username) {
  setupDatabase();
  var permErr = requirePermission_(username, "BACKUP_RESTORE");
  if (permErr) return permErr;
  var user = getUserRecord_(username);
  var isFullAdmin = user.Role === "Admin";
  // Full Admin export includes Active AND Archived wallets so historical
  // financial data is never lost; non-Admin exports stay in accessible Active scope.
  var walletIds = (isFullAdmin ? getAllWalletIds_() : getUserWalletAccess_(user))
    .filter(function (id) {
      var w = getWalletById_(id);
      return w && (isFullAdmin ? (String(w.Status) === "Active" || String(w.Status) === "Archived") : String(w.Status) === "Active");
    });

  // Per-section completeness: a section is complete only if the exporter had
  // permission to read it AND every wallet read succeeded. Read errors are
  // recorded, never swallowed into a silently-incomplete "complete" backup.
  var sectionStatus = {
    transactions: { complete: true },
    loans: { complete: true },
    savings: { complete: true },
    shop: { complete: true },
    accounts: { complete: true },
  };
  var exportErrors = [];
  function markIncomplete_(section, reason) {
    sectionStatus[section] = { complete: false, reason: String(reason || "") };
    exportErrors.push(section + ": " + String(reason || ""));
  }

  var transactions = [];
  walletIds.forEach(function (id) {
    try {
      var resolved = resolveWalletSheet_(id);
      if (!resolved) { markIncomplete_("transactions", "wallet sheet unresolved: " + id); return; }
      transactions = transactions.concat(readWalletTransactions_(resolved.sheet, resolved.wallet));
    } catch (e) { markIncomplete_("transactions", (e && e.message) || e); }
  });

  var loans = [], loanPayments = [], loanAdditions = [];
  var canSeeLoans = isFullAdmin || hasPermission_(username, "VIEW_LOANS");
  if (!canSeeLoans) markIncomplete_("loans", "exporter lacks VIEW_LOANS");
  if (canSeeLoans) {
    var loansInScope = readLoansRaw_().filter(function (l) { return walletIds.indexOf(String(l.walletId)) !== -1; });
    loans = loansInScope.map(loanToBackupObj_);
    var inScopeIds = {}; loans.forEach(function (l) { inScopeIds[l.id] = true; });
    if (Object.keys(inScopeIds).length) {
      walletIds.forEach(function(wid){
        try {
          var resolvedL = resolveWalletSheet_(wid);
          if (!resolvedL) { markIncomplete_("loans", "wallet sheet unresolved: " + wid); return; }
          var paySheet = resolvedL.spreadsheet.getSheetByName('LoanPayments') || getWalletDataSheet_(wid,'LoanPayments',LOAN_PAYMENT_HEADERS);
          if (paySheet.getLastRow() >= 2) {
            var pdata = paySheet.getRange(2,1,paySheet.getLastRow()-1,LOAN_PAYMENT_HEADERS.length).getValues();
            for (var i=0;i<pdata.length;i++){ if(!pdata[i][0]) continue; var p = paymentFromRow_(pdata[i]); if(inScopeIds[p.loanId]) loanPayments.push(paymentToBackupObj_(p)); }
          }
          var addSheet = resolvedL.spreadsheet.getSheetByName('LoanAdditions') || getWalletDataSheet_(wid,'LoanAdditions',LOAN_ADDITION_HEADERS);
          if (addSheet.getLastRow() >= 2) {
            var adata = addSheet.getRange(2,1,addSheet.getLastRow()-1,LOAN_ADDITION_HEADERS.length).getValues();
            for (var j2=0;j2<adata.length;j2++){ if(!adata[j2][0]) continue; var a = additionFromRow_(adata[j2]); if(inScopeIds[a.loanId]) loanAdditions.push(additionToBackupObj_(a)); }
          }
        } catch(e){ markIncomplete_("loans", (e && e.message) || e); }
      });
    }
  }
  var canSeeSavings = savingsHasAny_(username, ["VIEW_SAVINGS", "SAVINGS_GROUP", "SAVINGS_FIXED", "SAVINGS_FLEXIBLE"]);
  if (!canSeeSavings) markIncomplete_("savings", "exporter lacks savings view permission");
  var savingsPlans = [];
  var savingsGroupMembers = [];
  var savingsGroupObligations = [];
  var savingsGroupRounds = [];
  var savingsFixedInstallments = [];
  var savingsFlexDeposits = [];
  var savingsFlexWithdrawals = [];
  if (canSeeSavings) {
    var planIds = {};
    walletIds.forEach(function(wid){
      try {
        var resolved = resolveWalletSheet_(wid);
        if (!resolved) { markIncomplete_("savings", "wallet sheet unresolved: " + wid); return; }
        var planSheet = resolved.spreadsheet.getSheetByName('SavingsPlans') || getWalletDataSheet_(wid,'SavingsPlans',SAVINGS_PLAN_HEADERS);
        savingsRawRows_(planSheet, SAVINGS_PLAN_HEADERS).forEach(function(r){ savingsPlans.push({ planId:String(r[0]), walletId:String(wid), row:r }); planIds[String(r[0])] = true; });
      } catch(e){ markIncomplete_("savings", (e && e.message) || e); }
    });
    walletIds.forEach(function(wid){
      try {
        var resolved2 = resolveWalletSheet_(wid);
        if (!resolved2) { markIncomplete_("savings", "wallet sheet unresolved: " + wid); return; }
        function rows(name, headers){ var sh = resolved2.spreadsheet.getSheetByName(name) || getWalletDataSheet_(wid,name,headers); return savingsRawRows_(sh, headers).filter(function(r){ return planIds[String(r[1])]===true; }); }
        savingsGroupMembers = savingsGroupMembers.concat(rows('SavingsGroupMembers', SAVINGS_GROUP_MEMBER_HEADERS));
        savingsGroupObligations = savingsGroupObligations.concat(rows('SavingsGroupObligations', SAVINGS_GROUP_OBLIGATION_HEADERS));
        savingsGroupRounds = savingsGroupRounds.concat(rows('SavingsGroupRounds', SAVINGS_GROUP_ROUND_HEADERS));
        savingsFixedInstallments = savingsFixedInstallments.concat(rows('SavingsFixedInstallments', SAVINGS_FIXED_INSTALLMENT_HEADERS));
        savingsFlexDeposits = savingsFlexDeposits.concat(rows('SavingsFlexDeposits', SAVINGS_FLEX_DEPOSIT_HEADERS));
        savingsFlexWithdrawals = savingsFlexWithdrawals.concat(rows('SavingsFlexWithdrawals', SAVINGS_FLEX_WITHDRAWAL_HEADERS));
      } catch(e){ markIncomplete_("savings", (e && e.message) || e); }
    });
  }

  // Shop: same wallet scope as everything else (Active + accessible for
  // non-Admin; Active+Archived for Admin), and only with shop view rights.
  // shopLedgerRows_ returns header-keyed OBJECTS: convert to array rows.
  var shopLedgers=[]; var shopMarkets=[]; var shopPayments=[]; var shopLedgerHistory=[]; var shopLedgerOperations=[];
  var canSeeShop = isFullAdmin || hasPermission_(username, "VIEW_SHOP_LEDGER");
  if (!canSeeShop) markIncomplete_("shop", "exporter lacks VIEW_SHOP_LEDGER");
  if (canSeeShop) {
    walletIds.forEach(function(wid){
      try {
        var ssheets=shopLedgerSheets_(wid);
        shopLedgers=shopLedgers.concat(shopLedgerRows_(ssheets.shops, SHOP_LEDGER_HEADERS)
          .filter(function (r) { return String(r.WalletID) === String(wid); })
          .map(function (r) { return shopRecordToRow_(r, SHOP_LEDGER_HEADERS); }));
        shopMarkets=shopMarkets.concat(shopLedgerRows_(ssheets.markets, SHOP_MARKET_HEADERS)
          .map(function (r) { return shopRecordToRow_(r, SHOP_MARKET_HEADERS); }));
        shopPayments=shopPayments.concat(shopLedgerRows_(ssheets.payments, SHOP_PAYMENT_HEADERS)
          .map(function (r) { return shopRecordToRow_(r, SHOP_PAYMENT_HEADERS); }));
        shopLedgerHistory=shopLedgerHistory.concat(shopLedgerRows_(ssheets.history, SHOP_LEDGER_HISTORY_HEADERS)
          .map(function (r) { return shopRecordToRow_(r, SHOP_LEDGER_HISTORY_HEADERS); }));
        shopLedgerOperations=shopLedgerOperations.concat(shopLedgerRows_(ssheets.operations, SHOP_LEDGER_OPERATION_HEADERS)
          .map(function (r) { return shopRecordToRow_(r, SHOP_LEDGER_OPERATION_HEADERS); }));
      } catch(e){ markIncomplete_("shop", (e && e.message) || e); }
    });
  }
  var shopIds = {}; shopLedgers.forEach(function (row) { shopIds[String(row[0])] = true; });
  shopMarkets = shopMarkets.filter(function (row) { return shopIds[String(row[1])] === true; });
  shopPayments = shopPayments.filter(function (row) { return shopIds[String(row[1])] === true; });
  shopLedgerHistory = shopLedgerHistory.filter(function (row) { return shopIds[String(row[1])] === true; });
  shopLedgerOperations = shopLedgerOperations.filter(function (row) { return walletIds.indexOf(String(row[3])) !== -1; });

  var financialAccounts = [];
  walletIds.forEach(function(wid){
    try {
      var sh = getFinancialAccountsSheet_(wid);
      financialAccounts = financialAccounts.concat(savingsRawRows_(sh, FINANCIAL_ACCOUNT_HEADERS).map(function(r){
        if (String(r[1]||'') !== String(wid)) { r = r.slice(); r[1] = wid; }
        return r;
      }));
    } catch(e){ markIncomplete_("accounts", (e && e.message) || e); }
  });

  logAudit(username, "Backup exported", "", transactions.length + " transactions across " + walletIds.length + " wallet(s)"
    + (canSeeLoans ? " and " + loans.length + " loan(s)" + (loanAdditions.length ? " and " + loanAdditions.length + " addition(s)" : "") : "")
    + (canSeeSavings && savingsPlans.length ? " and " + savingsPlans.length + " savings plan(s)" : "")
    + (shopLedgers.length ? " and " + shopLedgers.length + " shop ledger(s)" : "")
    + (exportErrors.length ? " INCOMPLETE: " + exportErrors.join("; ") : ""));
  var complete = isFullAdmin ? captureCompleteV2Backup_(walletIds) : null;
  var allSectionsComplete = Object.keys(sectionStatus).every(function (k) { return sectionStatus[k].complete; });
  return {
    status: "SUCCESS",
    version: "2.0-v2",
    model: "master+per-wallet",
    backupType: isFullAdmin ? "complete-master-and-wallets" : "scoped-active-wallets",
    exportDate: nowStr(),
    exportedBy: String(username || ""),
    scopeWalletIds: walletIds.slice(),
    // Explicit completeness: restore refuses incomplete sections instead of
    // treating their (possibly empty) payload as authoritative.
    complete: allSectionsComplete && (!complete || complete.complete),
    sectionStatus: sectionStatus,
    exportErrors: exportErrors,
    preview: {
      wallets: walletIds.length,
      transactions: transactions.length,
      loans: loans.length,
      loanPayments: loanPayments.length,
      loanAdditions: loanAdditions.length,
      savingsPlans: savingsPlans.length,
      shopLedgers: shopLedgers.length,
      shopMarkets: shopMarkets.length,
      shopPayments: shopPayments.length,
      financialAccounts: financialAccounts.length,
    },
    walletManifest: (isFullAdmin ? getAllWalletIds_() : walletIds).map(function (id) {
      var w = getWalletById_(id);
      if (!w) return null;
      // Spreadsheet/Drive/Folder IDs are Admin-only: a scoped export must
      // never disclose them (they are a direct path in if sharing slips).
      if (!isFullAdmin) return { WalletID: w.WalletID, Status: w.Status, Currency: w.Currency };
      return { WalletID: w.WalletID, SpreadsheetID: w.SpreadsheetID, DriveFileID: w.DriveFileID, FolderID: w.FolderID, Status: w.Status, Currency: w.Currency };
    }).filter(Boolean),
    masterBackup: complete ? complete.master : null,
    walletSpreadsheetSnapshots: complete ? complete.wallets : null,
    missingWalletSpreadsheets: complete ? complete.missingWalletSpreadsheets : [],
    missingSheets: complete ? complete.missingSheets : [],
    transactions: transactions,
    wallets: getAllWalletsSafe_().filter(function (w) { return walletIds.indexOf(w.WalletID) !== -1; })
      .map(function (w) {
        if (isFullAdmin) return w;
        var copy = {};
        Object.keys(w).forEach(function (k) {
          if (k !== "SpreadsheetID" && k !== "DriveFileID" && k !== "FolderID" && k !== "SheetName") copy[k] = w[k];
        });
        return copy;
      }),
    loans: loans, loanPayments: loanPayments, loanAdditions: loanAdditions,
    savingsPlans: savingsPlans, savingsGroupMembers: savingsGroupMembers, savingsGroupObligations: savingsGroupObligations, savingsGroupRounds: savingsGroupRounds, savingsFixedInstallments: savingsFixedInstallments, savingsFlexDeposits: savingsFlexDeposits, savingsFlexWithdrawals: savingsFlexWithdrawals,
    // The account registry rides along so a restore onto a fresh deployment keeps
    // the accounts its transaction/loan rows name. Types are global config;
    // financial accounts are scoped to the wallets in this export (V2 per-wallet sheets).
    accountTypes: savingsRawRows_(getAccountTypesSheet_(), ACCOUNT_TYPE_HEADERS),
    financialAccounts: financialAccounts,
    shopLedgers: shopLedgers.map(function (row) { return { shopId: String(row[0]), walletId: String(row[4]), row: row }; }),
    shopMarkets: shopMarkets.map(function (row) { return { shopId: String(row[1]), row: row }; }),
    shopPayments: shopPayments.map(function (row) { return { shopId: String(row[1]), row: row }; }),
    shopLedgerHistory: shopLedgerHistory.map(function (row) { return { shopId: String(row[1]), row: row }; }),
    shopLedgerOperations: shopLedgerOperations.map(function (row) { return { walletId: String(row[3]), row: row }; }),
    shopLedgerWalletIds: walletIds.slice(),
  };
}

function validateShopLedgerBackup_(backup, username, backupAccountsByWallet) {
  var keys = ["shopLedgers", "shopMarkets", "shopPayments", "shopLedgerHistory", "shopLedgerOperations"];
  var hasAny = keys.some(function (key) { return backup && backup[key] !== undefined && backup[key] !== null; });
  if (!hasAny) return { skip: true, paymentWallets: {} };
  for (var k = 0; k < keys.length; k++) {
    if (!Array.isArray(backup[keys[k]])) return { error: "Backup shop ledger section is incomplete (" + keys[k] + ")." };
  }

  var walletIds = Array.isArray(backup.shopLedgerWalletIds) ? backup.shopLedgerWalletIds.map(String) : [];
  if (!walletIds.length && Array.isArray(backup.wallets)) {
    walletIds = backup.wallets.map(function (wallet) { return String(wallet && wallet.WalletID || ""); }).filter(Boolean);
  }
  var walletSet = {};
  for (var w = 0; w < walletIds.length; w++) {
    if (!hasWalletAccess_(username, walletIds[w])) return { error: "Backup includes a shop ledger wallet outside your access." };
    walletSet[walletIds[w]] = true;
  }

  var shopMap = {};
  var shopRows = [];
  for (var i = 0; i < backup.shopLedgers.length; i++) {
    var item = backup.shopLedgers[i];
    var row = item && item.row;
    if (!row || row.length !== SHOP_LEDGER_HEADERS.length || !row[0] || !row[4]) {
      return { error: "Backup shop ledger #" + (i + 1) + " is malformed." };
    }
    var shopId = String(row[0]);
    var walletId = String(row[4]);
    if (item.shopId && String(item.shopId) !== shopId) return { error: "Backup shop ID does not match its row." };
    if (item.walletId && String(item.walletId) !== walletId) return { error: "Backup shop wallet does not match its row." };
    if (!walletSet[walletId] || !hasWalletAccess_(username, walletId)) return { error: "Backup shop " + shopId + " is outside your wallet access." };
    if (shopMap[shopId]) return { error: "Backup contains duplicate shop ID " + shopId + "." };
    if (row[5] !== SHOP_LEDGER_ACTIVE && row[5] !== SHOP_LEDGER_INACTIVE) return { error: "Backup shop " + shopId + " has an invalid status." };
    if (!row[1] || !row[2] || isNaN(openingAmountCents_(row[6]))) return { error: "Backup shop " + shopId + " has invalid details or opening balance." };
    shopMap[shopId] = { walletId: walletId, status: row[5] };
    shopRows.push(row);
  }

  function childRows_(items, headers, label, keyColumn) {
    var result = [];
    var seen = {};
    for (var j = 0; j < items.length; j++) {
      var child = items[j];
      var childRow = child && child.row;
      if (!childRow || childRow.length !== headers.length || !childRow[0] || !childRow[keyColumn]) {
        return { error: "Backup " + label + " #" + (j + 1) + " is malformed." };
      }
      var id = String(childRow[0]);
      var parentId = String(childRow[keyColumn]);
      if (child.shopId && String(child.shopId) !== parentId) {
        return { error: "Backup " + label + " parent does not match its row." };
      }
      if (!shopMap[parentId]) return { error: "Backup " + label + " " + id + " refers to a shop not in the backup." };
      if (seen[id]) return { error: "Backup contains duplicate " + label + " ID " + id + "." };
      if (childRow[5] !== SHOP_LEDGER_ACTIVE && childRow[5] !== "Deleted") {
        return { error: "Backup " + label + " " + id + " has an invalid status." };
      }
      if (!shopLedgerDate_(String(childRow[2]))) return { error: "Backup " + label + " " + id + " has an invalid date." };
      seen[id] = true;
      result.push(childRow);
    }
    return { rows: result, ids: seen };
  }

  var marketData = childRows_(backup.shopMarkets, SHOP_MARKET_HEADERS, "market", 1);
  if (marketData.error) return marketData;
  for (var m = 0; m < marketData.rows.length; m++) {
    var marketRow = marketData.rows[m];
    var products;
    try { products = JSON.parse(String(marketRow[3])); } catch (error) { return { error: "Backup market " + marketRow[0] + " has malformed product data." }; }
    if (!Array.isArray(products) || !products.length) return { error: "Backup market " + marketRow[0] + " has no products." };
    var productTotal = 0;
    for (var p = 0; p < products.length; p++) {
      var productCents = toCents_(products[p] && products[p].Total);
      if (!products[p] || !products[p].Name || !isFinite(productCents) || productCents < 0) {
        return { error: "Backup market " + marketRow[0] + " has an invalid product." };
      }
      productTotal += productCents;
    }
    if (productTotal <= 0 || productTotal !== toCents_(marketRow[4])) {
      return { error: "Backup market " + marketRow[0] + " total does not match its products." };
    }
  }

  var paymentData = childRows_(backup.shopPayments, SHOP_PAYMENT_HEADERS, "payment", 1);
  if (paymentData.error) return paymentData;
  var paymentWallets = {};
  var paymentBalances = {};
  for (var q = 0; q < paymentData.rows.length; q++) {
    var paymentRow = paymentData.rows[q];
    var allocations;
    try { allocations = JSON.parse(String(paymentRow[3])); } catch (error2) { return { error: "Backup payment " + paymentRow[0] + " has malformed allocations." }; }
    if (!Array.isArray(allocations) || !allocations.length) return { error: "Backup payment " + paymentRow[0] + " has no allocations." };
    var paymentTotal = 0;
    var paymentWalletId = shopMap[String(paymentRow[1])].walletId;
    for (var a = 0; a < allocations.length; a++) {
      var allocation = allocations[a];
      var allocationCents = toCents_(allocation && allocation.Amount);
      if (!allocation || !accountKnownInWallet_(paymentWalletId, allocation.AccountID, backupAccountsByWallet) ||
          !isFinite(allocationCents) || allocationCents <= 0) {
        return { error: "Backup payment " + paymentRow[0] + " has an invalid account allocation." };
      }
      paymentTotal += allocationCents;
    }
    if (paymentTotal !== toCents_(paymentRow[4])) return { error: "Backup payment " + paymentRow[0] + " total does not match its allocations." };
    paymentWallets[String(paymentRow[0])] = paymentWalletId;
    paymentBalances[String(paymentRow[0])] = {};
    if (paymentRow[5] === SHOP_LEDGER_ACTIVE) {
      allocations.forEach(function (allocation) {
        paymentBalances[String(paymentRow[0])][String(allocation.AccountID)] =
          (paymentBalances[String(paymentRow[0])][String(allocation.AccountID)] || 0) - toCents_(allocation.Amount);
      });
    }
  }

  var effectBalances = {};
  var backupTransactions = Array.isArray(backup.transactions) ? backup.transactions : [];
  for (var t = 0; t < backupTransactions.length; t++) {
    var transaction = backupTransactions[t];
    if (!transaction || (transaction.Type !== SHOP_LEDGER_PAYMENT_TYPE && transaction.Type !== SHOP_LEDGER_PAYMENT_REVERSAL_TYPE)) continue;
    var effectMatch = String(transaction.Note || "").match(/ShopPaymentID=([A-Za-z0-9_-]+)/);
    if (!effectMatch || !paymentWallets[effectMatch[1]]) {
      return { error: "Backup transaction " + (transaction.ID || (t + 1)) + " has no matching shop payment." };
    }
    if (String(paymentWallets[effectMatch[1]]) !== String(transaction.WalletID)) {
      return { error: "Backup shop payment effect belongs to a different wallet." };
    }
    var effectAmount = toCents_(transaction.Amount);
    var effectAccount = String(transaction.Account || "");
    if (!isFinite(effectAmount) || effectAmount <= 0 ||
        !accountKnownInWallet_(transaction.WalletID, effectAccount, backupAccountsByWallet)) {
      return { error: "Backup shop payment effect has an invalid account or amount." };
    }
    if (!effectBalances[effectMatch[1]]) effectBalances[effectMatch[1]] = {};
    effectBalances[effectMatch[1]][effectAccount] =
      (effectBalances[effectMatch[1]][effectAccount] || 0) +
      (transaction.Type === SHOP_LEDGER_PAYMENT_TYPE ? -effectAmount : effectAmount);
  }
  var paymentIds = Object.keys(paymentWallets);
  for (var e = 0; e < paymentIds.length; e++) {
    var paymentId = paymentIds[e];
    var accountIds = {};
    Object.keys(paymentBalances[paymentId]).forEach(function (accountId) { accountIds[accountId] = true; });
    Object.keys(effectBalances[paymentId] || {}).forEach(function (accountId) { accountIds[accountId] = true; });
    var effectAccountIds = Object.keys(accountIds);
    for (var ea = 0; ea < effectAccountIds.length; ea++) {
      var accountId = effectAccountIds[ea];
      if ((effectBalances[paymentId] && effectBalances[paymentId][accountId] || 0) !==
          (paymentBalances[paymentId][accountId] || 0)) {
        return { error: "Backup shop payment effects do not match payment " + paymentId + "." };
      }
    }
  }

  var historyRows = [];
  for (var h = 0; h < backup.shopLedgerHistory.length; h++) {
    var history = backup.shopLedgerHistory[h];
    if (!history || !history.row || history.row.length !== SHOP_LEDGER_HISTORY_HEADERS.length ||
        !history.row[0] || !shopMap[String(history.row[1])] ||
        (history.shopId && String(history.shopId) !== String(history.row[1]))) {
      return { error: "Backup shop history #" + (h + 1) + " is malformed or has no matching shop." };
    }
    historyRows.push(history.row);
  }

  var operationRows = [];
  var operationIds = {};
  for (var o = 0; o < backup.shopLedgerOperations.length; o++) {
    var operation = backup.shopLedgerOperations[o];
    var operationRow = operation && operation.row;
    if (!operationRow || operationRow.length !== SHOP_LEDGER_OPERATION_HEADERS.length ||
        !operationRow[0] || !operationRow[3] || !walletSet[String(operationRow[3])] ||
        (operation.walletId && String(operation.walletId) !== String(operationRow[3]))) {
      return { error: "Backup shop operation #" + (o + 1) + " is malformed or outside your wallet access." };
    }
    if (operationIds[String(operationRow[0])]) return { error: "Backup contains duplicate shop request ID " + operationRow[0] + "." };
    if (["PROCESSING", "COMPLETE", "RECONCILIATION_REQUIRED", "FAILED"].indexOf(String(operationRow[4])) === -1) {
      return { error: "Backup shop operation " + operationRow[0] + " has an invalid status." };
    }
    try { JSON.parse(String(operationRow[2])); } catch (error3) { return { error: "Backup shop operation " + operationRow[0] + " has malformed payload data." }; }
    operationIds[String(operationRow[0])] = true;
    operationRows.push(operationRow);
  }
  // Chronology: opening + active markets - active payments must never go
  // negative on any date (a payment cannot predate the market it pays for).
  var shopOpening = {};
  shopRows.forEach(function (row) { shopOpening[String(row[0])] = openingAmountCents_(row[6]); });
  var timelineByShop = {};
  marketData.rows.forEach(function (row) {
    if (row[5] !== SHOP_LEDGER_ACTIVE) return;
    var sid = String(row[1]);
    if (!timelineByShop[sid]) timelineByShop[sid] = { markets: [], payments: [] };
    timelineByShop[sid].markets.push({ date: String(row[2]), totalCents: toCents_(row[4]) });
  });
  paymentData.rows.forEach(function (row) {
    if (row[5] !== SHOP_LEDGER_ACTIVE) return;
    var sid = String(row[1]);
    if (!timelineByShop[sid]) timelineByShop[sid] = { markets: [], payments: [] };
    timelineByShop[sid].payments.push({ date: String(row[2]), totalCents: toCents_(row[4]) });
  });
  var timelineShopIds = Object.keys(timelineByShop);
  for (var ts = 0; ts < timelineShopIds.length; ts++) {
    var tShopId = timelineShopIds[ts];
    if (!shopLedgerTimelineOk_(shopOpening[tShopId] || 0,
        timelineByShop[tShopId].markets, timelineByShop[tShopId].payments)) {
      return { error: "Backup shop " + tShopId + " outstanding goes negative on some date (payment before market)." };
    }
  }
  return {
    skip: false,
    walletIds: walletIds,
    shops: shopRows,
    markets: marketData.rows,
    payments: paymentData.rows,
    history: historyRows,
    operations: operationRows,
    shopMap: shopMap,
    paymentWallets: paymentWallets,
    paymentBalances: paymentBalances,
  };
}

function restoreShopLedgerBackup_(validation) {
  if (!validation || validation.skip) return { restored: 0 };
  // V2: shop data is stored per wallet spreadsheet. Auto-restore is intentionally unsupported
  // here because wallet sheets live in separate spreadsheets. Export is supported; restore must
  // be implemented as a manifest-driven per-wallet operation with strict target validation.
  return { restored: 0, manualRequired: true };
}

// ----------------- ACCOUNT BACKUP SHAPING -----------------

// An account named in a backup may not exist in the live registry yet (the
// backup carries its own account rows), so validation accepts an id that appears
// either in the wallet's live accounts or in the payload's own account rows.
function accountKnownInWallet_(walletId, accountId, backupAccountsByWallet) {
  if (isValidAccountForWallet_(walletId, accountId)) return true;
  var m = backupAccountsByWallet && backupAccountsByWallet[String(walletId || "")];
  return !!(m && m[String(accountId || "")]);
}

// Validates the optional account portion of a backup without mutating anything.
//   { skip: true }   the backup carries no account data -> leave the registry alone
//   { error: "..." } payload is unusable
//   { skip: false, typeRows, acctRows, restoreTypes } valid
//
// Account types are global config, so only a full Admin may overwrite them; a
// non-Admin restore may still keep accounts that reference types that already
// exist. Financial accounts are scoped to the caller's wallets.
function validateAccountsBackup_(backup, scopeIds, isFullAdmin) {
  if (backup && backup.accountTypes !== undefined && backup.accountTypes !== null && !Array.isArray(backup.accountTypes)) {
    return { error: "Backup accountTypes section is malformed (not an array)." };
  }
  if (backup && backup.financialAccounts !== undefined && backup.financialAccounts !== null && !Array.isArray(backup.financialAccounts)) {
    return { error: "Backup financialAccounts section is malformed (not an array)." };
  }
  var typeRows = backup && Array.isArray(backup.accountTypes) ? backup.accountTypes : null;
  var acctRows = backup && Array.isArray(backup.financialAccounts) ? backup.financialAccounts : null;
  if (typeRows === null && acctRows === null) return { skip: true };

  var liveTypes = {};
  accountTypeRows_().forEach(function (t) { liveTypes[String(t.AccountTypeID)] = true; });
  var payloadTypes = {};
  var seenType = {};
  var newTypes = false;
  for (var i = 0; i < (typeRows || []).length; i++) {
    var t = typeRows[i];
    if (!t || !t[0]) return { error: "Backup account type #" + (i + 1) + " has no id." };
    if (seenType[String(t[0])]) return { error: "Duplicate account type id in backup (" + t[0] + ")." };
    seenType[String(t[0])] = true;
    var tStatus = String(t[6] || "");
    if (tStatus && tStatus !== ACCOUNT_STATUS_ACTIVE && tStatus !== ACCOUNT_STATUS_INACTIVE) {
      return { error: "Backup account type " + t[0] + " has an invalid status (" + tStatus + ")." };
    }
    payloadTypes[String(t[0])] = true;
    if (!liveTypes[String(t[0])]) newTypes = true;
  }
  if (newTypes && !isFullAdmin) {
    return { error: "Backup adds account types, which only an Admin can restore." };
  }

  var backupAccountsByWallet = {};
  // Account IDs are unique WITHIN a wallet, not globally (two wallets can each
  // have a legacy "Cash" account), so check duplicates per (wallet, accountId).
  for (var j = 0; j < (acctRows || []).length; j++) {
    var a = acctRows[j];
    if (!a || !a[0]) return { error: "Backup account #" + (j + 1) + " has no id." };
    var wid = String(a[1] || "");
    if (!wid) return { error: "Backup account " + a[0] + " has no wallet." };
    if (!backupAccountsByWallet[wid]) backupAccountsByWallet[wid] = {};
    if (backupAccountsByWallet[wid][String(a[0])]) {
      return { error: "Duplicate account id in backup (" + a[0] + " in wallet " + wid + ")." };
    }
    if (scopeIds.indexOf(wid) === -1) {
      return { error: "Backup account " + a[0] + " is in a wallet outside your access." };
    }
    var typeId = String(a[2] || "");
    if (typeId && !liveTypes[typeId] && !payloadTypes[typeId]) {
      return { error: "Backup account " + a[0] + " references an account type not present in this backup (" + typeId + ")." };
    }
    var aStatus = String(a[6] || "");
    if (aStatus && aStatus !== ACCOUNT_STATUS_ACTIVE && aStatus !== ACCOUNT_STATUS_INACTIVE) {
      return { error: "Backup account " + a[0] + " has an invalid status (" + aStatus + ")." };
    }
    if (!Array.isArray(a)) return { error: "Backup account " + a[0] + " row is malformed." };
    if (isNaN(openingAmountCents_(a[5]))) {
      return { error: "Backup account " + a[0] + " has an invalid opening balance." };
    }
    var acctWallet = getWalletById_(wid);
    if (a[4] && acctWallet && String(a[4]) !== String(acctWallet.Currency)) {
      return { error: "Backup account " + a[0] + " currency does not match its wallet currency." };
    }
    backupAccountsByWallet[wid][String(a[0])] = true;
  }

  return {
    skip: false, acctRows: acctRows || [],
    typeRows: typeRows || [], restoreTypes: isFullAdmin && !!(typeRows && typeRows.length),
    backupAccountsByWallet: backupAccountsByWallet,
  };
}

// V2 exports raw row arrays; legacy/object-shaped backups wrap them in { row: [...] }.
// Accept both so a V2 getBackupData payload can always be restored by importBackup.
function backupRow_(item) {
  return Array.isArray(item) ? item : (item && item.row);
}

function validateSavingsBackup_(backup, accessIds, backupAccountsByWallet) {
  var sectionKeys = ["savingsPlans", "savingsGroupMembers", "savingsGroupObligations",
    "savingsGroupRounds", "savingsFixedInstallments", "savingsFlexDeposits", "savingsFlexWithdrawals"];
  var anyPresent = sectionKeys.some(function (k) { return backup && backup[k] !== undefined && backup[k] !== null; });
  if (!anyPresent) return { skip: true };
  // A present-but-non-array section is malformed, never "empty": treating
  // e.g. savingsFlexDeposits:"corrupt" as [] silently wiped live deposits.
  for (var sk = 0; sk < sectionKeys.length; sk++) {
    if (backup[sectionKeys[sk]] !== undefined && backup[sectionKeys[sk]] !== null &&
        !Array.isArray(backup[sectionKeys[sk]])) {
      return { error: "Backup " + sectionKeys[sk] + " section is malformed (not an array)." };
    }
  }
  if (!Array.isArray(backup.savingsPlans)) {
    return { error: "Backup savings section is incomplete (savingsPlans missing)." };
  }
  var planRows = backup.savingsPlans.map(backupRow_);

  function nonNegCents_(v) {
    if (v === "" || v === null || v === undefined) return 0;
    var c = toCents_(v);
    return isNaN(c) || c < 0 || c > maxAmountCents_() ? NaN : c;
  }
  function posInt_(v) {
    var n = Number(v);
    return Number.isInteger(n) && n > 0 ? n : NaN;
  }

  var planById = {};
  var normalizedPlans = [];
  for (var i = 0; i < planRows.length; i++) {
    var row = planRows[i];
    if (!Array.isArray(row) || !row[0]) return { error: "Backup contains a savings plan without a PlanID." };
    var planId = String(row[0]);
    if (planById[planId]) return { error: "Backup contains duplicate savings plan ID " + planId + "." };
    var walletId = String(row[3] || "");
    if (!walletId) return { error: "Backup savings plan " + planId + " has no wallet." };
    if (accessIds.indexOf(walletId) === -1) {
      return { error: "Backup savings plan " + planId + " is in a wallet outside the restore scope." };
    }
    var wallet = getWalletById_(walletId);
    if (!wallet) return { error: "Backup savings plan " + planId + " wallet does not exist." };
    var type = String(row[1] || "").toUpperCase();
    if (!savingsValidType_(type)) {
      return { error: "Backup savings plan " + planId + " has an invalid type." };
    }
    if (!row[2] || !String(row[2]).trim()) return { error: "Backup savings plan " + planId + " has no name." };
    if (!accountKnownInWallet_(walletId, row[4], backupAccountsByWallet)) {
      return { error: "Backup savings plan " + planId + " has an invalid account for its wallet." };
    }
    if (String(row[5] || "") !== String(wallet.Currency)) {
      return { error: "Backup savings plan " + planId + " currency does not match its wallet currency." };
    }
    if (!isValidTransactionDate_(normDateStr_(row[6]))) {
      return { error: "Backup savings plan " + planId + " has an invalid start date." };
    }
    var planStatus = String(row[7] || "ACTIVE").toUpperCase();
    if (planStatus !== "ACTIVE" && planStatus !== "CLOSED") {
      return { error: "Backup savings plan " + planId + " has an invalid status (" + row[7] + ")." };
    }
    if (isNaN(nonNegCents_(row[14])) || isNaN(nonNegCents_(row[19])) || isNaN(nonNegCents_(row[24]))) {
      return { error: "Backup savings plan " + planId + " has an invalid amount." };
    }
    if (type === "GROUP") {
      if (row[13] !== "" && row[13] != null && isNaN(posInt_(row[13]))) return { error: "Backup savings plan " + planId + " has an invalid member count." };
      if (row[16] !== "" && row[16] != null && isNaN(posInt_(row[16]))) return { error: "Backup savings plan " + planId + " has an invalid round count." };
    }
    if (type === "FIXED" && row[20] !== "" && row[20] != null && isNaN(posInt_(row[20]))) {
      return { error: "Backup savings plan " + planId + " has an invalid duration." };
    }
    var normalizedPlan = backupSafeRow_(row.slice());
    normalizedPlan[1] = type;
    normalizedPlan[7] = planStatus;
    planById[planId] = { row: normalizedPlan, walletId: walletId, type: type, startDate: normDateStr_(row[6]) };
    normalizedPlans.push(normalizedPlan);
  }

  var childDefs = [
    ["savingsGroupMembers", "group member", "members"],
    ["savingsGroupObligations", "group obligation", "obligations"],
    ["savingsGroupRounds", "group round", "rounds"],
    ["savingsFixedInstallments", "fixed installment", "installments"],
    ["savingsFlexDeposits", "flex deposit", "deposits"],
    ["savingsFlexWithdrawals", "flex withdrawal", "withdrawals"],
  ];
  var children = { members: [], obligations: [], rounds: [], installments: [], deposits: [], withdrawals: [] };
  var memberIdsByPlan = {};
  var flexTotals = {}; // planId -> {dep, wd}
  var obligationPaidByRound = {}; // planId|round -> cents

  for (var c = 0; c < childDefs.length; c++) {
    var list = Array.isArray(backup[childDefs[c][0]]) ? backup[childDefs[c][0]] : [];
    var seenChild = {};
    for (var j = 0; j < list.length; j++) {
      var crow = backupRow_(list[j]);
      var label = childDefs[c][1];
      if (!Array.isArray(crow) || !crow[0]) return { error: "Backup " + label + " #" + (j + 1) + " has no id." };
      var childId = String(crow[0]);
      if (seenChild[childId]) return { error: "Backup contains duplicate " + label + " ID " + childId + "." };
      seenChild[childId] = true;
      var plan = planById[String(crow[1])];
      if (!plan) {
        return { error: "Backup " + label + " row " + childId + " refers to a plan not in this backup." };
      }
      var nrow = backupSafeRow_(crow.slice());
      var field = childDefs[c][2];

      if (field === "members") {
        if (plan.type !== "GROUP") return { error: "Backup group member " + childId + " belongs to a non-group plan." };
        if (!crow[2] || !String(crow[2]).trim()) return { error: "Backup group member " + childId + " has no name." };
        if (crow[3] !== "" && crow[3] != null && isNaN(posInt_(crow[3]))) return { error: "Backup group member " + childId + " has an invalid order." };
        var mStatus = String(crow[4] || "ACTIVE").toUpperCase();
        if (["ACTIVE", "INACTIVE", "REMOVED"].indexOf(mStatus) === -1) return { error: "Backup group member " + childId + " has an invalid status." };
        nrow[4] = mStatus;
        if (!memberIdsByPlan[String(crow[1])]) memberIdsByPlan[String(crow[1])] = {};
        memberIdsByPlan[String(crow[1])][childId] = true;
      } else if (field === "obligations") {
        if (plan.type !== "GROUP") return { error: "Backup group obligation " + childId + " belongs to a non-group plan." };
        if (isNaN(posInt_(crow[2]))) return { error: "Backup group obligation " + childId + " has an invalid round." };
        if (!memberIdsByPlan[String(crow[1])] || !memberIdsByPlan[String(crow[1])][String(crow[3])]) {
          return { error: "Backup group obligation " + childId + " refers to a member not in this backup." };
        }
        var reqC = nonNegCents_(crow[5]), paidC = nonNegCents_(crow[6]);
        if (isNaN(reqC) || isNaN(paidC)) return { error: "Backup group obligation " + childId + " has an invalid amount." };
        if (paidC > reqC) return { error: "Backup group obligation " + childId + " paid amount exceeds required amount." };
        if (crow[4] && !isValidTransactionDate_(normDateStr_(crow[4]))) return { error: "Backup group obligation " + childId + " has an invalid due date." };
        // Recalculate derived fields; never trust stored Balance/Status.
        nrow[5] = amountOf_(reqC); nrow[6] = amountOf_(paidC);
        nrow[7] = amountOf_(reqC - paidC);
        nrow[8] = reqC > 0 && paidC >= reqC ? "PAID" : paidC > 0 ? "PARTIAL" : "UNPAID";
        var oKey = String(crow[1]) + "|" + String(crow[2]);
        obligationPaidByRound[oKey] = (obligationPaidByRound[oKey] || 0) + paidC;
      } else if (field === "rounds") {
        if (plan.type !== "GROUP") return { error: "Backup group round " + childId + " belongs to a non-group plan." };
        if (isNaN(posInt_(crow[2]))) return { error: "Backup group round " + childId + " has an invalid round number." };
        if (crow[3] && (!memberIdsByPlan[String(crow[1])] || !memberIdsByPlan[String(crow[1])][String(crow[3])])) {
          return { error: "Backup group round " + childId + " recipient is not a member in this backup." };
        }
        var expC = nonNegCents_(crow[4]), colC = nonNegCents_(crow[5]), payC = nonNegCents_(crow[7]);
        if (isNaN(expC) || isNaN(colC) || isNaN(payC)) return { error: "Backup group round " + childId + " has an invalid amount." };
        var rStatus = String(crow[9] || "UNPAID").toUpperCase();
        if (["UNPAID", "PARTIAL", "PAID", "PENDING", "COLLECTING", "ACTIVE", "OPEN", "CLOSED"].indexOf(rStatus) === -1) {
          return { error: "Backup group round " + childId + " has an invalid status." };
        }
        if (payC > colC && colC > 0) return { error: "Backup group round " + childId + " payout exceeds collected amount." };
        if (rStatus === "PAID" && payC <= 0) return { error: "Backup group round " + childId + " is PAID with no payout amount." };
        if (crow[8] && !isValidTransactionDate_(normDateStr_(crow[8]))) return { error: "Backup group round " + childId + " has an invalid payout date." };
        if (crow[8] && normDateStr_(crow[8]) < plan.startDate) return { error: "Backup group round " + childId + " payout date is before the plan start." };
        nrow[4] = amountOf_(expC); nrow[7] = amountOf_(payC); nrow[9] = rStatus;
        // Collected recalculated below from obligations when present.
        nrow[5] = amountOf_(colC);
      } else if (field === "installments") {
        if (plan.type !== "FIXED") return { error: "Backup fixed installment " + childId + " belongs to a non-fixed plan." };
        if (isNaN(posInt_(crow[2]))) return { error: "Backup fixed installment " + childId + " has an invalid number." };
        var iReq = nonNegCents_(crow[4]), iAct = nonNegCents_(crow[5]);
        if (isNaN(iReq) || isNaN(iAct)) return { error: "Backup fixed installment " + childId + " has an invalid amount." };
        if (iAct > iReq && iReq > 0) return { error: "Backup fixed installment " + childId + " actual amount exceeds required amount." };
        if (crow[3] && !isValidTransactionDate_(normDateStr_(crow[3]))) return { error: "Backup fixed installment " + childId + " has an invalid due date." };
        nrow[4] = amountOf_(iReq); nrow[5] = amountOf_(iAct);
        nrow[7] = iReq > 0 && iAct >= iReq ? "PAID" : iAct > 0 ? "PARTIAL" : "UNPAID";
      } else { // flex deposits / withdrawals
        if (plan.type !== "FLEXIBLE") return { error: "Backup " + label + " " + childId + " belongs to a non-flexible plan." };
        var amtC = toCents_(crow[2]);
        if (isNaN(amtC) || amtC <= 0 || amtC > maxAmountCents_()) return { error: "Backup " + label + " " + childId + " has an invalid amount." };
        if (!isValidTransactionDate_(normDateStr_(crow[3]))) return { error: "Backup " + label + " " + childId + " has an invalid date." };
        if (normDateStr_(crow[3]) < plan.startDate) return { error: "Backup " + label + " " + childId + " date is before the plan start." };
        if (String(crow[4] || "") !== plan.walletId) return { error: "Backup " + label + " " + childId + " wallet does not match its plan wallet." };
        if (!accountKnownInWallet_(plan.walletId, crow[5], backupAccountsByWallet)) {
          return { error: "Backup " + label + " " + childId + " has an invalid account for its wallet." };
        }
        nrow[2] = amountOf_(amtC);
        if (!flexTotals[String(crow[1])]) flexTotals[String(crow[1])] = { dep: 0, wd: 0 };
        if (field === "deposits") flexTotals[String(crow[1])].dep += amtC;
        else flexTotals[String(crow[1])].wd += amtC;
      }
      children[field].push(nrow);
    }
  }

  var flexPlanIds = Object.keys(flexTotals);
  for (var f = 0; f < flexPlanIds.length; f++) {
    var ft = flexTotals[flexPlanIds[f]];
    if (ft.wd > ft.dep) {
      return { error: "Backup savings plan " + flexPlanIds[f] + " withdrawals exceed deposits." };
    }
  }
  // Recalculate round Collected from obligation payments when obligations
  // for that round travel with the backup; then re-check payout <= collected.
  children.rounds.forEach(function (rrow) {
    var key = String(rrow[1]) + "|" + String(rrow[2]);
    if (obligationPaidByRound[key] !== undefined) rrow[5] = amountOf_(obligationPaidByRound[key]);
  });
  for (var rr = 0; rr < children.rounds.length; rr++) {
    var roundRow = children.rounds[rr];
    if (toCents_(roundRow[7]) > toCents_(roundRow[5]) && toCents_(roundRow[5]) > 0) {
      return { error: "Backup group round " + roundRow[0] + " payout exceeds collected amount." };
    }
    if (String(roundRow[9]).toUpperCase() === "PAID" && toCents_(roundRow[7]) > toCents_(roundRow[5])) {
      return { error: "Backup group round " + roundRow[0] + " payout exceeds collected amount." };
    }
  }
  return { skip: false, planRows: normalizedPlans, children: children };
}

function _backupSheetSnapshot_(sheet, headers) {
  return {
    sheet: sheet,
    headers: headers.slice(),
    rows: sheet.getLastRow() >= 2 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length).getValues() : []
  };
}
function _backupRestoreSheet_(sheet, headers, rows) {
  ensureSheetWithHeaders_(sheet.getParent(), sheet.getName(), headers);
  // re-fetch after ensure (in case structure changed)
  var sh = sheet.getParent().getSheetByName(sheet.getName());
  wipeRows_(sh, 2);
  if (rows && rows.length) {
    var normalized = rows.map(function(r){
      var out = [];
      for (var i=0;i<headers.length;i++) {
        var cell = r && r[i] !== undefined ? r[i] : '';
        // Formula-injection guard on every restored string cell.
        out.push(typeof cell === 'string' ? spreadsheetSafeText_(cell) : cell);
      }
      return out;
    });
    sh.getRange(2, 1, normalized.length, headers.length).setValues(normalized);
  }
  return sh;
}
function _backupRollback_(snapshots) {
  for (var i = snapshots.length - 1; i >= 0; i--) {
    var s = snapshots[i];
    try { _backupRestoreSheet_(s.sheet, s.headers, s.rows); } catch (e) {}
  }
}

function _backupTxRows_(transactions) {
  return (Array.isArray(transactions) ? transactions : []).map(function (t) {
    return backupSafeRow_([t.ID||'', t.Date||'', t.Type||'', t.Currency||'', t.Account||'', t.SourceCategory||'', t.WhereVendor||'', t.Description||'', amountOf_(centsOf_(t.Amount)), t.Note||'', t.User||'', t.Timestamp || t.CreatedAt || '']);
  });
}

function validateBackupTransactions_(transactions, requestedWalletIds, backupAccountsByWallet) {
  var byId = {};
  for (var i = 0; i < transactions.length; i++) {
    var tx = transactions[i] || {};
    var where = "Transaction #" + (i + 1) + (tx.ID ? " (ID " + tx.ID + ")" : "");
    var txWid = String(tx.WalletID || '').trim();
    if (!txWid || requestedWalletIds.indexOf(txWid) === -1) {
      return { error: where + " points to an out-of-scope/missing wallet." };
    }
    if (!tx.ID) return { error: where + ": ID is missing." };
    if (byId[String(tx.ID)]) return { error: where + ": duplicate transaction ID in backup." };
    byId[String(tx.ID)] = tx;
    if (!isValidTransactionDate_(tx.Date)) return { error: where + ": invalid date." };
    if (VALID_STORED_TXN_TYPES.indexOf(tx.Type) === -1) return { error: where + ": unknown type (" + tx.Type + ")." };
    if (!isValidAmount_(tx.Amount)) return { error: where + ": amount must be greater than zero." };
    var wallet = getWalletById_(txWid);
    if (!wallet) return { error: where + ": wallet does not exist." };
    if (String(tx.Currency || "") !== String(wallet.Currency)) {
      return { error: where + ": currency (" + tx.Currency + ") does not match wallet currency (" + wallet.Currency + ")." };
    }
    if (!accountKnownInWallet_(txWid, tx.Account, backupAccountsByWallet)) {
      return { error: where + ": unknown account for its wallet (" + tx.Account + ")." };
    }
  }
  // Transfer/bank-op pairs must be complete within the restore scope:
  // restoring one side only would create or destroy money.
  for (var j = 0; j < transactions.length; j++) {
    var t = transactions[j];
    if (t.Type !== "Transfer Out" && t.Type !== "Transfer In") continue;
    var id = String(t.ID);
    var counterpartId = null;
    if (/_OUT$/.test(id)) counterpartId = id.replace(/_OUT$/, "_IN");
    else if (/_IN$/.test(id)) counterpartId = id.replace(/_IN$/, "_OUT");
    else if (/_1$/.test(id)) counterpartId = id.replace(/_1$/, "_2");
    else if (/_2$/.test(id)) counterpartId = id.replace(/_2$/, "_1");
    if (!counterpartId) return { error: "Transfer transaction " + id + " has no recognizable pair ID." };
    var other = byId[counterpartId];
    if (!other) {
      return { error: "Transfer transaction " + id + " is missing its counterpart " + counterpartId +
        " in this backup/scope; include both wallets or remove the pair." };
    }
    var expectedType = t.Type === "Transfer Out" ? "Transfer In" : "Transfer Out";
    if (other.Type !== expectedType) return { error: "Transfer pair " + id + "/" + counterpartId + " has mismatched types." };
    if (String(other.Date) !== String(t.Date)) return { error: "Transfer pair " + id + "/" + counterpartId + " has mismatched dates." };
    if (String(other.Currency) === String(t.Currency) && toCents_(other.Amount) !== toCents_(t.Amount)) {
      return { error: "Same-currency transfer pair " + id + "/" + counterpartId + " has unequal amounts." };
    }
  }
  return { byId: byId };
}

function validateLoanEffectsInBackup_(parsed, txById) {
  var loans = Array.isArray(parsed.loans) ? parsed.loans : [];
  function checkEffect_(effectId, expectedType, amount, walletId, account, label) {
    var tx = txById[effectId];
    if (!tx) return label + " is missing its wallet effect row " + effectId + ".";
    if (tx.Type !== expectedType) return label + " effect row " + effectId + " has wrong type (" + tx.Type + ").";
    if (toCents_(tx.Amount) !== toCents_(amount)) return label + " effect row " + effectId + " amount does not match.";
    if (String(tx.WalletID) !== String(walletId)) return label + " effect row " + effectId + " is in the wrong wallet.";
    if (String(tx.Account) !== String(account)) return label + " effect row " + effectId + " is on the wrong account.";
    return null;
  }
  for (var i = 0; i < loans.length; i++) {
    var l = loans[i];
    var cancelled = String(l.status || "").toUpperCase() === "CANCELLED";
    var loanType = String(l.type || "").toUpperCase();
    if (cancelled) {
      if (txById["L_" + l.id]) return "Cancelled loan " + l.id + " still carries a wallet effect row.";
      continue;
    }
    var err = checkEffect_("L_" + l.id, loanType === "GIVEN" ? "Loan Out" : "Loan In",
      l.amount, l.walletId, l.account, "Loan " + l.id);
    if (err) return err;
  }
  var loanById = {};
  loans.forEach(function (l) { loanById[String(l.id)] = l; });
  var payments = Array.isArray(parsed.loanPayments) ? parsed.loanPayments : [];
  for (var j = 0; j < payments.length; j++) {
    var pay = payments[j];
    var parent = loanById[String(pay.loanId)];
    if (parent && String(parent.status || "").toUpperCase() === "CANCELLED") continue;
    var pType = String(pay.type || "").toUpperCase();
    var pErr = checkEffect_("P_" + pay.id, pType === "RECEIVED" ? "Loan Repaid" : "Loan Payment",
      pay.amount, pay.walletId, pay.account, "Loan payment " + pay.id);
    if (pErr) return pErr;
  }
  var additions = Array.isArray(parsed.loanAdditions) ? parsed.loanAdditions : [];
  for (var k = 0; k < additions.length; k++) {
    var add = additions[k];
    var aParent = loanById[String(add.loanId)];
    if (!aParent || String(aParent.status || "").toUpperCase() === "CANCELLED") continue;
    var aType = String(aParent.type || "").toUpperCase();
    var aErr = checkEffect_("A_" + add.id, aType === "GIVEN" ? "Loan Out" : "Loan In",
      add.amount, add.walletId, add.account, "Loan addition " + add.id);
    if (aErr) return aErr;
  }
  return null;
}

function importBackup(backup, adminUsername) {
  setupDatabase();
  var permErr = requirePermission_(adminUsername, "BACKUP_RESTORE");
  if (permErr) return permErr;
  var parsed = backup;
  try { if (typeof backup === 'string') parsed = JSON.parse(backup); } catch(e) { parsed = backup; }
  if (!parsed || parsed.version !== '2.0-v2' || parsed.model !== 'master+per-wallet') {
    return err_("V2 restore blocked: invalid/legacy backup format. Use a V2 master+per-wallet manifest backup.", "INVALID_BACKUP_FORMAT");
  }

  var admin = getUserRecord_(adminUsername);
  var isFullAdmin = admin && admin.Role === 'Admin';
  var scopeIds = (isFullAdmin ? getAllWalletIds_() : getUserWalletAccess_(admin)).filter(function(id){
    var w = getWalletById_(id);
    // Full Admin backup includes Archived wallets, so Admin restore must be
    // able to write them back (wallet stays Archived; no reactivation and
    // no new transactions become possible). Non-Admin scope stays Active.
    return w && (isFullAdmin
      ? (String(w.Status) === 'Active' || String(w.Status) === 'Archived')
      : String(w.Status) === 'Active');
  });
  var requestedWalletIds = Array.isArray(parsed.scopeWalletIds) ? parsed.scopeWalletIds.map(function(x){ return String(x||'').trim(); }).filter(Boolean) : [];
  if (!requestedWalletIds.length) {
    // fallback: infer from payload wallets/transactions
    var inferred = {};
    (Array.isArray(parsed.wallets) ? parsed.wallets : []).forEach(function(w){ if (w && w.WalletID) inferred[String(w.WalletID)] = true; });
    (Array.isArray(parsed.transactions) ? parsed.transactions : []).forEach(function(t){ if (t && t.WalletID) inferred[String(t.WalletID)] = true; });
    requestedWalletIds = Object.keys(inferred);
  }
  if (!requestedWalletIds.length) return err_("V2 restore blocked: backup has no wallet scope.", "BACKUP_SCOPE_MISSING");

  for (var i=0;i<requestedWalletIds.length;i++) {
    var wid = requestedWalletIds[i];
    if (scopeIds.indexOf(wid) === -1) return err_("V2 restore blocked: wallet is outside your access/scope (" + wid + ").", "WALLET_ACCESS_DENIED");
    var w = getWalletById_(wid);
    if (!w) return err_("V2 restore blocked: target wallet not found in master registry (" + wid + ").", "WALLET_NOT_FOUND");
    if (String(w.Status) !== 'Active' && !(isFullAdmin && String(w.Status) === 'Archived')) return err_("V2 restore blocked: target wallet is not Active (" + wid + ", status " + w.Status + "). Only an Admin may restore into an Archived wallet (it remains Archived).", "WALLET_NOT_ACTIVE");
    if (!String(w.SpreadsheetID || '').trim()) return err_("V2 restore blocked: target wallet spreadsheet is missing (" + wid + ").", "WALLET_SPREADSHEET_MISSING");
  }

  // Strict target verification: if backup carries wallet registry rows,
  // require SpreadsheetID match — UNLESS a full Admin explicitly opted in
  // to remapping (disaster recovery into a brand-new Drive setup, where
  // the same WalletIDs exist but point at newly provisioned spreadsheets).
  // Remap never creates wallets and never changes WalletID/currency: data
  // is written to the target registry's spreadsheet for that WalletID.
  // The flag must come from the Admin UI checkbox; a non-Admin (or a
  // smuggled flag without Admin role) still gets TARGET_MISMATCH.
  var allowSpreadsheetRemap = parsed.allowSpreadsheetRemap === true && isFullAdmin;
  var remappedWalletIds = [];
  var targetSpreadsheetByWallet = {};
  requestedWalletIds.forEach(function (wid) {
    var tw = getWalletById_(wid);
    if (tw) targetSpreadsheetByWallet[wid] = {
      SpreadsheetID: String(tw.SpreadsheetID || ''),
      DriveFileID: String(tw.DriveFileID || ''),
      FolderID: String(tw.FolderID || '')
    };
  });
  var backupWallets = Array.isArray(parsed.wallets) ? parsed.wallets : [];
  for (var bw=0; bw<backupWallets.length; bw++) {
    var bwr = backupWallets[bw];
    if (!bwr || !bwr.WalletID) continue;
    if (requestedWalletIds.indexOf(String(bwr.WalletID)) === -1) continue;
    var liveW = getWalletById_(String(bwr.WalletID));
    if (bwr.Currency && String(bwr.Currency) !== String(liveW.Currency)) {
      return err_("V2 restore blocked: backup wallet currency (" + bwr.Currency + ") does not match target wallet " + bwr.WalletID + " (" + liveW.Currency + "). Remap cannot change currency.", "TARGET_MISMATCH");
    }
    var backupSpreadsheetId = String(bwr.SpreadsheetID || '').trim();
    if (backupSpreadsheetId && String(liveW.SpreadsheetID || '').trim() !== backupSpreadsheetId) {
      if (!allowSpreadsheetRemap) {
        return err_("V2 restore blocked: backup wallet SpreadsheetID does not match target master registry for " + bwr.WalletID + ". Restore into the correct V2 target, or (Admin only) confirm spreadsheet remapping for a new Drive setup.", "TARGET_MISMATCH");
      }
      remappedWalletIds.push(String(bwr.WalletID));
    }
  }

  // Section completeness gate: a section the exporter could not fully read
  // (missing permission / per-wallet read error) must never be applied —
  // its empty payload would wipe live data. Legacy backups without
  // sectionStatus keep the old behaviour for present sections.
  var sectionGate = [
    ["transactions", ["transactions"]],
    ["loans", ["loans", "loanPayments", "loanAdditions"]],
    ["savings", ["savingsPlans", "savingsGroupMembers", "savingsGroupObligations", "savingsGroupRounds", "savingsFixedInstallments", "savingsFlexDeposits", "savingsFlexWithdrawals"]],
    ["shop", ["shopLedgers", "shopMarkets", "shopPayments", "shopLedgerHistory", "shopLedgerOperations"]],
    ["accounts", ["accountTypes", "financialAccounts"]],
  ];
  for (var sg = 0; sg < sectionGate.length; sg++) {
    var sectionName = sectionGate[sg][0];
    var sectionKeys = sectionGate[sg][1];
    var anyKeyPresent = sectionKeys.some(function (k) { return parsed[k] !== undefined && parsed[k] !== null; });
    if (anyKeyPresent && backupSectionComplete_(parsed, sectionName) === false) {
      var reason = parsed.sectionStatus && parsed.sectionStatus[sectionName] && parsed.sectionStatus[sectionName].reason;
      return err_("V2 restore blocked: backup " + sectionName + " section is incomplete" +
        (reason ? " (" + reason + ")" : "") + "; re-export with full access instead of restoring a partial section.", "INCOMPLETE_BACKUP_SECTION");
    }
  }
  if (!Array.isArray(parsed.transactions)) return err_("V2 restore blocked: transactions payload missing/invalid.", "INVALID_BACKUP");

  // Validate optional scoped sections using existing validators where safe.
  var accountsVal = validateAccountsBackup_(parsed, requestedWalletIds, isFullAdmin);
  if (accountsVal.error) return err_("V2 restore blocked: " + accountsVal.error, "INVALID_BACKUP");
  var txVal = validateBackupTransactions_(parsed.transactions, requestedWalletIds, accountsVal.backupAccountsByWallet || {});
  if (txVal.error) return err_("V2 restore blocked: " + txVal.error, "INVALID_BACKUP");
  var loanVal = validateLoanBackup_(parsed.loans, parsed.loanPayments, parsed.loanAdditions, adminUsername, {}, accountsVal.backupAccountsByWallet || {});
  if (loanVal.error) return err_("V2 restore blocked: " + loanVal.error, "INVALID_BACKUP");
  var savingsVal = validateSavingsBackup_(parsed, requestedWalletIds, accountsVal.backupAccountsByWallet || {});
  if (savingsVal.error) return err_("V2 restore blocked: " + savingsVal.error, "INVALID_BACKUP");
  var shopVal = validateShopLedgerBackup_(parsed, adminUsername, accountsVal.backupAccountsByWallet || {});
  if (shopVal.error) return err_("V2 restore blocked: " + shopVal.error, "INVALID_BACKUP");
  // Out-of-scope rows are an error, never silently dropped with SUCCESS.
  if (!loanVal.skip) {
    var loanScopeIds = Object.keys(loanVal.loanWalletIds || {});
    for (var ls = 0; ls < loanScopeIds.length; ls++) {
      if (requestedWalletIds.indexOf(loanScopeIds[ls]) === -1) {
        return err_("V2 restore blocked: backup loans belong to wallet " + loanScopeIds[ls] + " which is outside the restore scope.", "INVALID_BACKUP_SCOPE");
      }
    }
    // Loan wallet-effect reconciliation: every non-cancelled loan/payment/
    // addition must carry its L_/P_/A_ effect row, cancelled loans none.
    var effectErr = validateLoanEffectsInBackup_(parsed, txVal.byId);
    if (effectErr) return err_("V2 restore blocked: " + effectErr, "INVALID_BACKUP");
  }
  if (!shopVal.skip) {
    var shopWalletIdsInBackup = {};
    Object.keys(shopVal.shopMap || {}).forEach(function (sid) { shopWalletIdsInBackup[shopVal.shopMap[sid].walletId] = true; });
    (shopVal.operations || []).forEach(function (r) { shopWalletIdsInBackup[String(r[3])] = true; });
    var shopScopeIds = Object.keys(shopWalletIdsInBackup);
    for (var ss2 = 0; ss2 < shopScopeIds.length; ss2++) {
      if (requestedWalletIds.indexOf(shopScopeIds[ss2]) === -1) {
        return err_("V2 restore blocked: backup shop data belongs to wallet " + shopScopeIds[ss2] + " which is outside the restore scope.", "INVALID_BACKUP_SCOPE");
      }
    }
  }

  // Build per-wallet row sets (only scoped wallets).
  var txByWallet = {};
  requestedWalletIds.forEach(function(wid){ txByWallet[wid] = []; });
  parsed.transactions.forEach(function(tx){ txByWallet[String(tx.WalletID)].push(tx); });
  var txRowsByWallet = {};
  requestedWalletIds.forEach(function(wid){ txRowsByWallet[wid] = _backupTxRows_(txByWallet[wid]); });

  var accountsRowsByWallet = {};
  requestedWalletIds.forEach(function(wid){ accountsRowsByWallet[wid] = []; });
  if (!accountsVal.skip) {
    (accountsVal.acctRows || []).forEach(function(r){ var wid = String(r[1]||''); if (accountsRowsByWallet[wid]) accountsRowsByWallet[wid].push(r); });
  }

  // Loans/savings/shop are stored in per-wallet sheets. Partition by wallet (loans include walletId).
  var loansByWallet = {}; var paysByWallet = {}; var addsByWallet = {};
  requestedWalletIds.forEach(function(wid){ loansByWallet[wid]=[]; paysByWallet[wid]=[]; addsByWallet[wid]=[]; });
  if (!loanVal.skip) {
    var loanWalletById = {};
    var repayCentsByLoan = {}, addCentsByLoan = {};
    (Array.isArray(parsed.loanPayments)?parsed.loanPayments:[]).forEach(function(p){ repayCentsByLoan[String(p.loanId)] = (repayCentsByLoan[String(p.loanId)]||0) + toCents_(p.amount); });
    (Array.isArray(parsed.loanAdditions)?parsed.loanAdditions:[]).forEach(function(a){ addCentsByLoan[String(a.loanId)] = (addCentsByLoan[String(a.loanId)]||0) + toCents_(a.amount); });
    (Array.isArray(parsed.loans)?parsed.loans:[]).forEach(function(l){
      if(!l) return;
      loanWalletById[String(l.id)] = String(l.walletId||'');
      // Recalculate TotalRepaid/Remaining/Status from the restored ledger
      // rows; stored totals in the backup are never trusted.
      var st = getLoanFinancialState_(
        { amount: l.amount, status: l.status, dueDate: l.dueDate },
        amountOf_(addCentsByLoan[String(l.id)] || 0),
        amountOf_(repayCentsByLoan[String(l.id)] || 0));
      var recalculated = {};
      Object.keys(l).forEach(function (k) { recalculated[k] = l[k]; });
      recalculated.totalRepaid = st.totalRepaid;
      recalculated.remainingAmount = st.remainingAmount;
      recalculated.status = st.status;
      if(loansByWallet[String(l.walletId||'')]) loansByWallet[String(l.walletId)].push(loanBackupRow_(recalculated));
    });
    (Array.isArray(parsed.loanPayments)?parsed.loanPayments:[]).forEach(function(p){ var wid=loanWalletById[String(p && p.loanId)] || String(p && p.walletId || ''); if(paysByWallet[wid]) paysByWallet[wid].push(paymentBackupRow_(p)); });
    (Array.isArray(parsed.loanAdditions)?parsed.loanAdditions:[]).forEach(function(a){ var wid=loanWalletById[String(a && a.loanId)] || String(a && a.walletId || ''); if(addsByWallet[wid]) addsByWallet[wid].push(additionBackupRow_(a)); });
  }

  var savingsByWallet = {};
  requestedWalletIds.forEach(function(wid){ savingsByWallet[wid] = {plans:[], members:[], obligations:[], rounds:[], installments:[], deposits:[], withdrawals:[]}; });
  if (!savingsVal.skip) {
    var planWalletById = {};
    (savingsVal.planRows || []).forEach(function(row){ var wid=String(row[3]||''); planWalletById[String(row[0])] = wid; if(savingsByWallet[wid]) savingsByWallet[wid].plans.push(row); });
    function pushSavingsChild(targetField) {
      ((savingsVal.children && savingsVal.children[targetField]) || []).forEach(function(row){ var wid=planWalletById[String(row[1])]||''; if(savingsByWallet[wid]) savingsByWallet[wid][targetField].push(row); });
    }
    pushSavingsChild('members');
    pushSavingsChild('obligations');
    pushSavingsChild('rounds');
    pushSavingsChild('installments');
    pushSavingsChild('deposits');
    pushSavingsChild('withdrawals');
  }

  var shopsByWallet = {}; requestedWalletIds.forEach(function(wid){ shopsByWallet[wid] = {shops:[], markets:[], payments:[], history:[], operations:[]}; });
  if (!shopVal.skip) {
    var shopWallet = shopVal.shopMap || {};
    (shopVal.shops||[]).forEach(function(r){ var wid = (shopWallet[String(r[0])] && shopWallet[String(r[0])].walletId) || String(r[1]||''); if (shopsByWallet[wid]) shopsByWallet[wid].shops.push(r); });
    (shopVal.markets||[]).forEach(function(r){ var wid=(shopWallet[String(r[1])]&&shopWallet[String(r[1])].walletId)||''; if (shopsByWallet[wid]) shopsByWallet[wid].markets.push(r); });
    (shopVal.payments||[]).forEach(function(r){ var wid=(shopWallet[String(r[1])]&&shopWallet[String(r[1])].walletId)||''; if (shopsByWallet[wid]) shopsByWallet[wid].payments.push(r); });
    (shopVal.history||[]).forEach(function(r){ var wid=(shopWallet[String(r[1])]&&shopWallet[String(r[1])].walletId)||''; if (shopsByWallet[wid]) shopsByWallet[wid].history.push(r); });
    (shopVal.operations||[]).forEach(function(r){ var wid=String(r[3]||''); if (shopsByWallet[wid]) shopsByWallet[wid].operations.push(r); });
  }

  var restoreMaster = parsed.restoreMaster === true;
  if (restoreMaster) {
    if (!isFullAdmin) return err_('V2 restore blocked: only an Admin may restore Master control-plane data.', 'MASTER_RESTORE_DENIED');
    if (!parsed.masterBackup || !parsed.masterBackup.sheets) return err_('V2 restore blocked: master control-plane backup section missing.', 'INVALID_BACKUP');
    if (Array.isArray(parsed.missingSheets) && parsed.missingSheets.length) {
      return err_('V2 restore blocked: master backup is incomplete (missing sheets: ' + parsed.missingSheets.join(', ') + ').', 'INCOMPLETE_BACKUP_SECTION');
    }
    if (Array.isArray(parsed.missingWalletSpreadsheets) && parsed.missingWalletSpreadsheets.length) {
      return err_('V2 restore blocked: backup is missing wallet spreadsheets: ' + parsed.missingWalletSpreadsheets.join(', ') + '.', 'INCOMPLETE_BACKUP_SECTION');
    }
    var masterSheetNames = Object.keys(parsed.masterBackup.sheets);
    for (var ms = 0; ms < masterSheetNames.length; ms++) {
      var msSnap = parsed.masterBackup.sheets[masterSheetNames[ms]];
      if (!msSnap || !Array.isArray(msSnap.rows)) {
        return err_('V2 restore blocked: master sheet ' + masterSheetNames[ms] + ' is malformed.', 'INVALID_BACKUP');
      }
    }
    var requiredMasterSheets = ['Users','WalletRegistry','WalletAccess','Currencies','AccountTypes','Categories','AuditLog','ProvisioningLog','RequestJournal'];
    for (var rm = 0; rm < requiredMasterSheets.length; rm++) {
      var rmSnap = parsed.masterBackup.sheets[requiredMasterSheets[rm]];
      if (!rmSnap || !Array.isArray(rmSnap.rows)) {
        return err_('V2 restore blocked: master backup sheet missing: ' + requiredMasterSheets[rm] + '.', 'INCOMPLETE_BACKUP_SECTION');
      }
    }
    var mbUsers = parsed.masterBackup.sheets['Users'];
    if (!mbUsers || !Array.isArray(mbUsers.rows)) return err_('V2 restore blocked: master Users backup missing.', 'INVALID_BACKUP');
    var adminInBackup = mbUsers.rows.some(function (r) {
      return String(r[0] || '').toLowerCase() === String(adminUsername).toLowerCase() &&
        String(r[3] || '') === 'Admin' && String(r[4] || '') === 'Active';
    });
    if (!adminInBackup) return err_('V2 restore blocked: master backup does not contain the acting active Admin.', 'MASTER_RESTORE_LOCKOUT');
  }

  var snapshots = [];
  var lock = LockService.getScriptLock();
  var acquired = false;
  try {
    if (typeof lock.waitLock === 'function') { lock.waitLock(30000); acquired = true; }
    else if (typeof lock.tryLock === 'function') { acquired = !!lock.tryLock(30000); }
  } catch (e) { return err_('Restore busy. Please try again.', 'LOCK_TIMEOUT'); }
  if (!acquired) return err_('Restore busy. Please try again.', 'LOCK_TIMEOUT');
  try {
    // Snapshot + replace per wallet (scoped only).
    if (restoreMaster) {
      restoreMasterControlPlane_(parsed, snapshots);
      if (allowSpreadsheetRemap && remappedWalletIds.length) {
        // Master restore just rewrote WalletRegistry with the backup's old
        // SpreadsheetIDs. Point remapped wallets back at THIS setup's
        // spreadsheets so wallet data lands in the new Drive files and
        // the registry stays usable after restore.
        var regSheet = ensureSheetWithHeaders_(ss_(), 'WalletRegistry', WALLET_HEADERS);
        var regLast = regSheet.getLastRow();
        if (regLast >= 2) {
          var regIds = regSheet.getRange(2, 1, regLast - 1, 1).getValues();
          for (var ri = 0; ri < regIds.length; ri++) {
            var rwid = String(regIds[ri][0] || '');
            var target = targetSpreadsheetByWallet[rwid];
            if (target && remappedWalletIds.indexOf(rwid) !== -1) {
              regSheet.getRange(ri + 2, 4, 1, 3).setValues([[target.SpreadsheetID, target.DriveFileID, target.FolderID]]);
            }
          }
        }
        cacheClear_('wallets');
      }
    }
    else if (accountsVal.restoreTypes) {
      var typeSheet = ensureSheetWithHeaders_(ss_(), 'AccountTypes', ACCOUNT_TYPE_HEADERS);
      snapshots.push(_backupSheetSnapshot_(typeSheet, ACCOUNT_TYPE_HEADERS));
      _backupRestoreSheet_(typeSheet, ACCOUNT_TYPE_HEADERS, accountsVal.typeRows);
    }
    for (var wi=0; wi<requestedWalletIds.length; wi++) {
      var walletId = requestedWalletIds[wi];
      var wallet = getWalletById_(walletId);
      var resolved = resolveWalletSheet_(walletId);
      if (!resolved) throw new Error('Target wallet sheet could not be resolved: ' + walletId);
      var ss = resolved.spreadsheet;

      var txSheet = ensureSheetWithHeaders_(ss, 'Transactions', TRANSACTION_HEADERS);
      var accSheet = ensureSheetWithHeaders_(ss, 'Accounts', FINANCIAL_ACCOUNT_HEADERS);
      snapshots.push(_backupSheetSnapshot_(txSheet, TRANSACTION_HEADERS));
      snapshots.push(_backupSheetSnapshot_(accSheet, FINANCIAL_ACCOUNT_HEADERS));
      _backupRestoreSheet_(txSheet, TRANSACTION_HEADERS, txRowsByWallet[walletId] || []);
      if (!accountsVal.skip) _backupRestoreSheet_(accSheet, FINANCIAL_ACCOUNT_HEADERS, accountsRowsByWallet[walletId] || []);

      if (!loanVal.skip) {
        var loanSheet = ensureSheetWithHeaders_(ss, 'Loans', LOAN_HEADERS);
        var paySheet = ensureSheetWithHeaders_(ss, 'LoanPayments', LOAN_PAYMENT_HEADERS);
        var addSheet = ensureSheetWithHeaders_(ss, 'LoanAdditions', LOAN_ADDITION_HEADERS);
        snapshots.push(_backupSheetSnapshot_(loanSheet, LOAN_HEADERS));
        snapshots.push(_backupSheetSnapshot_(paySheet, LOAN_PAYMENT_HEADERS));
        snapshots.push(_backupSheetSnapshot_(addSheet, LOAN_ADDITION_HEADERS));
        _backupRestoreSheet_(loanSheet, LOAN_HEADERS, loansByWallet[walletId] || []);
        _backupRestoreSheet_(paySheet, LOAN_PAYMENT_HEADERS, paysByWallet[walletId] || []);
        _backupRestoreSheet_(addSheet, LOAN_ADDITION_HEADERS, addsByWallet[walletId] || []);
      }

      if (!savingsVal.skip) {
        var sDefs = [
          ['SavingsPlans', SAVINGS_PLAN_HEADERS, savingsByWallet[walletId].plans],
          ['SavingsGroupMembers', SAVINGS_GROUP_MEMBER_HEADERS, savingsByWallet[walletId].members],
          ['SavingsGroupObligations', SAVINGS_GROUP_OBLIGATION_HEADERS, savingsByWallet[walletId].obligations],
          ['SavingsGroupRounds', SAVINGS_GROUP_ROUND_HEADERS, savingsByWallet[walletId].rounds],
          ['SavingsFixedInstallments', SAVINGS_FIXED_INSTALLMENT_HEADERS, savingsByWallet[walletId].installments],
          ['SavingsFlexDeposits', SAVINGS_FLEX_DEPOSIT_HEADERS, savingsByWallet[walletId].deposits],
          ['SavingsFlexWithdrawals', SAVINGS_FLEX_WITHDRAWAL_HEADERS, savingsByWallet[walletId].withdrawals]
        ];
        for (var si=0; si<sDefs.length; si++) {
          var shDef = sDefs[si];
          var sSheet = ensureSheetWithHeaders_(ss, shDef[0], shDef[1]);
          snapshots.push(_backupSheetSnapshot_(sSheet, shDef[1]));
          _backupRestoreSheet_(sSheet, shDef[1], shDef[2] || []);
        }
      }

      if (!shopVal.skip) {
        // Names must match ensureWalletSpreadsheet_ / shopLedgerSheets_,
        // otherwise restored rows land in unused sheets and remain invisible.
        var shopDefs = [
          ['ShopLedgers', SHOP_LEDGER_HEADERS, shopsByWallet[walletId].shops],
          ['ShopMarkets', SHOP_MARKET_HEADERS, shopsByWallet[walletId].markets],
          ['ShopPayments', SHOP_PAYMENT_HEADERS, shopsByWallet[walletId].payments],
          ['ShopLedgerHistory', SHOP_LEDGER_HISTORY_HEADERS, shopsByWallet[walletId].history],
          ['ShopLedgerOperations', SHOP_LEDGER_OPERATION_HEADERS, shopsByWallet[walletId].operations]
        ];
        for (var sdi=0; sdi<shopDefs.length; sdi++) {
          var sd = shopDefs[sdi];
          var sdSheet = ensureSheetWithHeaders_(ss, sd[0], sd[1]);
          snapshots.push(_backupSheetSnapshot_(sdSheet, sd[1]));
          _backupRestoreSheet_(sdSheet, sd[1], sd[2] || []);
        }
      }
    }

    // TransferLedger / WalletSettings ride in the per-wallet snapshots;
    // restore them too (with rollback snapshots) so transfer recovery state
    // and wallet config survive a restore instead of silently resetting.
    if (parsed.walletSpreadsheetSnapshots && typeof parsed.walletSpreadsheetSnapshots === 'object') {
      var snapDefs = [
        ['TransferLedger', ['TransferID','RequestID','FromWalletID','ToWalletID','FromAccount','ToAccount','Amount','Currency','FromTxnID','ToTxnID','Status','LastError','CreatedBy','CreatedAt','UpdatedAt']],
        ['WalletSettings', ['Key','ValueJSON','UpdatedAt']]
      ];
      for (var swi = 0; swi < requestedWalletIds.length; swi++) {
        var swid = requestedWalletIds[swi];
        var wsnap = parsed.walletSpreadsheetSnapshots[swid];
        if (!wsnap) continue;
        var wresolved = resolveWalletSheet_(swid);
        if (!wresolved) throw new Error('Target wallet sheet could not be resolved: ' + swid);
        for (var sdi2 = 0; sdi2 < snapDefs.length; sdi2++) {
          var snap = wsnap[snapDefs[sdi2][0]];
          if (!snap || !Array.isArray(snap.rows)) continue;
          var snapSheet = ensureSheetWithHeaders_(wresolved.spreadsheet, snapDefs[sdi2][0], snapDefs[sdi2][1]);
          snapshots.push(_backupSheetSnapshot_(snapSheet, snapDefs[sdi2][1]));
          _backupRestoreSheet_(snapSheet, snapDefs[sdi2][1], snap.rows);
        }
      }
    }

    cacheRemove_('txns', null); cacheClear_('loans'); cacheClear_('wallets');
    cacheRemove_('user', adminUsername); cacheClear_('currencies'); cacheClear_('accountTypes');
    cacheClear_('walletAccess'); cacheRemove_('schema', 'v2');
    if (typeof invalidateAccounts_ === 'function') invalidateAccounts_(); else cacheClear_('financialAccounts');
    logAudit(adminUsername, restoreMaster ? 'V2 backup restored (full master + wallets)' : 'V2 backup restored (scoped)', '', JSON.stringify({ wallets: requestedWalletIds, txCount: parsed.transactions.length, masterRestored: restoreMaster, remappedWalletIds: remappedWalletIds }));
    return {
      status:'SUCCESS',
      message: restoreMaster
        ? 'V2 backup restored for Master control-plane and scoped wallets.'
        : 'V2 backup restored for scoped wallets. Master control-plane sheets were not overwritten.',
      restoredWalletIds: requestedWalletIds,
      restoredTransactions: parsed.transactions.length,
      masterRestored: restoreMaster,
      remappedWalletIds: remappedWalletIds,
      preview: parsed.preview || {
        wallets: requestedWalletIds.length,
        transactions: parsed.transactions.length,
        loans: Array.isArray(parsed.loans) ? parsed.loans.length : 0,
        savingsPlans: Array.isArray(parsed.savingsPlans) ? parsed.savingsPlans.length : 0,
        shopLedgers: Array.isArray(parsed.shopLedgers) ? parsed.shopLedgers.length : 0,
      },
    };
  } catch (e) {
    _backupRollback_(snapshots);
    return err_('V2 restore failed and rollback was attempted: ' + (e && e.message ? e.message : String(e)), 'RESTORE_FAILED');
  } finally {
    if (acquired) { try { lock.releaseLock(); } catch(ignoreLock) {} }
  }
}

// Explicit Admin-authorized master control-plane restore. Takes snapshots of
// each master sheet first so a later failure rolls everything back together.
function restoreMasterControlPlane_(backup, snapshots) {
  var master = ss_();
  var mb = backup.masterBackup;
  var specs = [
    ['Users', USER_HEADERS],
    ['WalletRegistry', WALLET_HEADERS],
    ['WalletAccess', WALLET_ACCESS_HEADERS],
    ['Currencies', CURRENCY_HEADERS],
    ['AccountTypes', ACCOUNT_TYPE_HEADERS],
    ['Categories', CATEGORY_HEADERS],
    ['AuditLog', AUDIT_HEADERS],
    ['ProvisioningLog', PROVISIONING_LOG_HEADERS],
    ['RequestJournal', REQUEST_JOURNAL_HEADERS],
  ];
  specs.forEach(function (spec) {
    var snap = mb.sheets[spec[0]];
    if (!snap || !Array.isArray(snap.rows)) return;
    var sheet = ensureSheetWithHeaders_(master, spec[0], spec[1]);
    snapshots.push(_backupSheetSnapshot_(sheet, spec[1]));
    _backupRestoreSheet_(sheet, spec[1], snap.rows);
  });
}
