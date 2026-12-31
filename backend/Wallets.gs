// V2 Wallets: master WalletRegistry + one spreadsheet per wallet

function walletsRows_() {
  var cached = cacheGetLocal_("wallets", "all");
  if (cached !== undefined) return cached;
  var sheet = getWalletsSheet_();
  if (sheet.getLastRow() < 2) return [];
  var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, WALLET_HEADERS.length).getValues();
  cachePutLocal_("wallets", "all", rows);
  return rows;
}

function walletFromRow_(row) {
  return {
    WalletID: String(row[0] || ''),
    WalletName: String(row[1] || ''),
    Currency: String(row[2] || ''),
    SpreadsheetID: String(row[3] || ''),
    DriveFileID: String(row[4] || ''),
    FolderID: String(row[5] || ''),
    Status: String(row[6] || ''),
    SchemaVersion: String(row[7] || ''),
    CreatedBy: String(row[8] || ''),
    CreatedAt: row[9] || '',
    UpdatedAt: row[10] || '',
    ArchivedAt: row[11] || '',
    // legacy compatibility fields used by existing code paths; actual opening balances live in wallet Accounts sheet
    SheetName: String(row[3] || ''),
    OpeningCash: 0,
    OpeningBank: 0,
  };
}

function findWalletRowIndex_(walletId) {
  var sheet = getWalletsSheet_();
  if (sheet.getLastRow() < 2) return -1;
  var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < data.length; i++) {
    if (String(data[i][0]) === String(walletId)) return i + 2;
  }
  return -1;
}

function getWalletById_(walletId) {
  var rowIdx = findWalletRowIndex_(walletId);
  if (rowIdx === -1) return null;
  var row = getWalletsSheet_().getRange(rowIdx, 1, 1, WALLET_HEADERS.length).getValues()[0];
  return walletFromRow_(row);
}

function getAllWalletIds_() {
  return walletsRows_().map(function (r) { return String(r[0]); });
}

function generateWalletId_() {
  var maxNum = 0;
  walletsRows_().forEach(function (r) {
    var m = /^W(\d+)$/.exec(String(r[0]));
    if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
  });
  var next = maxNum + 1;
  return "W" + (next < 100 ? ("00" + next).slice(-3) : String(next));
}

function ensureWalletSpreadsheet_(wallet, isNew) {
  var ss = getWalletSpreadsheet_(wallet);
  // ensure core sheets exist in wallet spreadsheet
  var meta = ss.getSheetByName('WalletInfo') || ss.insertSheet('WalletInfo');
  if (meta.getLastRow() === 0) {
    meta.appendRow(['WalletID','WalletName','Currency','Status','SchemaVersion','CreatedAt','UpdatedAt']);
    meta.appendRow([wallet.WalletID, spreadsheetSafeText_(wallet.WalletName), wallet.Currency, wallet.Status, wallet.SchemaVersion || '2.0', wallet.CreatedAt || nowStr(), wallet.UpdatedAt || nowStr()]);
  } else {
    // refresh row
    meta.getRange(2,1,1,7).setValues([[wallet.WalletID,spreadsheetSafeText_(wallet.WalletName),wallet.Currency,wallet.Status,wallet.SchemaVersion||'2.0',wallet.CreatedAt||'',nowStr()]]);
  }
  ensureWalletTransactionSheet_(wallet, ss, isNew);
  // ensure module sheets (headers)
  getWalletSheet_(wallet, 'Accounts', FINANCIAL_ACCOUNT_HEADERS);
  getWalletSheet_(wallet, 'Loans', LOAN_HEADERS);
  getWalletSheet_(wallet, 'LoanPayments', LOAN_PAYMENT_HEADERS);
  getWalletSheet_(wallet, 'LoanAdditions', LOAN_ADDITION_HEADERS);
  getWalletSheet_(wallet, 'SavingsPlans', SAVINGS_PLAN_HEADERS);
  getWalletSheet_(wallet, 'SavingsGroupMembers', SAVINGS_GROUP_MEMBER_HEADERS);
  getWalletSheet_(wallet, 'SavingsGroupObligations', SAVINGS_GROUP_OBLIGATION_HEADERS);
  getWalletSheet_(wallet, 'SavingsGroupRounds', SAVINGS_GROUP_ROUND_HEADERS);
  getWalletSheet_(wallet, 'SavingsFixedInstallments', SAVINGS_FIXED_INSTALLMENT_HEADERS);
  getWalletSheet_(wallet, 'SavingsFlexDeposits', SAVINGS_FLEX_DEPOSIT_HEADERS);
  getWalletSheet_(wallet, 'SavingsFlexWithdrawals', SAVINGS_FLEX_WITHDRAWAL_HEADERS);
  getWalletSheet_(wallet, 'ShopLedgers', SHOP_LEDGER_HEADERS);
  getWalletSheet_(wallet, 'ShopMarkets', SHOP_MARKET_HEADERS);
  getWalletSheet_(wallet, 'ShopPayments', SHOP_PAYMENT_HEADERS);
  getWalletSheet_(wallet, 'ShopLedgerHistory', SHOP_LEDGER_HISTORY_HEADERS);
  getWalletSheet_(wallet, 'ShopLedgerOperations', SHOP_LEDGER_OPERATION_HEADERS);
  getWalletSheet_(wallet, 'TransferLedger', ['TransferID','RequestID','FromWalletID','ToWalletID','FromAccount','ToAccount','Amount','Currency','FromTxnID','ToTxnID','Status','LastError','CreatedBy','CreatedAt','UpdatedAt']);
  getWalletSheet_(wallet, 'WalletSettings', ['Key','ValueJSON','UpdatedAt']);
  return ss;
}

function ensureWalletTransactionSheet_(wallet, ss, isNew) {
  var sheet = ss.getSheetByName('Transactions');
  if (!sheet) {
    sheet = ss.insertSheet('Transactions');
  }
  // NEVER clear a sheet that already holds rows. isNew only means "this wallet
  // is being provisioned"; a resumed/repaired wallet may already carry a full
  // ledger, and clearing it would silently destroy financial history. The
  // header is written only into a genuinely empty sheet.
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1,1,1,TRANSACTION_HEADERS.length).setValues([TRANSACTION_HEADERS]);
    sheet.setFrozenRows(1);
    try {
      sheet.getRange(2,2,1000,1).setNumberFormat('yyyy-mm-dd');
      sheet.getRange(2,9,1000,1).setNumberFormat('#,##0.00');
      sheet.setColumnWidths(1, 12, 110);
    } catch(e) {}
  }
  return sheet;
}

function resolveWalletSheet_(walletId) {
  var wallet = getWalletById_(walletId);
  if (!wallet) return null;
  if (!wallet.SpreadsheetID) throw new Error('Wallet spreadsheet is not configured for ' + walletId);
  var ss = getWalletSpreadsheet_(wallet);
  var sheet = ss.getSheetByName('Transactions') || ensureWalletTransactionSheet_(wallet, ss, false);
  return { wallet: wallet, sheet: sheet, spreadsheet: ss, ssId: wallet.SpreadsheetID };
}

function getTransferLedgerSheet_(walletOrId) {
  return getWalletDataSheet_(walletOrId, 'TransferLedger', ['TransferID','RequestID','FromWalletID','ToWalletID','FromAccount','ToAccount','Amount','Currency','FromTxnID','ToTxnID','Status','LastError','CreatedBy','CreatedAt','UpdatedAt']);
}

function upsertTransferLedger_(walletOrId, rec) {
  var sheet = getTransferLedgerSheet_(walletOrId);
  var last = sheet.getLastRow();
  var headers = ['TransferID','RequestID','FromWalletID','ToWalletID','FromAccount','ToAccount','Amount','Currency','FromTxnID','ToTxnID','Status','LastError','CreatedBy','CreatedAt','UpdatedAt'];
  if (last >= 2) {
    var ids = sheet.getRange(2,1,last-1,1).getValues();
    for (var i=0;i<ids.length;i++) {
      if (String(ids[i][0]) === String(rec.TransferID)) {
        sheet.getRange(i+2,1,1,headers.length).setValues([[rec.TransferID,rec.RequestID||'',rec.FromWalletID,rec.ToWalletID,spreadsheetSafeText_(rec.FromAccount||''),spreadsheetSafeText_(rec.ToAccount||''),rec.Amount,rec.Currency,rec.FromTxnID||'',rec.ToTxnID||'',rec.Status,spreadsheetSafeText_(rec.LastError||''),spreadsheetSafeText_(rec.CreatedBy||''),rec.CreatedAt||'',rec.UpdatedAt||'']]);
        return;
      }
    }
  }
  sheet.appendRow([rec.TransferID,rec.RequestID||'',rec.FromWalletID,rec.ToWalletID,spreadsheetSafeText_(rec.FromAccount||''),spreadsheetSafeText_(rec.ToAccount||''),rec.Amount,rec.Currency,rec.FromTxnID||'',rec.ToTxnID||'',rec.Status,spreadsheetSafeText_(rec.LastError||''),spreadsheetSafeText_(rec.CreatedBy||''),rec.CreatedAt||'',rec.UpdatedAt||'']);
}

// Central read-only guard for wallet-scoped records (A5). EVERY mutation of
// records that live in a wallet (transactions incl. transfer/bank pairs,
// loans, savings, shop ledger, financial accounts) must pass this for each
// wallet it would write to: an Archived (or otherwise non-Active) wallet is
// read-only for authorized readers until it is restored. Deliberately NOT
// applied to: wallet restore/archive/status (updateWallet/archiveWallet_),
// wallet-access grant/revoke (Users.gs), provisioning/recovery (addWallet/
// retryWalletProvisioning write the registry + initial accounts directly),
// and backup restore (Backup.gs writes sheets directly; an Admin may restore
// into an Archived wallet, which stays Archived).
function requireActiveWallet_(walletId) {
  var wallet = getWalletById_(walletId);
  if (!wallet) return err_("Wallet পাওয়া যায়নি!", "WALLET_NOT_FOUND");
  if (String(wallet.Status) === "Archived") {
    return err_("এই Wallet Archived (সংরক্ষিত) — এটি read-only, কোনো রেকর্ড যোগ/পরিবর্তন/মুছে ফেলা যাবে না। আগে Wallet restore করুন।", "WALLET_ARCHIVED");
  }
  if (String(wallet.Status) !== "Active") {
    return err_("এই Wallet সক্রিয় নয় (status: " + String(wallet.Status || "") + ") — কোনো রেকর্ড যোগ/পরিবর্তন/মুছে ফেলা যাবে না।", "WALLET_INACTIVE");
  }
  return null;
}

// Same guard for a mutation that writes to several wallets at once (transfer
// pair, loan + its payment/addition wallets, plan + member-row wallet).
function requireActiveWallets_(walletIds) {
  var seen = {};
  var ids = walletIds || [];
  for (var i = 0; i < ids.length; i++) {
    var id = String(ids[i] || "");
    if (!id || seen[id]) continue;
    seen[id] = true;
    var activeErr = requireActiveWallet_(id);
    if (activeErr) return activeErr;
  }
  return null;
}

// Wallet-management permission model: ADD_WALLET / EDIT_WALLET /
// MANAGE_WALLET_STATUS are grantable, so the backend honors them (scoped to
// wallets the caller can access) instead of being Admin-only while the UI
// offers the page. Admin keeps implicit full access.
function hasWalletMgmtPermission_(username, perms) {
  if (isAdmin(username)) return true;
  for (var i = 0; i < perms.length; i++) {
    if (hasPermission_(username, perms[i])) return true;
  }
  return false;
}

function requireWalletMgmt_(username, perms, walletId) {
  if (!hasWalletMgmtPermission_(username, perms)) return permissionDenied_();
  if (walletId && !isAdmin(username)) {
    var accessErr = requireWalletAccess_(username, walletId);
    if (accessErr) return accessErr;
  }
  return null;
}

// True when a wallet spreadsheet carries financial history (as opposed to
// empty provisioning scaffolding / initial accounts). Such a wallet must
// never be treated as resumable provisioning.
function walletHasFinancialHistory_(ss) {
  var names = ['Transactions','Loans','LoanPayments','LoanAdditions','SavingsPlans',
    'SavingsGroupMembers','SavingsGroupObligations','SavingsGroupRounds',
    'SavingsFixedInstallments','SavingsFlexDeposits','SavingsFlexWithdrawals',
    'ShopLedgers','ShopMarkets','ShopPayments','TransferLedger'];
  for (var i = 0; i < names.length; i++) {
    var sh = ss.getSheetByName(names[i]);
    if (sh && sh.getLastRow() > 1) return true;
  }
  return false;
}

function readWalletTransactions_(sheet, wallet) {
  var cacheKey = "txns_" + wallet.WalletID;
  var cached = cacheGetLocal_("txns", cacheKey);
  if (cached !== undefined) return cached;
  var lastRow = sheet.getLastRow();
  // V2 layout: header row 1, data from row 2. Also support legacy layout (data starts row 8).
  var startRow = 2;
  var headerRow = 1;
  if (lastRow >= 7) {
    var r7 = sheet.getRange(7,1,1,1).getValue();
    if (String(r7) === 'ID') { startRow = WALLET_DATA_START_ROW; headerRow = 7; }
  }
  if (lastRow < startRow) return [];
  var data = sheet.getRange(startRow, 1, lastRow - startRow + 1, TRANSACTION_HEADERS.length).getValues();
  var out = [];
  for (var i = 0; i < data.length; i++) {
    var row = data[i];
    if (!row[0]) continue;
    var txn = {};
    for (var j = 0; j < TRANSACTION_HEADERS.length; j++) {
      var value = row[j];
      var h = TRANSACTION_HEADERS[j];
      if (h === "Date" && value instanceof Date) value = Utilities.formatDate(value, Session.getScriptTimeZone(), "yyyy-MM-dd");
      if (h === "Timestamp" && value instanceof Date) value = value.toISOString();
      txn[h] = value;
    }
    txn.WalletID = wallet.WalletID;
    txn.WalletName = wallet.WalletName;
    txn._sheetRow = startRow + i;
    out.push(txn);
  }
  cachePutLocal_("txns", cacheKey, out);
  return out;
}

function getAllWalletsSafe_() { return walletsRows_().map(walletFromRow_); }

function getWallets(username) {
  setupDatabase();
  var user = getUserRecord_(username);
  if (!user) return [];
  var accessIds = getUserWalletAccess_(user);
  return walletsRows_().map(walletFromRow_)
    .filter(function (w) { return String(w.Status) === "Active" && accessIds.indexOf(String(w.WalletID)) !== -1; })
    .map(function (w) { return { WalletID: w.WalletID, WalletName: w.WalletName, Currency: w.Currency, Status: w.Status, OpeningCash: 0, OpeningBank: 0 }; });
}

function getAllWallets(username) {
  setupDatabase();
  if (!hasWalletMgmtPermission_(username, ["ADD_WALLET", "EDIT_WALLET", "MANAGE_WALLET_STATUS"])) return permissionDenied_();
  var user = getUserRecord_(username);
  var accessIds = getUserWalletAccess_(user);
  var wallets = walletsRows_().map(walletFromRow_)
    .filter(function (w) { return accessIds.indexOf(String(w.WalletID)) !== -1; })
    .map(function (w) {
      // Never expose SpreadsheetID to client in V2.
      return { WalletID: w.WalletID, WalletName: w.WalletName, Currency: w.Currency, Status: w.Status, CreatedAt: w.CreatedAt, UpdatedAt: w.UpdatedAt, OpeningCash: 0, OpeningBank: 0 };
    });
  return { status: "SUCCESS", wallets: wallets };
}


function addWallet(walletName, currency, openingCash, openingBank, adminUsername, initialAccounts) {
  setupDatabase();
  if (!hasWalletMgmtPermission_(adminUsername, ["ADD_WALLET"])) return permissionDenied_();
  var name = normalizeWalletName_(walletName);
  if (!name) return err_("Wallet এর নাম সঠিক নয়।");
  if (!isValidCurrency_(currency)) return err_("Invalid currency.");

  // V2: one mandatory initial account (name + opening balance). No hardcoded Cash/Bank defaults.
  if (initialAccounts === undefined || initialAccounts === null) {
    return err_("At least one initial account is required (name, account type, opening balance).", "INITIAL_ACCOUNT_REQUIRED");
  }
  if (!Array.isArray(initialAccounts) || initialAccounts.length < 1) {
    return err_("At least one initial account is required.", "INVALID_ACCOUNTS");
  }
  var validatedAccounts = [];
  var seenNames = [];
  for (var i = 0; i < initialAccounts.length; i++) {
    var item = initialAccounts[i] || {};
    var accountName = normalizeAccountName_(item.name);
    if (!accountName) return err_("Invalid account name.", "INVALID_ACCOUNT_NAME");
    var key = accountName.toLowerCase();
    if (seenNames.indexOf(key) !== -1) return err_("Duplicate account name.", "ACCOUNT_EXISTS");
    seenNames.push(key);
    var accountType = findAccountTypeById_(item.accountTypeId);
    if (!accountType) return err_("Account Type not found.", "ACCOUNT_TYPE_NOT_FOUND");
    if (accountType.Status !== ACCOUNT_TYPE_STATUS_ACTIVE) return err_("Account Type is inactive.", "ACCOUNT_TYPE_INACTIVE");
    if (!accountTypeEligibleForCurrency_(accountType, currency)) {
      return err_("Account Type is not valid for selected currency.", "ACCOUNT_TYPE_CURRENCY_MISMATCH");
    }
    if (item.openingBalance === undefined || item.openingBalance === null || item.openingBalance === "") {
      return err_(amountError_(item.openingBalance), "INVALID_AMOUNT");
    }
    var openingCents = openingAmountCents_(item.openingBalance, currency);
    if (isNaN(openingCents)) return err_(amountError_(item.openingBalance), "INVALID_AMOUNT");
    validatedAccounts.push({ name: accountName, accountTypeId: accountType.AccountTypeID, openingBalanceCents: openingCents });
  }

  var safeName = spreadsheetSafeText_(name);
  var duplicateExists = walletsRows_().some(function (r) {
    var st = String(r[6]);
    return (st === "Active" || st === "Inactive") && String(r[2]) === currency &&
      String(r[1]).toLowerCase() === String(safeName).toLowerCase();
  });
  if (duplicateExists) return err_("A wallet with this name and currency already exists.");

  var ts = nowStr();
  var cfg = v2Config_();
  var root = cfg.rootFolderId ? DriveApp.getFolderById(cfg.rootFolderId) : DriveApp.getRootFolder();
  var folder = ensureFolder_('Wallets', root.getId());
  // Recoverable idempotency: reuse an unfinished wallet with the same name and
  // currency instead of creating duplicate WalletIDs or orphan spreadsheets.
  var resumable = null;
  for (var r = 0; r < walletsRows_().length; r++) {
    var row = walletsRows_()[r];
    if ((String(row[6]) === 'Provisioning' || String(row[6]) === 'Failed') &&
        String(row[2]) === currency && String(row[1]).toLowerCase() === String(safeName).toLowerCase()) {
      resumable = row;
      break;
    }
  }
  if (resumable && String(resumable[3] || '')) {
    try {
      if (walletHasFinancialHistory_(getWalletSpreadsheet_(walletFromRow_(resumable)))) {
        return err_("A wallet with this name and currency already exists and contains financial history; it cannot be re-created.");
      }
    } catch (ignoreHistoryCheck) { /* unreadable spreadsheet: the try block reports it */ }
  }
  var opId = resumable ? findProvisioningOpForWallet_(String(resumable[0])) : '';
  if (!opId) opId = 'WOP-' + Utilities.getUuid();
  var id = resumable ? String(resumable[0]) : generateWalletId_();
  var ss = null;
  var wallet = null;
  var createdSpreadsheetThisAttempt = false;
  function logProvision_(status, message, spreadsheetId, driveFileId) {
    try {
      getProvisioningLogSheet_()
        .appendRow([opId, id, 'CREATE_WALLET', status, spreadsheetSafeText_(adminUsername), spreadsheetSafeText_(String(message||'')), String(spreadsheetId||''), String(driveFileId||''), nowStr(), nowStr()]);
    } catch(ignoreLog) {}
  }
  try {
    logProvision_(resumable ? 'RESUME_STARTED' : 'STARTED', resumable ? 'Resuming wallet provisioning' : 'Wallet provisioning started', resumable ? String(resumable[3] || '') : '', resumable ? String(resumable[4] || '') : '');
    if (resumable) {
      wallet = adoptJournaledSpreadsheet_(walletFromRow_(resumable));
      if (!wallet.SpreadsheetID) throw new Error('Cannot resume provisioning: SpreadsheetID missing and none journaled in ProvisioningLog.');
      ss = getWalletSpreadsheet_(wallet);
      if (walletHasFinancialHistory_(ss)) {
        throw new Error('A wallet with this name and currency already exists and contains financial history; it cannot be re-created.');
      }
    } else {
      ss = SpreadsheetApp.create('Amar Hisab - ' + name + ' - ' + id);
      createdSpreadsheetThisAttempt = true;
      // Journal the new spreadsheet ID BEFORE moving/registering it, so a
      // failure in the Master mapping write leaves a recoverable record
      // instead of an orphan spreadsheet nobody can find.
      logProvision_('SPREADSHEET_CREATED', 'Wallet spreadsheet created; registering in Master', ss.getId(), ss.getId());
      var file = DriveApp.getFileById(ss.getId());
      file.moveTo(folder);
      wallet = { WalletID:id, WalletName:name, Currency:currency, SpreadsheetID:ss.getId(), DriveFileID:file.getId(), FolderID:folder.getId(), Status:'Provisioning', SchemaVersion:'2.0', CreatedBy:adminUsername, CreatedAt:ts, UpdatedAt:ts, ArchivedAt:'' };
      // Register as PROVISIONING first so partial failures never appear Active.
      getWalletsSheet_().appendRow([id,safeName,currency,wallet.SpreadsheetID,wallet.DriveFileID,wallet.FolderID,'Provisioning','2.0',spreadsheetSafeText_(adminUsername),ts,ts,'']);
    }
    cacheRemove_('wallets','all');

    ensureWalletSpreadsheet_(wallet, false);
    var accountsSheet = getWalletDataSheet_(wallet, 'Accounts', FINANCIAL_ACCOUNT_HEADERS);
    var existingNames = {};
    if (accountsSheet.getLastRow() >= 2) {
      var currentAccounts = accountsSheet.getRange(2, 4, accountsSheet.getLastRow() - 1, 1).getValues();
      for (var c = 0; c < currentAccounts.length; c++) {
        if (currentAccounts[c][0]) existingNames[String(currentAccounts[c][0]).toLowerCase()] = true;
      }
    }
    for (var j=0;j<validatedAccounts.length;j++) {
      var a = validatedAccounts[j];
      if (existingNames[a.name.toLowerCase()]) continue;
      var accountId = generateFinancialAccountId_(id);
      accountsSheet.appendRow([accountId, id, a.accountTypeId, spreadsheetSafeText_(a.name), currency, amountOf_(a.openingBalanceCents), ACCOUNT_STATUS_ACTIVE, ts, ts]);
      invalidateAccounts_();
      existingNames[a.name.toLowerCase()] = true;
    }
    var rowIdx = findWalletRowIndex_(id);
    if (rowIdx === -1) throw new Error('Wallet registry row missing after provisioning.');
    // A11: a non-Admin creator holding ADD_WALLET is auto-granted access to
    // the wallet they created, otherwise getAllWallets/getWallets (filtered
    // by access) would hide their own new wallet. Granted BEFORE activation
    // so a grant failure leaves the wallet Failed/resumable instead of
    // Active-but-inaccessible; the grant is idempotent on resume. On a
    // resumed wallet the ORIGINAL creator (registry CreatedBy) is granted,
    // not whoever happened to resume it.
    grantWalletCreatorAccess_(wallet.CreatedBy || adminUsername, id);
    getWalletsSheet_().getRange(rowIdx, 7, 1, 1).setValue('Active');
    getWalletsSheet_().getRange(rowIdx, 11, 1, 1).setValue(nowStr());
    cacheRemove_('wallets','all');
    invalidateAccounts_();
    logProvision_('READY', resumable ? 'Resumed wallet provisioning and activated' : 'Wallet provisioned and activated', wallet.SpreadsheetID, wallet.DriveFileID);
    logAudit(adminUsername, resumable ? 'Wallet provisioning resumed (V2 spreadsheet)' : 'Wallet created (V2 spreadsheet)', id, JSON.stringify({ name:name, currency:currency, opId:opId, spreadsheetId: wallet.SpreadsheetID }));
    return { status:'SUCCESS', message: resumable ? 'Wallet provisioning resumed successfully.' : 'Wallet created successfully.', walletId:id, operationId: opId, resumed: !!resumable };
  } catch (e) {
    var errMsg = (e && e.message) ? String(e.message) : String(e);
    var finalStatus = 'Failed';
    try {
      if (id) {
        var rowIdx2 = findWalletRowIndex_(id);
        if (rowIdx2 !== -1) {
          getWalletsSheet_().getRange(rowIdx2, 7, 1, 1).setValue('Failed');
          getWalletsSheet_().getRange(rowIdx2, 11, 1, 1).setValue(nowStr());
        }
      }
    } catch(ignoreStatus) {}
    // Compensation ONLY for a brand-new spreadsheet with no financial data.
    // A registered/resumed wallet spreadsheet may contain partial setup, so it
    // is kept for explicit recovery rather than destroyed.
    if (createdSpreadsheetThisAttempt && ss && ss.getId && ss.getId() && !walletSpreadsheetHasData_(ss)) {
      try {
        var f = DriveApp.getFileById(ss.getId());
        f.setTrashed(true);
        logProvision_('COMPENSATED', 'Provisioning failed; created spreadsheet moved to Drive trash', ss.getId(), (wallet && wallet.DriveFileID) ? wallet.DriveFileID : (f && f.getId ? f.getId() : ''));
      } catch (ignoreTrash) {
        finalStatus = 'RECOVERY_REQUIRED';
        try { logProvision_('COMPENSATION_FAILED', 'Provisioning failed and spreadsheet trash cleanup failed: ' + errMsg, ss ? ss.getId() : '', (wallet && wallet.DriveFileID) ? wallet.DriveFileID : ''); } catch(ignoreLog2) {}
      }
    } else if (ss) {
      finalStatus = 'RECOVERY_REQUIRED';
      logProvision_('RECOVERY_REQUIRED', 'Provisioning incomplete; spreadsheet retained for safe recovery: ' + errMsg, ss.getId() ? ss.getId() : '', (wallet && wallet.DriveFileID) ? wallet.DriveFileID : '');
    }
    cacheRemove_('wallets','all');
    logProvision_('FAILED', errMsg, ss && ss.getId ? ss.getId() : '', (wallet && wallet.DriveFileID) ? wallet.DriveFileID : '');
    logAudit(adminUsername, 'Wallet provisioning failed', id || '', JSON.stringify({ opId: opId, error: errMsg, status: finalStatus, spreadsheetId: ss && ss.getId ? ss.getId() : '' }));
    return err_('Wallet creation failed: ' + errMsg, 'WALLET_CREATE_FAILED');
  }
}

var PROVISIONING_LOG_HEADERS = ['OperationID','WalletID','Action','Status','Actor','Message','SpreadsheetID','DriveFileID','CreatedAt','UpdatedAt'];

function getProvisioningLogSheet_() {
  return getMasterOrCreateSheet_('ProvisioningLog', PROVISIONING_LOG_HEADERS);
}

function findProvisioningOpForWallet_(walletId) {
  var sheet = getProvisioningLogSheet_();
  var last = sheet.getLastRow();
  if (last < 2) return '';
  var rows = sheet.getRange(2, 1, last - 1, 2).getValues();
  for (var i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i][1] || '') === String(walletId) && String(rows[i][0] || '')) return String(rows[i][0]);
  }
  return '';
}

// Latest spreadsheet ID recorded for a wallet in the ProvisioningLog. This is
// the recovery path when spreadsheet creation succeeded but the Master
// registry mapping write failed/was interrupted: the ID was journaled right
// after creation, before the registry append.
function findProvisioningSpreadsheetForWallet_(walletId) {
  try {
    var sheet = getProvisioningLogSheet_();
    var last = sheet.getLastRow();
    if (last < 2) return '';
    var rows = sheet.getRange(2, 1, last - 1, 7).getValues();
    for (var i = rows.length - 1; i >= 0; i--) {
      if (String(rows[i][1] || '') === String(walletId) && String(rows[i][6] || '')) return String(rows[i][6]);
    }
  } catch (e) {}
  return '';
}

// Adopt a journaled spreadsheet into the registry row when the mapping is
// missing. Returns the (possibly repaired) wallet, or null if none journaled.
function adoptJournaledSpreadsheet_(wallet) {
  if (!wallet || wallet.SpreadsheetID) return wallet;
  var ssId = findProvisioningSpreadsheetForWallet_(wallet.WalletID);
  if (!ssId) return wallet;
  var rowIdx = findWalletRowIndex_(wallet.WalletID);
  if (rowIdx === -1) return wallet;
  getWalletsSheet_().getRange(rowIdx, 4, 1, 2).setValues([[ssId, ssId]]);
  getWalletsSheet_().getRange(rowIdx, 11, 1, 1).setValue(nowStr());
  cacheRemove_('wallets', 'all');
  wallet.SpreadsheetID = ssId;
  wallet.DriveFileID = wallet.DriveFileID || ssId;
  return wallet;
}

// True only if the wallet spreadsheet has any header/data beyond WalletInfo.
function walletSpreadsheetHasData_(ss) {
  var names = ['Transactions','Accounts','Loans','LoanPayments','LoanAdditions','SavingsPlans','ShopLedgers'];
  for (var i = 0; i < names.length; i++) {
    var s = ss.getSheetByName(names[i]);
    if (s && s.getLastRow() > 1) return true;
  }
  return false;
}

// ADMIN-only explicit recovery for an interrupted/failed provisioning.
// Idempotent: verifies/repairs required sheets and initial accounts, and only
// activates the wallet once every required setup step succeeds.
function retryWalletProvisioning(walletId, adminUsername, initialAccounts) {
  setupDatabase();
  if (!isAdmin(adminUsername)) return permissionDenied_();
  var wallet = getWalletById_(walletId);
  if (!wallet) return err_('Wallet not found.');
  var status = String(wallet.Status || '');
  if (status === 'Active') return err_('Wallet is already Active.');
  if (status === 'Archived') return err_('Archived wallets cannot be provisioned again.');
  if (status !== 'Provisioning' && status !== 'Failed') {
    return err_('Only a Provisioning/Failed wallet can be recovered; a wallet with history must be reactivated, not re-provisioned.');
  }
  var opId = findProvisioningOpForWallet_(walletId) || ('WOP-' + Utilities.getUuid());
  function logRecover_(state, msg) {
    try {
      getProvisioningLogSheet_().appendRow([opId, walletId, 'RETRY_PROVISIONING', state, spreadsheetSafeText_(adminUsername), spreadsheetSafeText_(String(msg||'')), String(wallet.SpreadsheetID||''), String(wallet.DriveFileID||''), nowStr(), nowStr()]);
    } catch(ignore) {}
  }
  try {
    logRecover_('STARTED', 'Retrying wallet provisioning');
    wallet = adoptJournaledSpreadsheet_(wallet);
    if (!wallet.SpreadsheetID) {
      logRecover_('RECOVERY_REQUIRED', 'SpreadsheetID missing; manual recovery required');
      return err_('Cannot resume provisioning: SpreadsheetID missing.', 'WALLET_RECOVERY_REQUIRED');
    }
    var ss = getWalletSpreadsheet_(wallet);
    ensureWalletSpreadsheet_(wallet, false);
    var accountsSheet = getWalletDataSheet_(wallet, 'Accounts', FINANCIAL_ACCOUNT_HEADERS);
    var existingNames = {};
    if (accountsSheet.getLastRow() >= 2) {
      var names = accountsSheet.getRange(2, 4, accountsSheet.getLastRow() - 1, 1).getValues();
      for (var c = 0; c < names.length; c++) {
        if (names[c][0]) existingNames[String(names[c][0]).toLowerCase()] = true;
      }
    }
    var ts = nowStr();
    var list = Array.isArray(initialAccounts) ? initialAccounts : [];
    for (var j = 0; j < list.length; j++) {
      var a = list[j] || {};
      var accountName = normalizeAccountName_(a.name);
      if (!accountName || existingNames[accountName.toLowerCase()]) continue;
      var accountType = findAccountTypeById_(a.accountTypeId);
      if (!accountType || accountType.Status !== ACCOUNT_TYPE_STATUS_ACTIVE || !accountTypeEligibleForCurrency_(accountType, wallet.Currency)) {
        throw new Error('Invalid account type for recovery account: ' + accountName);
      }
      var openingCents = openingAmountCents_(a.openingBalance, wallet.Currency);
      if (isNaN(openingCents)) throw new Error('Invalid opening balance for recovery account: ' + accountName);
      var accountId = generateFinancialAccountId_(walletId);
      accountsSheet.appendRow([accountId, walletId, accountType.AccountTypeID, spreadsheetSafeText_(accountName), wallet.Currency, amountOf_(openingCents), ACCOUNT_STATUS_ACTIVE, ts, ts]);
      invalidateAccounts_();
      existingNames[accountName.toLowerCase()] = true;
    }
    if (accountsSheet.getLastRow() < 2 || Object.keys(existingNames).length === 0) {
      logRecover_('RECOVERY_REQUIRED', 'No initial accounts present; cannot activate an incomplete wallet');
      return err_('Cannot activate wallet: no initial accounts found. Provide initialAccounts to recover.', 'WALLET_RECOVERY_REQUIRED');
    }
    var rowIdx = findWalletRowIndex_(walletId);
    if (rowIdx === -1) throw new Error('Wallet registry row missing during recovery.');
    // A11 (recovery path): same creator auto-grant as addWallet, idempotent
    // if the creator already holds access; before activation so a grant
    // failure stays recoverable instead of activating an inaccessible wallet.
    grantWalletCreatorAccess_(wallet.CreatedBy, walletId);
    getWalletsSheet_().getRange(rowIdx, 7, 1, 1).setValue('Active');
    getWalletsSheet_().getRange(rowIdx, 11, 1, 1).setValue(nowStr());
    cacheRemove_('wallets','all');
    invalidateAccounts_();
    logRecover_('READY', 'Wallet provisioning recovered and activated');
    logAudit(adminUsername, 'Wallet provisioning recovered', walletId, JSON.stringify({ opId: opId, spreadsheetId: wallet.SpreadsheetID }));
    return { status:'SUCCESS', message:'Wallet provisioning recovered and activated.', walletId: walletId, operationId: opId };
  } catch (e) {
    var errMsg = (e && e.message) ? String(e.message) : String(e);
    logRecover_('RECOVERY_REQUIRED', errMsg);
    logAudit(adminUsername, 'Wallet provisioning recovery failed', walletId, JSON.stringify({ opId: opId, error: errMsg }));
    return err_('Wallet provisioning recovery failed: ' + errMsg, 'WALLET_RECOVERY_REQUIRED');
  }
}

function updateWallet(walletId, newName, newStatus, adminUsername) {
  setupDatabase();
  var rowIdx = findWalletRowIndex_(walletId);
  if (rowIdx === -1) return err_("Wallet not found.");
  if (newStatus && !isValidWalletStatus_(newStatus)) return validationError_('Invalid status.');
  var normalizedName = newName ? normalizeWalletName_(newName) : null;
  if (newName && !normalizedName) return err_('Invalid wallet name.');
  var wallet = getWalletById_(walletId);
  if (!wallet) return err_("Wallet not found.");
  // Rename needs EDIT_WALLET; a status change needs MANAGE_WALLET_STATUS.
  // Both are scoped to wallets the caller can access (Admin: implicit).
  var wantsRename = !!normalizedName && spreadsheetSafeText_(normalizedName) !== wallet.WalletName;
  var wantsStatus = !!newStatus && String(newStatus) !== String(wallet.Status || '');
  if (!wantsRename && !wantsStatus) {
    var anyErr = requireWalletMgmt_(adminUsername, ["EDIT_WALLET", "MANAGE_WALLET_STATUS"], walletId);
    if (anyErr) return anyErr;
  }
  if (wantsRename) {
    var renameErr = requireWalletMgmt_(adminUsername, ["EDIT_WALLET"], walletId);
    if (renameErr) return renameErr;
    var dupName = walletsRows_().some(function (r) {
      var st = String(r[6]);
      return String(r[0]) !== String(walletId) && (st === 'Active' || st === 'Inactive') &&
        String(r[2]) === String(wallet.Currency) &&
        String(r[1]).toLowerCase() === String(spreadsheetSafeText_(normalizedName)).toLowerCase();
    });
    if (dupName) return err_("A wallet with this name and currency already exists.");
  }
  if (wantsStatus) {
    var statusErr = requireWalletMgmt_(adminUsername, ["MANAGE_WALLET_STATUS"], walletId);
    if (statusErr) return statusErr;
  }
  var ts = nowStr();
  var oldStatus = String(wallet.Status || '');
  var nextStatus = newStatus || oldStatus;
  var nextName = normalizedName || wallet.WalletName;

  // An incomplete wallet must go through provisioning recovery, which
  // verifies initial accounts; a plain status toggle must never force-activate it.
  if (nextStatus === 'Active' && (oldStatus === 'Provisioning' || oldStatus === 'Failed')) {
    return err_('This wallet did not finish provisioning. Use wallet recovery (retryWalletProvisioning) instead of activating it directly.', 'WALLET_RECOVERY_REQUIRED');
  }
  // Restore/reactivate flow: preserve same wallet/spreadsheet IDs and verify
  // the wallet is complete (sheets + at least one account) before activating.
  if (nextStatus === 'Active' && (oldStatus === 'Archived' || oldStatus === 'Inactive')) {
    if (!wallet.SpreadsheetID) return err_('Cannot restore wallet: SpreadsheetID missing.');
    try {
      var ss = getWalletSpreadsheet_(wallet); // verifies spreadsheet exists/access
      ensureWalletSpreadsheet_(wallet, false); // safe structure validation/repair
      var tx = ss.getSheetByName('Transactions');
      var accounts = ss.getSheetByName('Accounts');
      if (!tx || !accounts) return err_('Cannot restore wallet: required sheets missing.');
      if (accounts.getLastRow() < 2) return err_('Cannot restore wallet: no accounts found. Use wallet recovery instead.', 'WALLET_RECOVERY_REQUIRED');
    } catch (e) {
      if (e && e.code) throw e;
      return err_('Cannot restore wallet: spreadsheet missing or invalid. ' + ((e && e.message) ? e.message : String(e)), 'WALLET_RESTORE_FAILED');
    }
  }

  wallet.WalletName = nextName;
  wallet.Status = nextStatus;
  wallet.UpdatedAt = ts;
  if (wallet.Status === 'Archived' && oldStatus !== 'Archived') wallet.ArchivedAt = ts;
  if (wallet.Status === 'Active') wallet.ArchivedAt = '';
  // Registry columns: 1 WalletID 2 Name 3 Currency 4 SpreadsheetID 5 DriveFileID 6 FolderID 7 Status 8 SchemaVersion 9 CreatedBy 10 CreatedAt 11 UpdatedAt 12 ArchivedAt
  getWalletsSheet_().getRange(rowIdx, 2, 1, 1).setValue(spreadsheetSafeText_(wallet.WalletName));
  getWalletsSheet_().getRange(rowIdx, 7, 1, 1).setValue(wallet.Status);
  getWalletsSheet_().getRange(rowIdx, 11, 1, 2).setValues([[ts, wallet.ArchivedAt || '']]);
  try { ensureWalletSpreadsheet_(wallet, false); } catch(e) { /* best effort for non-restore updates */ }
  cacheRemove_('wallets','all');
  logAudit(adminUsername, (oldStatus === 'Archived' && nextStatus === 'Active') ? 'Wallet restored' : 'Wallet updated', walletId, JSON.stringify({name:wallet.WalletName,status:wallet.Status, from: oldStatus, to: nextStatus}));
  return { status:'SUCCESS', message: (oldStatus === 'Archived' && nextStatus === 'Active') ? 'Wallet restored successfully.' : 'Wallet updated successfully.' };
}

function checkWalletHasTransactions(walletId, username) {
  setupDatabase();
  var accessErr = requireWalletAccess_(username, walletId);
  if (accessErr) return accessErr;
  if (!hasWalletMgmtPermission_(username, ["ADD_WALLET", "EDIT_WALLET", "MANAGE_WALLET_STATUS"])) return permissionDenied_();
  var resolved = resolveWalletSheet_(walletId);
  if (!resolved) return { status: "SUCCESS", hasTransactions: false };
  return { status: "SUCCESS", hasTransactions: resolved.sheet.getLastRow() >= 2 };
}

function deleteWallet(walletId, adminUsername) {
  // V2 naming: delete action is an archive/soft-delete.
  return archiveWallet_(walletId, adminUsername);
}

function archiveWallet_(walletId, adminUsername) {
  setupDatabase();
  var permErr = requireWalletMgmt_(adminUsername, ["MANAGE_WALLET_STATUS"], walletId);
  if (permErr) return permErr;
  var rowIdx = findWalletRowIndex_(walletId);
  if (rowIdx === -1) return err_("Wallet not found.");
  var wallet = getWalletById_(walletId);
  if (!wallet) return err_("Wallet not found.");
  var ts = nowStr();
  var movedToArchive = false;
  var moveError = '';
  try {
    if (wallet.DriveFileID) {
      var cfg = v2Config_();
      if (cfg.archiveFolderId) {
        var file = DriveApp.getFileById(wallet.DriveFileID);
        var archive = DriveApp.getFolderById(cfg.archiveFolderId);
        file.moveTo(archive);
        movedToArchive = true;
      }
    }
  } catch (e) {
    movedToArchive = false;
    moveError = (e && e.message) ? String(e.message) : String(e);
  }
  getWalletsSheet_().getRange(rowIdx, 7, 1, 1).setValue('Archived');
  getWalletsSheet_().getRange(rowIdx, 11, 1, 2).setValues([[ts, ts]]);
  cacheRemove_('wallets','all');
  logAudit(adminUsername, 'Wallet archived', walletId, JSON.stringify({ name: wallet.WalletName, movedToArchive: movedToArchive, moveError: moveError || undefined }));
  return {
    status:'SUCCESS',
    message: movedToArchive ? 'Wallet archived (data preserved, moved to archive folder).' : 'Wallet archived (data preserved). Archive folder move not performed/verified.',
    movedToArchive: movedToArchive
  };
}

function getCategories(username) {
  setupDatabase();
  var user = getUserRecord_(username);
  if (!user) return { status: "SUCCESS", categories: [] };
  var sheet = getCategoriesSheet_();
  if (sheet.getLastRow() < 2) return { status: "SUCCESS", categories: [] };
  var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, CATEGORY_HEADERS.length).getValues();
  var categories = rows.map(function (r) { return { CategoryID: r[0], Name: r[1], Type: r[2], Status: r[3] }; })
    .filter(function (c) { return String(c.Status) === "Active"; });
  return { status: "SUCCESS", categories: categories };
}

function addCategory(name, type, adminUsername) {
  setupDatabase();
  var perm = requirePermission_(adminUsername, "MANAGE_CATEGORIES");
  if (perm) return perm;
  var trimmed = String(name || "").trim();
  if (!trimmed || (type !== "Income" && type !== "Expense")) return err_("সঠিক নাম ও ধরন (Income/Expense) দিন।");
  if (trimmed.length > 60) return err_("ক্যাটাগরির নাম অনেক বড়।");
  var sheet = getCategoriesSheet_();
  if (sheet.getLastRow() >= 2) {
    var existingRows = sheet.getRange(2, 1, sheet.getLastRow() - 1, CATEGORY_HEADERS.length).getValues();
    var isDuplicate = existingRows.some(function (r) { return String(r[3]) === "Active" && String(r[2]) === type && String(r[1]).toLowerCase() === String(spreadsheetSafeText_(trimmed)).toLowerCase(); });
    if (isDuplicate) return err_("এই ক্যাটাগরি আগে থেকেই আছে।");
  }
  var id = Utilities.getUuid();
  sheet.appendRow([id, spreadsheetSafeText_(trimmed), type, "Active", nowStr()]);
  logAudit(adminUsername, "Category added", id, type + ": " + trimmed);
  return { status: "SUCCESS", message: "ক্যাটাগরি যোগ হয়েছে!" };
}

function updateCategory(categoryId, data, adminUsername) {
  setupDatabase();
  var perm = requirePermission_(adminUsername, "MANAGE_CATEGORIES");
  if (perm) return perm;
  var sheet = getCategoriesSheet_();
  if (sheet.getLastRow() < 2) return err_("ক্যাটাগরি পাওয়া যায়নি!");
  var name = String((data && data.name) || "").trim();
  if (!name) return err_("ক্যাটাগরির নাম দিন।");
  if (name.length > 60) return err_("ক্যাটাগরির নাম অনেক বড়।");
  var ids = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) !== String(categoryId)) continue;
    if (String(sheet.getRange(i + 2, 4).getValue()) !== "Active") return err_("নিষ্ক্রিয় ক্যাটাগরি এডিট করা যাবে না।");
    var type = String(sheet.getRange(i + 2, 3).getValue());
    if (sheet.getLastRow() >= 2) {
      var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, CATEGORY_HEADERS.length).getValues();
      var dup = rows.some(function (r, idx) { return idx !== i && String(r[3]) === 'Active' && String(r[2]) === type && String(r[1]).toLowerCase() === String(spreadsheetSafeText_(name)).toLowerCase(); });
      if (dup) return err_("এই নামে ক্যাটাগরি আছে।");
    }
    sheet.getRange(i + 2, 2, 1, 1).setValue(spreadsheetSafeText_(name));
    logAudit(adminUsername, "Category updated", categoryId, name);
    return { status: "SUCCESS", message: "ক্যাটাগরি আপডেট হয়েছে!" };
  }
  return err_("ক্যাটাগরি পাওয়া যায়নি!");
}

function deleteCategory(categoryId, adminUsername) {
  setupDatabase();
  var perm = requirePermission_(adminUsername, "MANAGE_CATEGORIES");
  if (perm) return perm;
  var sheet = getCategoriesSheet_();
  if (sheet.getLastRow() < 2) return err_("ক্যাটাগরি পাওয়া যায়নি!");
  var ids = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) !== String(categoryId)) continue;
    sheet.getRange(i + 2, 4, 1, 1).setValue('Inactive');
    logAudit(adminUsername, "Category deleted", categoryId, '');
    return { status: "SUCCESS", message: "ক্যাটাগরি নিষ্ক্রিয় করা হয়েছে।" };
  }
  return err_("ক্যাটাগরি পাওয়া যায়নি!");
}
