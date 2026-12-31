// ---------------- TRANSACTIONS ----------------

function spreadsheetSafeText_(value) {
  if (typeof value !== "string") return value;
  var formulaLikePrefix = /^[\s\u0000-\u001f\u007f]*[=+@-]/.test(value);
  var plainNegativeNumber = /^-\d+(?:\.\d+)?$/.test(value);
  return formulaLikePrefix && !plainNegativeNumber ? "'" + value : value;
}

// System-generated wallet-effect rows (loan / savings / shop). They are owned
// by their module ledgers; editing or deleting them here would desync the
// wallet from the plan/loan/shop that created them.
var SYSTEM_EFFECT_TYPES_ = [
  "Loan Out", "Loan In", "Loan Repaid", "Loan Payment",
  "Savings Deposit", "Savings Withdrawal", "Savings Contribution",
  "Savings Payout", "Savings Payment",
  "Shop Credit Payment", "Shop Credit Payment Reversal",
];
function isSystemEffectType_(type) {
  return SYSTEM_EFFECT_TYPES_.indexOf(String(type || "")) !== -1;
}

function todayStr_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
}
function isFutureTransactionDate_(dateStr) {
  return isValidTransactionDate_(dateStr) && String(dateStr) > todayStr_();
}
function futureDateError_() {
  return err_("ভবিষ্যতের তারিখে লেনদেন করা যাবে না।", "FUTURE_DATE");
}

// Signed cent effect of a stored row type on its account balance.
function txnEffectCents_(type, amount) {
  var cents = centsOf_(amount);
  if (["Income", "Transfer In", "Loan In", "Loan Repaid", "Savings Withdrawal", "Savings Payout", "Shop Credit Payment Reversal"].indexOf(type) !== -1) return cents;
  if (["Expense", "Transfer Out", "Loan Out", "Loan Payment", "Savings Deposit", "Savings Contribution", "Savings Payment", "Shop Credit Payment"].indexOf(type) !== -1) return -cents;
  return 0;
}

// Refuse a reversal/edit whose resulting balance would go negative (or deepen
// an already-negative balance). deltas: [{walletId, account, deltaCents}].
function requireNonNegativeAfter_(deltas) {
  var byKey = {};
  (deltas || []).forEach(function (d) {
    var k = d.walletId + "|" + d.account;
    if (!byKey[k]) byKey[k] = { walletId: d.walletId, account: d.account, deltaCents: 0 };
    byKey[k].deltaCents += d.deltaCents;
  });
  var keys = Object.keys(byKey);
  for (var i = 0; i < keys.length; i++) {
    var d = byKey[keys[i]];
    var currentCents = toCents_(getAccountBalance_(d.walletId, d.account));
    if (isNaN(currentCents)) currentCents = 0;
    var resulting = currentCents + d.deltaCents;
    if (resulting < 0 && resulting < currentCents) {
      return err_("এই পরিবর্তনে অ্যাকাউন্টের ব্যালেন্স ঋণাত্মক হয়ে যাবে।", "INSUFFICIENT_BALANCE");
    }
  }
  return null;
}

function addTransaction(data) {
  setupDatabase();
  if (!data || !data.user || !data.date) return err_("লেনদেনের প্রয়োজনীয় তথ্য অসম্পূর্ণ!");
  // The created row id IS the clientId; when only a requestId is supplied it
  // becomes the row id so ledger-based duplicate proof can find the row (and
  // delete-then-retry is distinguishable from a plain retry).
  if (data.requestId && !data.clientId) data = Object.assign({}, data, { clientId: data.requestId });
  if (VALID_INCOMING_OPERATION_TYPES.indexOf(data.type) === -1) return err_("Invalid transaction type.");

  // Serialize duplicate checks + ledger writes so two concurrent requests with
  // the same Request ID cannot both pass guardDuplicateRequest_ and write twice.
  var lock = LockService.getScriptLock();
  var locked = false;
  try {
    // doPost already holds the script lock for mutating actions; don't re-acquire
    // (and don't release a lock owned by the router).
    var alreadyHeld = lock && typeof lock.hasLock === "function" && lock.hasLock();
    if (lock && !alreadyHeld) {
      if (typeof lock.tryLock === "function") locked = !!lock.tryLock(20000);
      else if (typeof lock.waitLock === "function") { lock.waitLock(20000); locked = true; }
      // Never run the duplicate-check/write sequence unlocked: two concurrent
      // retries could both pass the guard and double-post. Fail retryably;
      // nothing is journaled, so the same requestId may be retried safely.
      if (!locked) return err_("সার্ভার ব্যস্ত — একই অনুরোধ আবার চেষ্টা করুন।", "LOCK_TIMEOUT");
    }
    var result = addTransactionLocked_(data);
    if (result && result.status === "SUCCESS") {
      commitDuplicateRequest_(data.requestId || data.clientId, addRequestPayload_(data));
    }
    return result;
  } finally {
    if (locked && lock && typeof lock.releaseLock === "function") lock.releaseLock();
  }
}

function addTransactionLocked_(data) {
  var requestKey = data.requestId || data.clientId;
  if (requestKey) {
    var dedup = guardDuplicateRequest_(requestKey, addRequestPayload_(data));
    if (dedup && dedup.status === "ERROR") return dedup;
    if (dedup && dedup.deduped) {
      return { status: "SUCCESS", message: "লেনদেন আগেই যোগ হয়ে গেছে।" };
    }
  }

  if (data.type === "Transfer") return addTransfer_(data);
  if (data.type === "Bank Withdraw" || data.type === "Bank Deposit" || data.type === "Bank Operation") return addBankOp_(data);
  return addSimpleTxn_(data);
}

function addRequestPayload_(data) {
  return {
    op: "addTransaction",
    user: data.user,
    type: data.type,
    walletId: data.walletId,
    date: data.date,
    amount: data.amount,
    account: data.account,
    fromAccount: data.fromAccount,
    toAccount: data.toAccount,
    fromWalletId: data.fromWalletId,
    toWalletId: data.toWalletId,
    fromAmount: data.fromAmount,
    toAmount: data.toAmount,
    description: data.description,
    note: data.note,
    sourceCategory: data.sourceCategory,
    whereVendor: data.whereVendor,
    currency: data.currency,
    fromCurrency: data.fromCurrency,
    toCurrency: data.toCurrency,
  };
}

function txnResultObj_(id, date, type, currency, account, sourceCategory, whereVendor, description, amount, note, user, walletId, walletName) {
  return {
    ID: id, Date: date, Type: type, Currency: currency, Account: account,
    SourceCategory: sourceCategory, WhereVendor: whereVendor, Description: description,
    Amount: amount, Note: note, User: user, WalletID: walletId, WalletName: walletName,
  };
}

function addSimpleTxn_(data) {
  var permKey = data.type === "Income" ? "ADD_INCOME" : "ADD_EXPENSE";
  var permErr = authorize_(data.user, permKey, [data.walletId]);
  if (permErr) return permErr;
  var activeErr = requireActiveWallet_(data.walletId);
  if (activeErr) return activeErr;
  var accountErr = requireActiveAccount_(data.walletId, data.account);
  if (accountErr) return accountErr;
  var walletDecimals = walletCurrencyDecimals_(data.walletId);
  if (!isValidAmount_(data.amount, walletDecimals)) return err_(amountError_(data.amount, { decimals: walletDecimals }), "INVALID_AMOUNT");
  if (!isValidTransactionDate_(data.date)) return err_("Invalid date.");
  if (isFutureTransactionDate_(data.date)) return futureDateError_();

  var resolved = resolveWalletSheet_(data.walletId);
  if (!resolved) return err_("Wallet পাওয়া যায়নি!");
  if (data.currency && data.currency !== resolved.wallet.Currency) {
    return err_("Transaction currency does not match Wallet currency.");
  }

  var sourceCategory = spreadsheetSafeText_(data.sourceCategory || "Other");
  var whereVendor = spreadsheetSafeText_(data.whereVendor || "");
  var description = spreadsheetSafeText_(data.description || "");
  var note = spreadsheetSafeText_(data.note || "");
  var amount = amountOf_(toCents_(data.amount));

  if (data.clientId) {
    var existingRowNum = findTxnRow_(resolved.sheet, data.clientId);
    if (existingRowNum !== -1) {
      var existing = rowValsToObj_(resolved.sheet.getRange(existingRowNum, 1, 1, TRANSACTION_HEADERS.length).getValues()[0]);
      // A retry is only the same request when EVERY submitted field matches,
      // compared in exact cents. Matching on a subset (or a 0.005 float
      // tolerance) would hand back a different transaction than the one being
      // retried and silently drop the user's correction.
      var matches = existing.Type === data.type && existing.Account === data.account &&
        sameAmount_(existing.Amount, amount) && String(existing.User) === String(data.user) &&
        normDateStr_(existing.Date) === normDateStr_(data.date) &&
        String(existing.SourceCategory || "") === String(sourceCategory) &&
        String(existing.WhereVendor || "") === String(whereVendor) &&
        String(existing.Description || "") === String(description) &&
        String(existing.Note || "") === String(note);
      if (!matches) return err_("এই request ID আগে ভিন্ন তথ্য দিয়ে ব্যবহার করা হয়েছে।", "DUPLICATE_REQUEST");
      return {
        status: "SUCCESS", message: "লেনদেন সফলভাবে যোগ হয়েছে!",
        transaction: txnResultObj_(existing.ID, existing.Date, existing.Type, existing.Currency, existing.Account, existing.SourceCategory, existing.WhereVendor, existing.Description, existing.Amount, existing.Note, existing.User, data.walletId, resolved.wallet.WalletName),
      };
    }
  }

  if (data.type === "Expense") {
    var balErr = requireSufficientBalance_(data.walletId, data.account, amount, null);
    if (balErr) return balErr;
  }

  var id = data.clientId || Utilities.getUuid();
  try {
    resolved.sheet.appendRow([id, data.date, data.type, resolved.wallet.Currency, data.account, sourceCategory, whereVendor, description, amount, note, data.user, new Date()]);
  } catch (writeErr) {
    logAudit(data.user, "Transaction add failed — sheet write error", id, String(writeErr));
    return err_("লেনদেন যোগ করা যায়নি। কোনো পরিবর্তন হয়নি। আবার চেষ্টা করুন।", "WRITE_FAILED");
  }
  cacheRemove_("txns", "txns_" + data.walletId);
  logAudit(data.user, "Transaction added", data.walletId, data.type + " " + amount);
  return {
    status: "SUCCESS", message: "লেনদেন সফলভাবে যোগ হয়েছে!",
    transaction: txnResultObj_(id, data.date, data.type, resolved.wallet.Currency, data.account, sourceCategory, whereVendor, description, amount, note, data.user, data.walletId, resolved.wallet.WalletName),
  };
}

// A "Bank Operation" is now a generic transfer between two DIFFERENT accounts of
// the SAME wallet (Cash <-> Bank historically, but any two accounts today). It
// still writes a two-row Transfer Out / Transfer In pair:
//
//   _1  Transfer Out from the source account   (balance is checked here)
//   _2  Transfer In  to   the destination account
//
// The legacy shorthand types are preserved for old clients: "Bank Withdraw"
// resolves to existing active accounts named "Bank" -> "Cash" and "Bank Deposit"
// to "Cash" -> "Bank". They never create or assume accounts: requireActiveAccount_
// rejects them unless those exact accounts exist in the wallet's registry. New
// clients send explicit fromAccount / toAccount (type "Bank Operation").
function addBankOp_(data) {
  var permErr = authorize_(data.user, "BANK_OPERATIONS", [data.walletId]);
  if (permErr) return permErr;
  var activeErr = requireActiveWallet_(data.walletId);
  if (activeErr) return activeErr;
  var bankDecimals = walletCurrencyDecimals_(data.walletId);
  if (!isValidAmount_(data.amount, bankDecimals)) return err_(amountError_(data.amount, { decimals: bankDecimals }), "INVALID_AMOUNT");
  if (!isValidTransactionDate_(data.date)) return err_("Invalid date.");
  if (isFutureTransactionDate_(data.date)) return futureDateError_();
  // Bank operation is same-wallet/same-currency: an explicit received amount
  // must equal the sent amount, never create or destroy money.
  var bankToRaw = data.toAmount !== undefined && data.toAmount !== "" && data.toAmount !== null ? data.toAmount
    : (data.fromAmount !== undefined && data.fromAmount !== "" && data.fromAmount !== null ? data.fromAmount : null);
  if (bankToRaw !== null && (!isValidAmount_(bankToRaw, bankDecimals) || !sameAmount_(bankToRaw, data.amount))) {
    return err_("একই কারেন্সিতে পাঠানো ও পাওয়া পরিমাণ সমান হতে হবে।", "AMOUNT_MISMATCH");
  }
  var resolved = resolveWalletSheet_(data.walletId);
  if (!resolved) return err_("Wallet পাওয়া যায়নি!");
  if (data.currency && data.currency !== resolved.wallet.Currency) {
    return err_("Transaction currency does not match Wallet currency.");
  }

  // Resolve the source and destination accounts. The legacy shorthand wins only
  // when no explicit accounts are supplied.
  var isWithdraw = data.type === "Bank Withdraw";
  var isDeposit = data.type === "Bank Deposit";
  var fromAccount = data.fromAccount || (isWithdraw ? "Bank" : (isDeposit ? "Cash" : ""));
  var toAccount = data.toAccount || (isWithdraw ? "Cash" : (isDeposit ? "Bank" : ""));
  if (!fromAccount || !toAccount) return err_("Invalid account.");
  if (String(fromAccount) === String(toAccount)) {
    return err_("একই অ্যাকাউন্টে অপারেশন করা যাবে না — আলাদা দুইটি অ্যাকাউন্ট নির্বাচন করুন।", "SAME_ACCOUNT");
  }
  var fromAccErr = requireActiveAccount_(data.walletId, fromAccount);
  if (fromAccErr) return fromAccErr;
  var toAccErr = requireActiveAccount_(data.walletId, toAccount);
  if (toAccErr) return toAccErr;

  var opId = data.clientId || Utilities.getUuid();
  var currency = resolved.wallet.Currency;
  var amount = amountOf_(toCents_(data.amount));
  var fromName = accountNameFor_(data.walletId, fromAccount);
  var toName = accountNameFor_(data.walletId, toAccount);
  var desc = spreadsheetSafeText_(data.description || data.type || (fromName + " → " + toName));
  var note = spreadsheetSafeText_(data.note || "");
  var firstVendor = spreadsheetSafeText_("To " + toName);
  var secondVendor = spreadsheetSafeText_("From " + fromName);

  if (data.clientId) {
    var pair = findPairByIds_(resolved.sheet, opId + "_1", resolved.sheet, opId + "_2");
    if (pair.objA || pair.objB) {
      if (pair.complete) {
        var matches = pair.objA.User === data.user && pair.objB.User === data.user &&
          normDateStr_(pair.objA.Date) === normDateStr_(data.date) && normDateStr_(pair.objB.Date) === normDateStr_(data.date) &&
          pair.objA.Type === "Transfer Out" && pair.objB.Type === "Transfer In" &&
          pair.objA.Account === fromAccount && pair.objB.Account === toAccount &&
          pair.objA.Currency === currency && pair.objB.Currency === currency &&
          sameAmount_(pair.objA.Amount, amount) && sameAmount_(pair.objB.Amount, amount);
        if (!matches) return err_("এই request ID আগে ভিন্ন তথ্য দিয়ে ব্যবহার করা হয়েছে।", "DUPLICATE_REQUEST");
        return {
          status: "SUCCESS", message: "ব্যাংক অপারেশন সফল হয়েছে!",
          transactions: [
            txnResultObj_(pair.objA.ID, pair.objA.Date, pair.objA.Type, pair.objA.Currency, pair.objA.Account, pair.objA.SourceCategory, pair.objA.WhereVendor, pair.objA.Description, pair.objA.Amount, pair.objA.Note, pair.objA.User, data.walletId, resolved.wallet.WalletName),
            txnResultObj_(pair.objB.ID, pair.objB.Date, pair.objB.Type, pair.objB.Currency, pair.objB.Account, pair.objB.SourceCategory, pair.objB.WhereVendor, pair.objB.Description, pair.objB.Amount, pair.objB.Note, pair.objB.User, data.walletId, resolved.wallet.WalletName),
          ],
        };
      }

      logAudit(data.user, "Broken bank operation pair detected on retry", opId, JSON.stringify({ side1Exists: !!pair.objA, side2Exists: !!pair.objB }));

      if (pair.objA && !pair.objB) {
        var firstMatchesRequest = pair.objA.User === data.user && normDateStr_(pair.objA.Date) === normDateStr_(data.date) &&
          pair.objA.Type === "Transfer Out" && pair.objA.Account === fromAccount &&
          pair.objA.Currency === currency && sameAmount_(pair.objA.Amount, amount);
        var bankIntent = findTransferLedgerRecord_(data.walletId, opId);
        var intentMatches = !!bankIntent && String(bankIntent.ToAccount) === String(toAccount) &&
          String(bankIntent.FromAccount) === String(fromAccount) && sameAmount_(bankIntent.Amount, amount) &&
          String(bankIntent.Currency) === String(currency);
        if (firstMatchesRequest && intentMatches) {
          try {
            resolved.sheet.appendRow([opId + "_2", data.date, "Transfer In", currency, toAccount, "Bank Operation", secondVendor, pair.objA.Description, amount, pair.objA.Note, data.user, new Date()]);
            logAudit(data.user, "Broken bank operation pair recovered (missing side completed)", opId, "");
            try { upsertTransferLedger_(data.walletId, {TransferID:opId, RequestID:data.clientId||'', FromWalletID:data.walletId, ToWalletID:data.walletId, FromAccount:fromAccount, ToAccount:toAccount, Amount:amount, Currency:currency, FromTxnID:opId + "_1", ToTxnID:opId + "_2", Status:'COMPLETED', LastError:'', CreatedBy:data.user, CreatedAt:nowStr(), UpdatedAt:nowStr()}); } catch(eLedger) {}
            cacheRemove_("txns", "txns_" + data.walletId);
            return {
              status: "SUCCESS", message: "ব্যাংক অপারেশন সফল হয়েছে!",
              transactions: [
                txnResultObj_(pair.objA.ID, pair.objA.Date, pair.objA.Type, pair.objA.Currency, pair.objA.Account, pair.objA.SourceCategory, pair.objA.WhereVendor, pair.objA.Description, pair.objA.Amount, pair.objA.Note, pair.objA.User, data.walletId, resolved.wallet.WalletName),
                txnResultObj_(opId + "_2", data.date, "Transfer In", currency, toAccount, "Bank Operation", secondVendor, pair.objA.Description, amount, pair.objA.Note, data.user, data.walletId, resolved.wallet.WalletName),
              ],
            };
          } catch (recoverErr) {
            logAudit(data.user, "Broken bank operation pair recovery FAILED", opId, String(recoverErr));
            return err_("Transfer pair is incomplete and could not be safely repaired. Please contact support before retrying.");
          }
        }
      }
      return err_("Transfer pair is incomplete or corrupted. Please repair it before modifying this transfer.");
    }
  }

  var balErr = requireSufficientBalance_(data.walletId, fromAccount, amount, null);
  if (balErr) return balErr;

  var bankLedgerRec = {TransferID:opId, RequestID:data.clientId||'', FromWalletID:data.walletId, ToWalletID:data.walletId, FromAccount:fromAccount, ToAccount:toAccount, Amount:amount, Currency:currency, FromTxnID:opId + "_1", ToTxnID:opId + "_2", Status:'PENDING', LastError:'', CreatedBy:data.user, CreatedAt:nowStr(), UpdatedAt:nowStr()};
  try { upsertTransferLedger_(data.walletId, bankLedgerRec); } catch(eLedger) {
    return err_("ব্যাংক অপারেশন শুরু করা যায়নি (intent record লেখা যায়নি)। কোনো পরিবর্তন হয়নি; আবার চেষ্টা করুন।", "TRANSFER_INTENT_FAILED");
  }
  try {
    resolved.sheet.appendRow([opId + "_1", data.date, "Transfer Out", currency, fromAccount, "Bank Operation", firstVendor, desc, amount, note, data.user, new Date()]);
  } catch (e1) {
    return err_("ব্যাংক অপারেশন ব্যর্থ হয়েছে। কোনো পরিবর্তন হয়নি।");
  }
  try {
    resolved.sheet.appendRow([opId + "_2", data.date, "Transfer In", currency, toAccount, "Bank Operation", secondVendor, desc, amount, note, data.user, new Date()]);
  } catch (e2) {
    var rollbackOk = true;
    try {
      var rn = findTxnRow_(resolved.sheet, opId + "_1");
      if (rn !== -1) resolved.sheet.deleteRow(rn);
    } catch (e3) {
      rollbackOk = false;
    }
    if (rollbackOk) {
      logAudit(data.user, "Bank operation failed — rolled back", opId, String(e2));
      return err_("ব্যাংক অপারেশন ব্যর্থ হয়েছে এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে। আবার চেষ্টা করুন।");
    }
    logAudit(data.user, "Bank operation failed — ROLLBACK ALSO FAILED — broken pair left in place", opId, String(e2) + " :: " + String(e3));
    invalidateLedgersAfterPartialWrite_([data.walletId]);
    return err_("ব্যাংক অপারেশন ব্যর্থ হয়েছে এবং এক পাশের রেকর্ড পূর্বাবস্থায় ফেরত নেওয়াও যায়নি — দুই পাশের হিসাব এখন অসম মিলতে পারে। আবার চেষ্টা করবেন না; অনুগ্রহ করে Admin দিয়ে যাচাই করান।", "INCONSISTENT_STATE");
  }

  try { upsertTransferLedger_(data.walletId, Object.assign({}, bankLedgerRec, {Status:'COMPLETED', UpdatedAt:nowStr()})); } catch(eLedger) {}
  logAudit(data.user, "Bank operation", data.walletId, fromAccount + " -> " + toAccount + " " + amount);
  cacheRemove_("txns", "txns_" + data.walletId);
  return {
    status: "SUCCESS", message: "ব্যাংক অপারেশন সফল হয়েছে!",
    transactions: [
      txnResultObj_(opId + "_1", data.date, "Transfer Out", currency, fromAccount, "Bank Operation", firstVendor, desc, amount, note, data.user, data.walletId, resolved.wallet.WalletName),
      txnResultObj_(opId + "_2", data.date, "Transfer In", currency, toAccount, "Bank Operation", secondVendor, desc, amount, note, data.user, data.walletId, resolved.wallet.WalletName),
    ],
  };
}

function addTransfer_(data) {
  var permErr = authorize_(data.user, "TRANSFER_MONEY", [data.fromWalletId, data.toWalletId]);
  if (permErr) return permErr;
  var fromActiveErr = requireActiveWallet_(data.fromWalletId);
  if (fromActiveErr) return fromActiveErr;
  var toActiveErr = requireActiveWallet_(data.toWalletId);
  if (toActiveErr) return toActiveErr;
  var fromAccErr = requireActiveAccount_(data.fromWalletId, data.fromAccount);
  if (fromAccErr) return fromAccErr;
  var toAccErr = requireActiveAccount_(data.toWalletId, data.toAccount);
  if (toAccErr) return toAccErr;
  if (String(data.fromWalletId) === String(data.toWalletId) && data.fromAccount === data.toAccount) {
    return err_("একই Wallet ও একই Account-এ ট্রান্সফার করা যাবে না।");
  }
  var fromDecimals = walletCurrencyDecimals_(data.fromWalletId);
  var toDecimals = walletCurrencyDecimals_(data.toWalletId);
  if (!isValidAmount_(data.fromAmount, fromDecimals)) return err_(amountError_(data.fromAmount, { decimals: fromDecimals }), "INVALID_AMOUNT");
  var hasToAmount = data.toAmount !== undefined && data.toAmount !== "" && data.toAmount !== null;
  if (hasToAmount && !isValidAmount_(data.toAmount, toDecimals)) return err_(amountError_(data.toAmount, { decimals: toDecimals }), "INVALID_AMOUNT");
  if (!isValidTransactionDate_(data.date)) return err_("Invalid date.");
  if (isFutureTransactionDate_(data.date)) return futureDateError_();

  var fromResolved = resolveWalletSheet_(data.fromWalletId);
  var toResolved = resolveWalletSheet_(data.toWalletId);
  if (!fromResolved || !toResolved) return err_("Wallet পাওয়া যায়নি!");
  if (data.fromCurrency && data.fromCurrency !== fromResolved.wallet.Currency) return err_("Transaction currency does not match Wallet currency.");
  if (data.toCurrency && data.toCurrency !== toResolved.wallet.Currency) return err_("Transaction currency does not match Wallet currency.");

  var sameCurrency = String(fromResolved.wallet.Currency) === String(toResolved.wallet.Currency);
  if (!sameCurrency && !hasToAmount) {
    return err_("ভিন্ন কারেন্সিতে প্রাপ্ত পরিমাণ (toAmount) অবশ্যই দিতে হবে।", "TO_AMOUNT_REQUIRED");
  }
  if (sameCurrency && hasToAmount && !sameAmount_(data.fromAmount, data.toAmount)) {
    return err_("একই কারেন্সিতে পাঠানো ও পাওয়া পরিমাণ সমান হতে হবে।", "AMOUNT_MISMATCH");
  }
  var refId = data.clientId || Utilities.getUuid();
  var fromAmount = amountOf_(toCents_(data.fromAmount));
  var toAmount = amountOf_(toCents_(hasToAmount ? data.toAmount : data.fromAmount));
  var outDesc = spreadsheetSafeText_(data.description || "Transfer to " + toResolved.wallet.WalletName);
  var inDesc = spreadsheetSafeText_(data.description || "Transfer from " + fromResolved.wallet.WalletName);
  var note = spreadsheetSafeText_(data.note || "");
  var fromVendor = spreadsheetSafeText_(fromResolved.wallet.WalletName);
  var toVendor = spreadsheetSafeText_(toResolved.wallet.WalletName);
  var ts = nowStr();

  // V2 idempotency / cross-spreadsheet safety.
  var outId = refId + "_OUT";
  var inId = refId + "_IN";
  var existingOutRow = findTxnRow_(fromResolved.sheet, outId);
  var existingInRow = findTxnRow_(toResolved.sheet, inId);
  var existingOut = existingOutRow !== -1 ? rowValsToObj_(fromResolved.sheet.getRange(existingOutRow,1,1,TRANSACTION_HEADERS.length).getValues()[0]) : null;
  var existingIn = existingInRow !== -1 ? rowValsToObj_(toResolved.sheet.getRange(existingInRow,1,1,TRANSACTION_HEADERS.length).getValues()[0]) : null;

  function outMatches(o) {
    return o && o.User === data.user && normDateStr_(o.Date) === normDateStr_(data.date) && o.Account === data.fromAccount &&
      o.Currency === fromResolved.wallet.Currency && sameAmount_(o.Amount, fromAmount) && o.Type === 'Transfer Out';
  }
  function inMatches(i) {
    return i && i.User === data.user && normDateStr_(i.Date) === normDateStr_(data.date) && i.Account === data.toAccount &&
      i.Currency === toResolved.wallet.Currency && sameAmount_(i.Amount, toAmount) && i.Type === 'Transfer In';
  }

  if (existingOut && existingIn) {
    if (!outMatches(existingOut) || !inMatches(existingIn)) return err_("এই request ID ভিন্ন ট্রান্সফার ডেটার সাথে আগে ব্যবহার হয়েছে।", "DUPLICATE_REQUEST");
    upsertTransferLedger_(data.fromWalletId, {TransferID:refId, RequestID:data.clientId||'', FromWalletID:data.fromWalletId, ToWalletID:data.toWalletId, FromAccount:data.fromAccount, ToAccount:data.toAccount, Amount:fromAmount, Currency:fromResolved.wallet.Currency, FromTxnID:outId, ToTxnID:inId, Status:'COMPLETED', LastError:'', CreatedBy:data.user, CreatedAt:ts, UpdatedAt:ts});
    if (String(data.fromWalletId) !== String(data.toWalletId)) upsertTransferLedger_(data.toWalletId, {TransferID:refId, RequestID:data.clientId||'', FromWalletID:data.fromWalletId, ToWalletID:data.toWalletId, FromAccount:data.fromAccount, ToAccount:data.toAccount, Amount:toAmount, Currency:toResolved.wallet.Currency, FromTxnID:outId, ToTxnID:inId, Status:'COMPLETED', LastError:'', CreatedBy:data.user, CreatedAt:ts, UpdatedAt:ts});
    return { status: "SUCCESS", message: "ট্রান্সফার সফল হয়েছে!", transactions: [
      txnResultObj_(existingOut.ID, existingOut.Date, existingOut.Type, existingOut.Currency, existingOut.Account, existingOut.SourceCategory, existingOut.WhereVendor, existingOut.Description, existingOut.Amount, existingOut.Note, existingOut.User, data.fromWalletId, fromResolved.wallet.WalletName),
      txnResultObj_(existingIn.ID, existingIn.Date, existingIn.Type, existingIn.Currency, existingIn.Account, existingIn.SourceCategory, existingIn.WhereVendor, existingIn.Description, existingIn.Amount, existingIn.Note, existingIn.User, data.toWalletId, toResolved.wallet.WalletName)
    ]};
  }

  // If debit exists but credit missing (cross-spreadsheet partial failure), complete only the missing credit.
  if (existingOut && !existingIn) {
    if (!outMatches(existingOut)) return err_("Transfer pair is incomplete or mismatched. Please repair before retrying.", "INCONSISTENT_STATE");
    // The credit must match the ORIGINAL intent recorded in the destination
    // wallet's TransferLedger before the debit. A retry carrying a different
    // amount/account/currency is refused, never credited. Without an intent
    // record (legacy partial state) recovery is refused for manual review
    // rather than guessing the credit from the retry payload.
    var creditIntent = findTransferLedgerRecord_(data.toWalletId, refId);
    if (!creditIntent || String(creditIntent.ToAccount) !== String(data.toAccount) ||
        String(creditIntent.FromAccount) !== String(data.fromAccount) ||
        String(creditIntent.Currency) !== String(toResolved.wallet.Currency) ||
        !sameAmount_(creditIntent.Amount, toAmount)) {
      return err_("Transfer pair is incomplete and the retry does not match the original transfer intent. Please contact admin/support.", "INCONSISTENT_STATE");
    }
    try {
      toResolved.sheet.appendRow([inId, data.date, "Transfer In", toResolved.wallet.Currency, data.toAccount, "Transfer", fromVendor, inDesc, toAmount, note, data.user, new Date()]);
      upsertTransferLedger_(data.fromWalletId, {TransferID:refId, RequestID:data.clientId||'', FromWalletID:data.fromWalletId, ToWalletID:data.toWalletId, FromAccount:data.fromAccount, ToAccount:data.toAccount, Amount:fromAmount, Currency:fromResolved.wallet.Currency, FromTxnID:outId, ToTxnID:inId, Status:'COMPLETED', LastError:'', CreatedBy:data.user, CreatedAt:ts, UpdatedAt:ts});
      upsertTransferLedger_(data.toWalletId, {TransferID:refId, RequestID:data.clientId||'', FromWalletID:data.fromWalletId, ToWalletID:data.toWalletId, FromAccount:data.fromAccount, ToAccount:data.toAccount, Amount:toAmount, Currency:toResolved.wallet.Currency, FromTxnID:outId, ToTxnID:inId, Status:'COMPLETED', LastError:'', CreatedBy:data.user, CreatedAt:ts, UpdatedAt:ts});
      cacheRemove_("txns", "txns_" + data.fromWalletId);
      cacheRemove_("txns", "txns_" + data.toWalletId);
      logAudit(data.user, "Transfer recovered (missing IN completed)", refId, data.fromWalletId + " -> " + data.toWalletId);
      return { status: "SUCCESS", message: "অসম্পূর্ণ ট্রান্সফার সম্পন্ন করা হয়েছে!", transactions: [
        txnResultObj_(existingOut.ID, existingOut.Date, existingOut.Type, existingOut.Currency, existingOut.Account, existingOut.SourceCategory, existingOut.WhereVendor, existingOut.Description, existingOut.Amount, existingOut.Note, existingOut.User, data.fromWalletId, fromResolved.wallet.WalletName),
        txnResultObj_(inId, data.date, "Transfer In", toResolved.wallet.Currency, data.toAccount, "Transfer", fromResolved.wallet.WalletName, inDesc, toAmount, note, data.user, data.toWalletId, toResolved.wallet.WalletName)
      ]};
    } catch (eRecover) {
      upsertTransferLedger_(data.fromWalletId, {TransferID:refId, RequestID:data.clientId||'', FromWalletID:data.fromWalletId, ToWalletID:data.toWalletId, FromAccount:data.fromAccount, ToAccount:data.toAccount, Amount:fromAmount, Currency:fromResolved.wallet.Currency, FromTxnID:outId, ToTxnID:inId, Status:'DEBIT_APPLIED_CREDIT_PENDING', LastError:String(eRecover), CreatedBy:data.user, CreatedAt:ts, UpdatedAt:nowStr()});
      logAudit(data.user, "Transfer recovery FAILED", refId, String(eRecover));
      return err_("ট্রান্সফার আংশিক সম্পন্ন হয়েছিল (ডেবিট হয়েছে, ক্রেডিট বাকি)। একই ট্রান্সফার আবার চেষ্টা করুন; সিস্টেম ডুপ্লিকেট ডেবিট করবে না।", "TRANSFER_INCOMPLETE");
    }
  }
  if (!existingOut && existingIn) {
    // Rare reverse partial state. Do not guess; require manual/admin review.
    return err_("Transfer pair is inconsistent (credit exists without debit). Please contact admin/support.", "INCONSISTENT_STATE");
  }

  var balErr = requireSufficientBalance_(data.fromWalletId, data.fromAccount, fromAmount, null);
  if (balErr) return balErr;

  // Record pending in both ledgers before cross-file writes.
  var ledgerRec = {TransferID:refId, RequestID:data.clientId||'', FromWalletID:data.fromWalletId, ToWalletID:data.toWalletId, FromAccount:data.fromAccount, ToAccount:data.toAccount, Amount:fromAmount, Currency:fromResolved.wallet.Currency, FromTxnID:outId, ToTxnID:inId, Status:'PENDING', LastError:'', CreatedBy:data.user, CreatedAt:ts, UpdatedAt:ts};
  // The destination wallet's ledger row records the CREDIT intent
  // (toAmount/toAccount/toCurrency) so partial-transfer recovery can validate
  // a retry against the original intent instead of trusting the retry payload.
  var ledgerRecTo = Object.assign({}, ledgerRec, {Amount:toAmount, Currency:toResolved.wallet.Currency});
  // Intent records are the recovery contract: if either cannot be written,
  // abort BEFORE any debit so a partial state can never be unrecoverable.
  try { upsertTransferLedger_(data.fromWalletId, ledgerRec); } catch(e) {
    return err_("ট্রান্সফার শুরু করা যায়নি (intent record লেখা যায়নি)। কোনো ডেবিট হয়নি; আবার চেষ্টা করুন।", "TRANSFER_INTENT_FAILED");
  }
  if (String(data.fromWalletId) !== String(data.toWalletId)) {
    try { upsertTransferLedger_(data.toWalletId, ledgerRecTo); } catch(e) {
      try { upsertTransferLedger_(data.fromWalletId, Object.assign({}, ledgerRec, {Status:'FAILED', LastError:String(e), UpdatedAt:nowStr()})); } catch(ignore) {}
      return err_("ট্রান্সফার শুরু করা যায়নি (destination intent record লেখা যায়নি)। কোনো ডেবিট হয়নি; আবার চেষ্টা করুন।", "TRANSFER_INTENT_FAILED");
    }
  }

  try {
    fromResolved.sheet.appendRow([outId, data.date, "Transfer Out", fromResolved.wallet.Currency,
      data.fromAccount, "Transfer", toVendor, outDesc, fromAmount, note, data.user, new Date()]);
  } catch (e1) {
    try { upsertTransferLedger_(data.fromWalletId, Object.assign({}, ledgerRec, {Status:'FAILED', LastError:String(e1), UpdatedAt:nowStr()})); } catch(e) {}
    return err_("ট্রান্সফার ব্যর্থ হয়েছে। কোনো ডেবিট করা হয়নি।", "TRANSFER_FAILED");
  }

  try { upsertTransferLedger_(data.fromWalletId, Object.assign({}, ledgerRec, {Status:'DEBIT_APPLIED', UpdatedAt:nowStr()})); } catch(e) {}

  try {
    toResolved.sheet.appendRow([inId, data.date, "Transfer In", toResolved.wallet.Currency,
      data.toAccount, "Transfer", fromVendor, inDesc, toAmount, note, data.user, new Date()]);
  } catch (e2) {
    var failRec = Object.assign({}, ledgerRec, {Status:'DEBIT_APPLIED_CREDIT_PENDING', LastError:String(e2), UpdatedAt:nowStr()});
    var failRecTo = Object.assign({}, ledgerRecTo, {Status:'DEBIT_APPLIED_CREDIT_PENDING', LastError:String(e2), UpdatedAt:nowStr()});
    try { upsertTransferLedger_(data.fromWalletId, failRec); } catch(e) {}
    try { upsertTransferLedger_(data.toWalletId, failRecTo); } catch(e) {}
    invalidateLedgersAfterPartialWrite_([data.fromWalletId, data.toWalletId]);
    logAudit(data.user, "Transfer partial failure (debit applied, credit pending)", refId, String(e2));
    return err_("ট্রান্সফার আংশিক হয়েছে: সোর্স ওয়ালেট থেকে টাকা কাটা হয়েছে কিন্তু ডেস্টিনেশন ওয়ালেটে যোগ হয়নি। একই ট্রান্সফার আবার চেষ্টা করুন (ডুপ্লিকেট ডেবিট হবে না)।", "TRANSFER_INCOMPLETE");
  }

  var doneRec = Object.assign({}, ledgerRec, {Status:'COMPLETED', LastError:'', UpdatedAt:nowStr()});
  var doneRecTo = Object.assign({}, ledgerRecTo, {Status:'COMPLETED', LastError:'', UpdatedAt:nowStr()});
  try { upsertTransferLedger_(data.fromWalletId, doneRec); } catch(e) {}
  if (String(data.fromWalletId) !== String(data.toWalletId)) { try { upsertTransferLedger_(data.toWalletId, doneRecTo); } catch(e) {} }

  logAudit(data.user, "Transfer", data.fromWalletId + " -> " + data.toWalletId, fromAmount + " " + fromResolved.wallet.Currency);
  cacheRemove_("txns", "txns_" + data.fromWalletId);
  if (data.fromWalletId !== data.toWalletId) cacheRemove_("txns", "txns_" + data.toWalletId);
  return {
    status: "SUCCESS", message: "ট্রান্সফার সফল হয়েছে!",
    transactions: [
      txnResultObj_(outId, data.date, "Transfer Out", fromResolved.wallet.Currency, data.fromAccount, "Transfer", toResolved.wallet.WalletName, outDesc, fromAmount, note, data.user, data.fromWalletId, fromResolved.wallet.WalletName),
      txnResultObj_(inId, data.date, "Transfer In", toResolved.wallet.Currency, data.toAccount, "Transfer", fromResolved.wallet.WalletName, inDesc, toAmount, note, data.user, data.toWalletId, toResolved.wallet.WalletName),
    ],
  };
}

// V2 transaction sheets always carry canonical headers on row 1
// (ensureWalletTransactionSheet_), so data starts at row 2.
function txnDataStartRow_(sheet) {
  return 2;
}

function findTxnRow_(sheet, id) {
  var lastRow = sheet.getLastRow();
  var start = txnDataStartRow_(sheet);
  if (lastRow < start) return -1;
  var ids = sheet.getRange(start, 1, lastRow - start + 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === String(id)) return start + i;
  }
  return -1;
}

function counterpartTxnId_(id) {
  if (typeof id !== "string") return null;
  if (id.slice(-4) === "_OUT") return id.slice(0, -4) + "_IN";
  if (id.slice(-3) === "_IN") return id.slice(0, -3) + "_OUT";
  if (id.slice(-2) === "_1") return id.slice(0, -2) + "_2";
  if (id.slice(-2) === "_2") return id.slice(0, -2) + "_1";
  return null;
}

function rowValsToObj_(vals) {
  var obj = {};
  for (var i = 0; i < TRANSACTION_HEADERS.length; i++) {
    obj[TRANSACTION_HEADERS[i]] = vals[i];
  }
  return obj;
}

function readTxnAt_(walletId, wallet, sheet, rowNum) {
  var vals = sheet.getRange(rowNum, 1, 1, TRANSACTION_HEADERS.length).getValues()[0];
  return { walletId: walletId, wallet: wallet, sheet: sheet, rowNum: rowNum, row: rowValsToObj_(vals) };
}

function requestFingerprint_(payload) {
  if (!payload || typeof payload !== "object") return "";
  var keys = Object.keys(payload).sort();
  var normalized = {};
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (key === "requestId" || key === "clientId") continue;
    normalized[key] = payload[key];
  }
  return JSON.stringify(normalized);
}

var REQUEST_JOURNAL_HEADERS = ['RequestID','Fingerprint','WalletID','Op','CreatedBy','CreatedAt'];

function getRequestJournalSheet_() {
  return getMasterOrCreateSheet_('RequestJournal', REQUEST_JOURNAL_HEADERS);
}

function requestJournalRecord_(requestId) {
  var key = String(requestId || "").trim();
  if (!key) return null;
  var sheet = getRequestJournalSheet_();
  var last = sheet.getLastRow();
  if (last < 2) return null;
  var rows = sheet.getRange(2, 1, last - 1, 2).getValues();
  for (var i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i][0] || "") === key) {
      return { fingerprint: String(rows[i][1] || ""), row: i + 2 };
    }
  }
  return null;
}

// Authoritative proof that a Request ID actually landed: either in the durable
// Master RequestJournal (update/delete/add) or in a wallet's own ledger rows.
// The script cache is only a fast-path hint (it can be evicted or, in older
// code, was written before the sheet append). A cache entry alone must NEVER
// turn a failed/unpersisted request into a false duplicate success.
function requestPersistedInLedger_(requestId) {
  var key = String(requestId || "").trim();
  if (!key) return false;
  // NOTE: the RequestJournal alone is NOT proof the row still exists; it only
  // proves the request once landed. Counting it here made delete-then-retry
  // return a false SUCCESS with no row restored.
  var ids = [];
  try { ids = getAllWalletIds_(); } catch (e) { return false; }
  for (var w = 0; w < ids.length; w++) {
    var resolved = null;
    try { resolved = resolveWalletSheet_(ids[w]); } catch (e) { continue; }
    if (!resolved || !resolved.spreadsheet) continue;
    var ss = resolved.spreadsheet;
    var txSheet = ss.getSheetByName("Transactions");
    if (txSheet && txSheet.getLastRow() >= 2) {
      var txIds = txSheet.getRange(2, 1, txSheet.getLastRow() - 1, 1).getValues();
      for (var i = 0; i < txIds.length; i++) {
        var id = String(txIds[i][0] || "");
        if (id === key || id === key + "_1" || id === key + "_OUT") return true;
      }
    }
    var tlSheet = ss.getSheetByName("TransferLedger");
    if (tlSheet && tlSheet.getLastRow() >= 2) {
      var tlIds = tlSheet.getRange(2, 2, tlSheet.getLastRow() - 1, 1).getValues();
      for (var j = 0; j < tlIds.length; j++) {
        if (String(tlIds[j][0] || "") === key) return true;
      }
    }
  }
  return false;
}

function findTransferLedgerRecord_(walletId, transferId) {
  try {
    var sheet = getTransferLedgerSheet_(walletId);
    var last = sheet.getLastRow();
    if (last < 2) return null;
    var headers = ['TransferID','RequestID','FromWalletID','ToWalletID','FromAccount','ToAccount','Amount','Currency','FromTxnID','ToTxnID','Status','LastError','CreatedBy','CreatedAt','UpdatedAt'];
    var rows = sheet.getRange(2, 1, last - 1, headers.length).getValues();
    for (var i = rows.length - 1; i >= 0; i--) {
      if (String(rows[i][0]) === String(transferId)) {
        var rec = {};
        for (var j = 0; j < headers.length; j++) rec[headers[j]] = rows[i][j];
        return rec;
      }
    }
  } catch (e) { return null; }
  return null;
}

function guardDuplicateRequest_(requestId, payload) {
  if (!requestId && requestId !== 0) return null;
  var key = String(requestId).trim();
  if (!key) return null;
  var sig = requestFingerprint_(payload);
  var journal = requestJournalRecord_(key);
  var known = journal ? journal.fingerprint : cacheGet_("txnRequests", key);
  if (known === undefined) return { deduped: false };
  if (!requestPersistedInLedger_(key)) {
    if (journal) {
      var journalOp = "";
      try { journalOp = String(JSON.parse(journal.fingerprint).op || ""); } catch (e) {}
      if (journalOp === "addTransaction") {
        // The row was created and later deleted. Replaying must neither
        // resurrect it nor claim success for a record that does not exist.
        return { status: "ERROR", message: "এই request ID আগে ব্যবহার করা হয়েছে এবং রেকর্ডটি মুছে ফেলা হয়েছে।", code: "DUPLICATE_REQUEST" };
      }
      // update/delete (and other journaled ops): the journal is the durable
      // proof the operation landed, even though the row is gone/changed.
      if (String(known) === String(sig)) return { deduped: true };
      return { status: "ERROR", message: "এই request ID আগে ভিন্ন তথ্য দিয়ে ব্যবহার করা হয়েছে।", code: "DUPLICATE_REQUEST" };
    }
    // Cache-only marker with no persisted row: a previous attempt failed
    // validation or its sheet write did not land. Safe to retry.
    cacheRemove_("txnRequests", key);
    return { deduped: false };
  }
  if (String(known) === String(sig)) return { deduped: true };
  return { status: "ERROR", message: "এই request ID আগে ভিন্ন তথ্য দিয়ে ব্যবহার করা হয়েছে।", code: "DUPLICATE_REQUEST" };
}

// Called ONLY after the transaction/transfer has been persisted successfully.
function commitDuplicateRequest_(requestId, payload) {
  if (!requestId && requestId !== 0) return;
  var key = String(requestId).trim();
  if (!key) return;
  var sig = requestFingerprint_(payload);
  var walletId = payload && payload.walletId ? String(payload.walletId) : "";
  var op = payload && payload.op ? String(payload.op) : "";
  var user = payload && payload.user ? String(payload.user) : "";
  try {
    var sheet = getRequestJournalSheet_();
    var existing = requestJournalRecord_(key);
    if (existing) {
      sheet.getRange(existing.row, 1, 1, REQUEST_JOURNAL_HEADERS.length)
        .setValues([[key, sig, spreadsheetSafeText_(walletId), spreadsheetSafeText_(op), spreadsheetSafeText_(user), nowStr()]]);
    } else {
      sheet.appendRow([key, sig, spreadsheetSafeText_(walletId), spreadsheetSafeText_(op), spreadsheetSafeText_(user), nowStr()]);
    }
  } catch (e) {
    // Persisted ledger rows remain the authoritative proof; still surface a
    // journal write failure in the audit trail instead of swallowing it.
    try { logAudit(user || 'system', 'RequestJournal write failed', key, String(e)); } catch (ignore) {}
  }
  cachePut_("txnRequests", key, sig);
}

function findPairByIds_(sheetA, idA, sheetB, idB) {
  var rowA = findTxnRow_(sheetA, idA);
  var rowB = findTxnRow_(sheetB, idB);
  var objA = null, objB = null;
  if (rowA !== -1) objA = rowValsToObj_(sheetA.getRange(rowA, 1, 1, TRANSACTION_HEADERS.length).getValues()[0]);
  if (rowB !== -1) objB = rowValsToObj_(sheetB.getRange(rowB, 1, 1, TRANSACTION_HEADERS.length).getValues()[0]);
  return { rowA: rowA, rowB: rowB, objA: objA, objB: objB, complete: !!objA && !!objB };
}

function locateTransferPair_(id, walletId, username) {
  var resolved = resolveWalletSheet_(walletId);
  if (!resolved) return { isTransfer: false, notFound: true };
  var rowNum = findTxnRow_(resolved.sheet, id);
  if (rowNum === -1) return { isTransfer: false, notFound: true };

  var sideA = readTxnAt_(walletId, resolved.wallet, resolved.sheet, rowNum);
  if (sideA.row.Type !== "Transfer Out" && sideA.row.Type !== "Transfer In") {
    return { isTransfer: false, single: sideA };
  }

  var counterpartId = counterpartTxnId_(id);
  if (!counterpartId) return { isTransfer: true, broken: true };

  var sameSheetRow = findTxnRow_(resolved.sheet, counterpartId);
  if (sameSheetRow !== -1) {
    return { isTransfer: true, sideA: sideA, sideB: readTxnAt_(walletId, resolved.wallet, resolved.sheet, sameSheetRow) };
  }

  var user = getUserRecord_(username);
  var accessibleIds = user ? getUserWalletAccess_(user) : [];
  for (var i = 0; i < accessibleIds.length; i++) {
    var otherId = accessibleIds[i];
    if (String(otherId) === String(walletId)) continue;
    var other = resolveWalletSheet_(otherId);
    if (!other) continue;
    var otherRowNum = findTxnRow_(other.sheet, counterpartId);
    if (otherRowNum !== -1) {
      return { isTransfer: true, sideA: sideA, sideB: readTxnAt_(otherId, other.wallet, other.sheet, otherRowNum) };
    }
  }
  return { isTransfer: true, broken: true };
}

function updateTransaction(data, adminUsername) {
  setupDatabase();
  var walletId = data.walletId;
  if (!walletId) return err_("walletId is required to update a transaction.");
  var permErr = authorize_(adminUsername, "MANAGE_TRANSACTIONS", [walletId]);
  if (permErr) return permErr;

  var resolved = resolveWalletSheet_(walletId);
  if (!resolved) return err_("Wallet পাওয়া যায়নি!");
  var rowNum = findTxnRow_(resolved.sheet, data.id);
  if (rowNum === -1) return err_("লেনদেন পাওয়া যায়নি!");

  var currentType = resolved.sheet.getRange(rowNum, 3, 1, 1).getValue();
  if (isSystemEffectType_(currentType)) {
    return err_("এই লেনদেনটি Loan/Savings/Shop ব্যবস্থাপনার অংশ — সংশ্লিষ্ট মডিউল থেকেই পরিবর্তন করুন।", "SYSTEM_EFFECT_ROW");
  }
  if (currentType === "Transfer Out" || currentType === "Transfer In") {
    return updateTransferPair_(data, adminUsername);
  }

  var rowValues = resolved.sheet.getRange(rowNum, 1, 1, TRANSACTION_HEADERS.length).getValues()[0];
  var existing = rowValsToObj_(rowValues);
  var requestKey = data.requestId || data.clientId;
  var normalizedType = data.type !== undefined ? data.type : existing.Type;
  var normalizedDate = data.date !== undefined ? data.date : existing.Date;
  var normalizedAmount = data.amount !== undefined ? amountOf_(toCents_(data.amount)) : existing.Amount;
  var normalizedAccount = data.account !== undefined ? data.account : existing.Account;
  var sourceCategory = spreadsheetSafeText_(data.sourceCategory !== undefined ? (data.sourceCategory || "Other") : (existing.SourceCategory || "Other"));
  var whereVendor = spreadsheetSafeText_(data.whereVendor !== undefined ? (data.whereVendor || "") : (existing.WhereVendor || ""));
  var description = spreadsheetSafeText_(data.description !== undefined ? (data.description || "") : (existing.Description || ""));
  var note = spreadsheetSafeText_(data.note !== undefined ? (data.note || "") : (existing.Note || ""));

  var updatePayload = requestKey ? {
    op: "updateTransaction",
    id: data.id,
    walletId: walletId,
    type: normalizedType,
    date: normalizedDate,
    amount: normalizedAmount,
    account: normalizedAccount,
    sourceCategory: sourceCategory,
    whereVendor: whereVendor,
    description: description,
    note: note,
    user: adminUsername,
  } : null;
  if (requestKey) {
    var dedup = guardDuplicateRequest_(requestKey, updatePayload);
    if (dedup && dedup.status === "ERROR") return dedup;
    if (dedup && dedup.deduped) {
      return {
        status: "SUCCESS",
        message: "লেনদেন আগেই আপডেট হয়ে গেছে।",
        transaction: txnResultObj_(existing.ID, existing.Date, existing.Type, existing.Currency, existing.Account, existing.SourceCategory, existing.WhereVendor, existing.Description, existing.Amount, existing.Note, existing.User, walletId, resolved.wallet.WalletName),
      };
    }
  }

  // A5: an Archived wallet's records are read-only (checked after the
  // idempotent-replay return above, which writes nothing).
  var updateActiveErr = requireActiveWallet_(walletId);
  if (updateActiveErr) return updateActiveErr;

  // A simple transaction can only stay Income/Expense. Allowing it to morph
  // into a Transfer or loan-effect type here would create an orphan transfer
  // pair or a loan balance change with no backing loan record.
  if (normalizedType !== "Income" && normalizedType !== "Expense") return err_("Invalid transaction type.");
  var accountErr = requireActiveAccount_(walletId, normalizedAccount);
  if (accountErr) return accountErr;
  var editDecimals = walletCurrencyDecimals_(walletId);
  if (!isValidAmount_(data.amount !== undefined ? data.amount : existing.Amount, editDecimals)) return err_(amountError_(data.amount !== undefined ? data.amount : existing.Amount, { decimals: editDecimals }), "INVALID_AMOUNT");
  if (!isValidTransactionDate_(normalizedDate)) return err_("Invalid date.");
  if (data.date !== undefined && isFutureTransactionDate_(normalizedDate)) return futureDateError_();
  if (data.currency && data.currency !== resolved.wallet.Currency) {
    return err_("Transaction currency does not match Wallet currency.");
  }

  var amount = normalizedAmount;
  if (normalizedType === "Expense") {
    var balErr = requireSufficientBalance_(walletId, normalizedAccount, amount, data.id);
    if (balErr) return balErr;
  }
  // Reversal guard: removing the old effect (e.g. shrinking spent income, or
  // moving it to another account) must not drive any account negative.
  var negErr = requireNonNegativeAfter_([
    { walletId: walletId, account: existing.Account, deltaCents: -txnEffectCents_(existing.Type, existing.Amount) },
    { walletId: walletId, account: normalizedAccount, deltaCents: txnEffectCents_(normalizedType, amount) },
  ]);
  if (negErr) return negErr;

  var originalUser = existing.User;
  resolved.sheet.getRange(rowNum, 2, 1, 9).setValues([[
    normalizedDate, normalizedType, resolved.wallet.Currency, normalizedAccount, sourceCategory,
    whereVendor, description, amount, note,
  ]]);
  logAudit(adminUsername, "Transaction updated", walletId, data.id);
  cacheRemove_("txns", "txns_" + walletId);
  commitDuplicateRequest_(requestKey, updatePayload);
  return {
    status: "SUCCESS", message: "লেনদেন সফলভাবে আপডেট হয়েছে!",
    transaction: txnResultObj_(data.id, normalizedDate, normalizedType, resolved.wallet.Currency, normalizedAccount, sourceCategory, whereVendor, description, amount, note, originalUser, walletId, resolved.wallet.WalletName),
  };
}

function getTransferPair(id, walletId, username) {
  setupDatabase();
  if (!id) return err_("Transaction id is required.");
  if (!walletId) return err_("walletId is required.");
  var permErr = requirePermission_(username, "MANAGE_TRANSACTIONS");
  if (permErr) return permErr;
  var accessErr = requireWalletAccess_(username, walletId);
  if (accessErr) return accessErr;

  var pair = locateTransferPair_(id, walletId, username);
  if (!pair.isTransfer || pair.notFound) return err_("Transfer record not found.");
  if (pair.broken) return err_("Transfer pair is incomplete or broken.");

  var outSide = pair.sideA.row.Type === "Transfer Out" ? pair.sideA : (pair.sideB.row.Type === "Transfer Out" ? pair.sideB : null);
  var inSide = pair.sideA.row.Type === "Transfer In" ? pair.sideA : (pair.sideB.row.Type === "Transfer In" ? pair.sideB : null);
  if (!outSide || !inSide) return err_("Transfer pair is invalid.");

  if (!hasWalletAccess_(username, outSide.walletId) || !hasWalletAccess_(username, inSide.walletId)) {
    return walletAccessDenied_();
  }

  return {
    status: "SUCCESS",
    date: outSide.row.Date,
    note: outSide.row.Note || "",
    description: outSide.row.Description || "",
    out: {
      id: outSide.row.ID,
      walletId: outSide.walletId,
      walletName: (outSide.wallet && (outSide.wallet.WalletName || outSide.wallet.Name)) || outSide.walletId,
      account: outSide.row.Account,
      amount: outSide.row.Amount,
      currency: outSide.row.Currency
    },
    in: {
      id: inSide.row.ID,
      walletId: inSide.walletId,
      walletName: (inSide.wallet && (inSide.wallet.WalletName || inSide.wallet.Name)) || inSide.walletId,
      account: inSide.row.Account,
      amount: inSide.row.Amount,
      currency: inSide.row.Currency
    }
  };
}

function updateTransferPair_(data, adminUsername) {
  var pair = locateTransferPair_(data.id, data.walletId, adminUsername);
  if (!pair.isTransfer || pair.notFound) return err_("লেনদেন পাওয়া যায়নি!");
  if (pair.broken) return err_("এই ট্রান্সফারের একপাশ পাওয়া যায়নি। নিরাপত্তার জন্য এটি অটো-এডিট করা হবে না।");

  if (!hasWalletAccess_(adminUsername, pair.sideA.walletId) || !hasWalletAccess_(adminUsername, pair.sideB.walletId)) {
    return err_("You do not have access to this wallet.");
  }

  var outSide = pair.sideA.row.Type === "Transfer Out" ? pair.sideA : (pair.sideB.row.Type === "Transfer Out" ? pair.sideB : null);
  var inSide = pair.sideA.row.Type === "Transfer In" ? pair.sideA : (pair.sideB.row.Type === "Transfer In" ? pair.sideB : null);
  if (!outSide || !inSide) return err_("ট্রান্সফার পেয়ার সঠিক নয়।");

  if (!isValidAmount_(data.fromAmount, outSide.row.Currency)) return err_(amountError_(data.fromAmount, { currency: outSide.row.Currency }), "INVALID_AMOUNT");
  var newFromAmount = amountOf_(toCents_(data.fromAmount));
  var hasToAmount = data.toAmount !== undefined && data.toAmount !== "" && data.toAmount !== null;
  var pairSameCurrency = String(outSide.row.Currency) === String(inSide.row.Currency);
  if (!pairSameCurrency && !hasToAmount) {
    return err_("ভিন্ন কারেন্সিতে প্রাপ্ত পরিমাণ (toAmount) অবশ্যই দিতে হবে।", "TO_AMOUNT_REQUIRED");
  }
  var rawToAmount = hasToAmount ? data.toAmount : data.fromAmount;
  if (!isValidAmount_(rawToAmount, inSide.row.Currency)) return err_(amountError_(rawToAmount, { currency: inSide.row.Currency }), "INVALID_AMOUNT");
  if (pairSameCurrency && hasToAmount && !sameAmount_(data.fromAmount, data.toAmount)) {
    return err_("একই কারেন্সিতে পাঠানো ও পাওয়া পরিমাণ সমান হতে হবে।", "AMOUNT_MISMATCH");
  }
  var newToAmount = amountOf_(toCents_(rawToAmount));
  if (data.date && !isValidTransactionDate_(data.date)) return err_("Invalid date.");
  if (data.date && isFutureTransactionDate_(data.date)) return futureDateError_();
  var balErr = requireSufficientBalance_(outSide.walletId, outSide.row.Account, newFromAmount, outSide.row.ID);
  if (balErr) return balErr;
  // Shrinking the credit side after it was spent must not go negative.
  var pairNegErr = requireNonNegativeAfter_([
    { walletId: inSide.walletId, account: inSide.row.Account, deltaCents: toCents_(newToAmount) - centsOf_(inSide.row.Amount) },
  ]);
  if (pairNegErr) return pairNegErr;
  // A5: editing either side of a transfer/bank pair writes to BOTH wallets,
  // so an Archived wallet on either side makes the pair read-only. Checked
  // after amount/date/balance validation, immediately before any write.
  var pairActiveErr = requireActiveWallets_([pair.sideA.walletId, pair.sideB.walletId]);
  if (pairActiveErr) return pairActiveErr;

  var newDate = data.date || outSide.row.Date;
  var newNote = spreadsheetSafeText_(data.note !== undefined ? data.note : outSide.row.Note);
  var descriptionExplicitlyChanged = data.description !== undefined && data.description !== outSide.row.Description;
  var newOutDescription = spreadsheetSafeText_(data.description !== undefined ? data.description : outSide.row.Description);
  var newInDescription = spreadsheetSafeText_(descriptionExplicitlyChanged ? data.description : inSide.row.Description);

  outSide.sheet.getRange(outSide.rowNum, 2, 1, 9).setValues([[
    newDate, outSide.row.Type, outSide.row.Currency, outSide.row.Account, outSide.row.SourceCategory, outSide.row.WhereVendor, newOutDescription, newFromAmount, newNote,
  ]]);
  try {
    inSide.sheet.getRange(inSide.rowNum, 2, 1, 9).setValues([[
      newDate, inSide.row.Type, inSide.row.Currency, inSide.row.Account, inSide.row.SourceCategory, inSide.row.WhereVendor, newInDescription, newToAmount, newNote,
    ]]);
  } catch (e2) {
    // best-effort rollback of source row
    try {
      outSide.sheet.getRange(outSide.rowNum, 2, 1, 9).setValues([[outSide.row.Date, outSide.row.Type, outSide.row.Currency, outSide.row.Account, outSide.row.SourceCategory, outSide.row.WhereVendor, outSide.row.Description, outSide.row.Amount, outSide.row.Note]]);
    } catch(e3) {}
    invalidateLedgersAfterPartialWrite_([outSide.walletId, inSide.walletId]);
    return err_("ট্রান্সফার আপডেট আংশিকভাবে ব্যর্থ হয়েছে। দয়া করে ট্রান্সফারটি যাচাই করুন।", "TRANSFER_UPDATE_FAILED");
  }

  var refId = String(outSide.row.ID || '').replace(/_OUT$/, '').replace(/_1$/, '');
  var ts = nowStr();
  var rec = {TransferID:refId, RequestID:'', FromWalletID:outSide.walletId, ToWalletID:inSide.walletId, FromAccount:outSide.row.Account, ToAccount:inSide.row.Account, Amount:newFromAmount, Currency:outSide.row.Currency, FromTxnID:outSide.row.ID, ToTxnID:inSide.row.ID, Status:'COMPLETED', LastError:'', CreatedBy:adminUsername, CreatedAt:ts, UpdatedAt:ts};
  try { upsertTransferLedger_(outSide.walletId, rec); } catch(e) {}
  if (String(outSide.walletId) !== String(inSide.walletId)) {
    try { upsertTransferLedger_(inSide.walletId, Object.assign({}, rec, {Amount:newToAmount, Currency:inSide.row.Currency})); } catch(e) {}
  }

  logAudit(adminUsername, "Transfer updated", refId, newFromAmount + " " + outSide.row.Currency);
  cacheRemove_("txns", "txns_" + outSide.walletId);
  if (String(outSide.walletId) !== String(inSide.walletId)) cacheRemove_("txns", "txns_" + inSide.walletId);
  return { status: "SUCCESS", message: "ট্রান্সফার আপডেট হয়েছে!" };
}

function deleteTransaction(id, adminUsernameOrWalletId, maybeAdminUsername, requestId) {
  setupDatabase();
  var walletId = typeof maybeAdminUsername === "string" ? String(adminUsernameOrWalletId || "") : "";
  var adminUsername = typeof maybeAdminUsername === "string" ? maybeAdminUsername : adminUsernameOrWalletId;
  if (!walletId) return err_("walletId is required to delete a transaction.");
  var permErr = authorize_(adminUsername, "MANAGE_TRANSACTIONS", [walletId]);
  if (permErr) return permErr;

  var deletePayload = requestId ? {
    op: "deleteTransaction", id: id, walletId: walletId, user: adminUsername,
  } : null;
  if (requestId) {
    var dedup = guardDuplicateRequest_(requestId, deletePayload);
    if (dedup && dedup.status === "ERROR") return dedup;
    if (dedup && dedup.deduped) {
      return { status: "SUCCESS", message: "লেনদেন ইতিমধ্যে মুছে ফেলা হয়েছে!", deletedIds: [id] };
    }
  }

  // A5: an Archived wallet's records are read-only (after the
  // idempotent-replay return above, which writes nothing).
  var deleteActiveErr = requireActiveWallet_(walletId);
  if (deleteActiveErr) return deleteActiveErr;

  var resolved = resolveWalletSheet_(walletId);
  if (!resolved) return err_("Wallet পাওয়া যায়নি!");
  var rowNum = findTxnRow_(resolved.sheet, id);
  if (rowNum === -1) return err_("লেনদেন পাওয়া যায়নি!");

  var type = String(resolved.sheet.getRange(rowNum, 3, 1, 1).getValue());
  if (isSystemEffectType_(type)) return err_("এই লেনদেনটি Loan/Savings/Shop লেজারের অংশ — সংশ্লিষ্ট মডিউল থেকেই মুছুন।", "SYSTEM_EFFECT_ROW");

  if (type === "Transfer Out" || type === "Transfer In") {
    var pair = locateTransferPair_(id, walletId, adminUsername);
    if (!pair.isTransfer || pair.broken || pair.notFound) {
      // Never delete one side of a transfer: the counterpart may live in a
      // wallet the caller cannot access, and deleting only this side would
      // create or destroy money.
      return err_("এই ট্রান্সফারের অপর পাশ পাওয়া যায়নি বা আপনার অ্যাক্সেস নেই — একপাশ মুছে ফেলা যাবে না।", "TRANSFER_PAIR_INACCESSIBLE");
    }
    if (!hasWalletAccess_(adminUsername, pair.sideA.walletId) || !hasWalletAccess_(adminUsername, pair.sideB.walletId)) {
      return walletAccessDenied_();
    }
    // A5: deleting a pair writes to BOTH wallets; Archived on either side
    // (incl. the counterpart wallet) makes the pair read-only.
    var delPairActiveErr = requireActiveWallets_([pair.sideA.walletId, pair.sideB.walletId]);
    if (delPairActiveErr) return delPairActiveErr;
    var outSide = pair.sideA.row.Type === "Transfer Out" ? pair.sideA : pair.sideB;
    var inSide = pair.sideA.row.Type === "Transfer In" ? pair.sideA : pair.sideB;
    if (outSide.row.Type !== "Transfer Out" || inSide.row.Type !== "Transfer In") {
      return err_("ট্রান্সফার পেয়ার সঠিক নয়।", "INCONSISTENT_STATE");
    }
    var delPairNegErr = requireNonNegativeAfter_([
      { walletId: inSide.walletId, account: inSide.row.Account, deltaCents: -centsOf_(inSide.row.Amount) },
    ]);
    if (delPairNegErr) return delPairNegErr;
    // delete lower row index second per sheet when same sheet
    var rowsBySheet = {};
    [outSide, inSide].forEach(function(side){
      var k = side.walletId + '|' + (side.sheet.getSheetId ? side.sheet.getSheetId() : 's');
      if (!rowsBySheet[k]) rowsBySheet[k] = { sheet: side.sheet, rows: [], walletId: side.walletId };
      rowsBySheet[k].rows.push(side.rowNum);
    });
    Object.keys(rowsBySheet).forEach(function(k){
      var item = rowsBySheet[k];
      item.rows.sort(function(a,b){return b-a;}).forEach(function(r){ item.sheet.deleteRow(r); });
    });
    var refId = String((outSide.row && outSide.row.ID) || id).replace(/_OUT$/,'').replace(/_IN$/,'').replace(/_1$/,'').replace(/_2$/,'');
    var ts = nowStr();
    var rec = {TransferID:refId, RequestID:requestId||'', FromWalletID:outSide.walletId, ToWalletID:inSide.walletId, FromAccount:outSide.row.Account, ToAccount:inSide.row.Account, Amount:outSide.row.Amount, Currency:outSide.row.Currency, FromTxnID:outSide.row.ID, ToTxnID:inSide.row.ID, Status:'DELETED', LastError:'', CreatedBy:adminUsername, CreatedAt:ts, UpdatedAt:ts};
    try { upsertTransferLedger_(outSide.walletId, rec); } catch(e) {}
    if (String(outSide.walletId) !== String(inSide.walletId)) {
      try { upsertTransferLedger_(inSide.walletId, Object.assign({}, rec, {Amount:inSide.row.Amount, Currency:inSide.row.Currency})); } catch(e) {}
    }
    cacheRemove_("txns", "txns_" + outSide.walletId);
    if (String(outSide.walletId) !== String(inSide.walletId)) cacheRemove_("txns", "txns_" + inSide.walletId);
    logAudit(adminUsername, "Transfer deleted", refId, outSide.walletId + ' -> ' + inSide.walletId);
    commitDuplicateRequest_(requestId, deletePayload);
    return { status: "SUCCESS", message: "লেনদেন মুছে ফেলা হয়েছে!" };
  }

  var existingRow = rowValsToObj_(resolved.sheet.getRange(rowNum, 1, 1, TRANSACTION_HEADERS.length).getValues()[0]);
  var delNegErr = requireNonNegativeAfter_([
    { walletId: walletId, account: existingRow.Account, deltaCents: -txnEffectCents_(existingRow.Type, existingRow.Amount) },
  ]);
  if (delNegErr) return delNegErr;
  resolved.sheet.deleteRow(rowNum);
  cacheRemove_("txns", "txns_" + walletId);
  logAudit(adminUsername, "Transaction deleted", walletId, id);
  commitDuplicateRequest_(requestId, deletePayload);
  return { status: "SUCCESS", message: "লেনদেন মুছে ফেলা হয়েছে!" };
}

function getTransactions(username, opts) {
  setupDatabase();
  var permErr = requirePermission_(username, "VIEW_TRANSACTIONS");
  if (permErr) return permErr;

  var user = getUserRecord_(username);
  var accessible = getUserWalletAccess_(user);
  var walletIds = opts.walletId ? [opts.walletId] : accessible;
  walletIds = walletIds.filter(function (id) { return accessible.indexOf(String(id)) !== -1; });

  var all = [];
  walletIds.forEach(function (id) {
    var resolved = resolveWalletSheet_(id);
    if (resolved) all = all.concat(readWalletTransactions_(resolved.sheet, resolved.wallet));
  });

  var f = opts.filters || {};
  if (f.type) all = all.filter(function (t) { return t.Type.toLowerCase().indexOf(String(f.type).toLowerCase()) !== -1; });
  if (f.currency) all = all.filter(function (t) { return t.Currency === f.currency; });
  if (f.date) all = all.filter(function (t) { return t.Date === f.date; });
  if (f.description) all = all.filter(function (t) { return (t.Description || "").toLowerCase().indexOf(String(f.description).toLowerCase()) !== -1; });
  if (f.user) all = all.filter(function (t) { return t.User === f.user; });

  all.sort(function (a, b) { return new Date(b.Date) - new Date(a.Date); });

  var page = opts.page || 1, pageSize = opts.pageSize || 15;
  var total = all.length, totalPages = Math.max(1, Math.ceil(total / pageSize));
  var pageItems = all.slice((page - 1) * pageSize, page * pageSize);

  return { status: "SUCCESS", transactions: pageItems, page: page, pageSize: pageSize, total: total, totalPages: totalPages };
}


// Paginated older-history read for fast login. Same authorization as
// getTransactions (VIEW_TRANSACTIONS + wallet access); read-only.
// Sort is stable: Date desc, then ID desc, then WalletID asc, so a cursor
// (beforeDate + beforeId [+ beforeWalletId]) never duplicates or skips a row
// even when many rows share a date. limit defaults to 50, capped at 200.
function txnPageCompare_(a, b) {
  var da = String(a.Date || ""), db = String(b.Date || "");
  if (da !== db) return da < db ? 1 : -1;
  var ia = String(a.ID || ""), ib = String(b.ID || "");
  if (ia !== ib) return ia < ib ? 1 : -1;
  var wa = String(a.WalletID || ""), wb = String(b.WalletID || "");
  if (wa !== wb) return wa < wb ? -1 : 1;
  return 0;
}

function getTransactionsPage(username, opts) {
  setupDatabase();
  var permErr = requirePermission_(username, "VIEW_TRANSACTIONS");
  if (permErr) return permErr;
  opts = opts || {};
  if (typeof opts !== "object" || Array.isArray(opts)) {
    return errCode_(ERR.INVALID_PARAMS, "getTransactionsPage options must be an object.");
  }

  var user = getUserRecord_(username);
  if (!user) return errCode_(ERR.INVALID_SESSION, "ইউজার পাওয়া যায়নি!");
  var accessible = getUserWalletAccess_(user);

  var walletIds;
  if (opts.walletId !== undefined && opts.walletId !== null && opts.walletId !== "") {
    if (accessible.indexOf(String(opts.walletId)) === -1) return walletAccessDenied_();
    walletIds = [String(opts.walletId)];
  } else {
    // Match the getInitialData dataset: active accessible wallets only.
    var activeIds = {};
    getWallets(username).forEach(function (w) { activeIds[String(w.WalletID)] = true; });
    walletIds = accessible.filter(function (id) { return activeIds[String(id)]; });
  }

  var all = [];
  walletIds.forEach(function (id) {
    var resolved = resolveWalletSheet_(id);
    if (resolved) all = all.concat(readWalletTransactions_(resolved.sheet, resolved.wallet));
  });

  if (opts.search !== undefined && opts.search !== null && String(opts.search).trim() !== "") {
    var needle = String(opts.search).trim().toLowerCase();
    all = all.filter(function (t) {
      var hay = [t.ID, t.Type, t.SourceCategory, t.WhereVendor, t.Description,
        t.Note, t.User, t.Account, t.WalletName, t.Amount, t.Date]
        .map(function (v) { return v === undefined || v === null ? "" : String(v); })
        .join(" ").toLowerCase();
      return hay.indexOf(needle) !== -1;
    });
  }

  all.sort(txnPageCompare_);
  var totalCount = all.length;

  var start = 0;
  var hasBeforeDate = opts.beforeDate !== undefined && opts.beforeDate !== null && opts.beforeDate !== "";
  var hasBeforeId = opts.beforeId !== undefined && opts.beforeId !== null && opts.beforeId !== "";
  if (hasBeforeDate && !isValidTransactionDate_(opts.beforeDate)) {
    return errCode_(ERR.INVALID_PARAMS, "beforeDate must be a valid yyyy-MM-dd date.");
  }
  if (hasBeforeDate && hasBeforeId) {
    var cursor = {
      Date: opts.beforeDate, ID: String(opts.beforeId),
      WalletID: opts.beforeWalletId ? String(opts.beforeWalletId) : "",
    };
    // First row strictly after the cursor in sort order. Without
    // beforeWalletId, rows sharing date+id in other wallets sort after the
    // empty wallet id, so none of them is skipped.
    while (start < all.length && txnPageCompare_(all[start], cursor) <= 0) start++;
  } else if (hasBeforeDate) {
    while (start < all.length && String(all[start].Date || "") >= opts.beforeDate) start++;
  } else if (hasBeforeId) {
    var found = -1;
    for (var i = 0; i < all.length; i++) {
      if (String(all[i].ID) === String(opts.beforeId) &&
          (!opts.beforeWalletId || String(all[i].WalletID) === String(opts.beforeWalletId))) {
        found = i; break;
      }
    }
    if (found === -1) return errCode_(ERR.INVALID_PARAMS, "beforeId was not found in the accessible transactions.");
    start = found + 1;
  }

  var limit = 50;
  if (opts.limit !== undefined && opts.limit !== null) {
    if (typeof opts.limit !== "number" || !isFinite(opts.limit)) {
      return errCode_(ERR.INVALID_PARAMS, "limit must be a number.");
    }
    limit = Math.floor(opts.limit);
    if (limit < 1) limit = 1;
    if (limit > 200) limit = 200;
  }

  var pageItems = all.slice(start, start + limit);
  var hasMore = start + pageItems.length < all.length;
  var last = pageItems.length ? pageItems[pageItems.length - 1] : null;
  var nextCursor = hasMore && last ? {
    beforeDate: String(last.Date || ""), beforeId: String(last.ID || ""),
    beforeWalletId: String(last.WalletID || ""),
  } : null;

  return {
    status: "SUCCESS",
    transactions: pageItems,
    totalCount: totalCount,
    returnedCount: pageItems.length,
    limit: limit,
    hasMore: hasMore,
    nextCursor: nextCursor,
    page: { limit: limit, returnedCount: pageItems.length, totalCount: totalCount, hasMore: hasMore, nextCursor: nextCursor },
  };
}
