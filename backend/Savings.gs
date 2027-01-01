// ============================================================
// সঞ্চয় (SAVINGS) MODULE
// ============================================================
// Three savings kinds share one plan table (SavingsPlans) and keep their
// ledgers in dedicated sheets:
//   GROUP    -> SavingsGroupMembers / SavingsGroupObligations / SavingsGroupRounds
//   FIXED    -> SavingsFixedInstallments
//   FLEXIBLE -> SavingsFlexDeposits / SavingsFlexWithdrawals
//
// Every money movement is ALSO written into the owning wallet's transaction
// sheet under dedicated types that change the wallet balance but are NEVER
// counted as Income/Expense (see Database.gs getAccountBalance_ and
// Reports.gs):
//   flex deposit        -> "Savings Deposit"      (wallet -)
//   flex withdrawal     -> "Savings Withdrawal"   (wallet +)
//   group contribution  -> "Savings Contribution" (wallet -)
//   group payout        -> "Savings Payout"       (wallet +)
//   fixed installment   -> "Savings Payment"      (wallet -)
//
// Currency is ALWAYS derived from the selected wallet; a client-supplied
// currency is only cross-checked and rejected on mismatch. Creating a plan
// itself NEVER moves money — only the explicit ledger actions above do.
// ============================================================

// ---------------- ERROR HELPERS ----------------

function savingsErr_(code, message) {
  return { status: "ERROR", code: code, message: message };
}

// authorize_()/requirePermission_() return a { code, message } error; convert it
// into the module's own error shape so callers see one consistent code.
function savingsPermErr_(permErr) {
  return { status: "ERROR", code: permErr.code || "PERMISSION_DENIED", message: permErr.message || "You do not have permission to perform this action." };
}

// True when the user holds ANY of the supplied permissions.
function savingsHasAny_(user, perms) {
  for (var i = 0; i < perms.length; i++) {
    if (hasPermission_(user, perms[i])) return true;
  }
  return false;
}

// ---- audit-fix helpers ----
function savingsSafeText_(v){ return typeof spreadsheetSafeText_==="function" ? spreadsheetSafeText_(v) : v; }
function savingsIsFutureDate_(d){ return normDateStr_(d) > savingsTodayStr_(); }
// RequestID history: a ledger row may accumulate several payments, so its
// RequestID cell holds a JSON array of [requestId, fingerprint] pairs.
// Legacy plain-string cells parse as a single entry with no fingerprint.
function savingsReqHistory_(cell){
  var raw=String(cell||"").trim(); if(!raw) return [];
  if(raw.charAt(0)==="["){ try{ var a=JSON.parse(raw); if(Array.isArray(a)) return a.filter(function(e){return Array.isArray(e)&&e[0];}).map(function(e){return [String(e[0]),String(e[1]||"")];}); }catch(e){} }
  return [[raw,""]];
}
function savingsReqFind_(cell,requestId){
  var h=savingsReqHistory_(cell);
  for(var i=0;i<h.length;i++) if(h[i][0]===String(requestId)) return h[i];
  return null;
}
function savingsReqAppend_(cell,requestId,fingerprint){
  if(!requestId) return cell||"";
  var h=savingsReqHistory_(cell);
  if(!savingsReqFind_(cell,requestId)) h.push([String(requestId),String(fingerprint||"")]);
  return JSON.stringify(h);
}
// Scan a sheet's RequestID column (1-based) for a requestId in any history.
// Returns {rowNum, fingerprint} or null.
function savingsFindRequestInSheet_(sheet,col,requestId){
  if(!sheet||!requestId||sheet.getLastRow()<2) return null;
  var vals=sheet.getRange(2,col,sheet.getLastRow()-1,1).getValues();
  for(var i=0;i<vals.length;i++){ var f=savingsReqFind_(vals[i][0],requestId); if(f) return {rowNum:i+2,fingerprint:f[1]}; }
  return null;
}
function savingsMemberRow_(planId,memberId,walletId){
  var ctx=_savingsWalletSheet_(walletId,'SavingsGroupMembers',SAVINGS_GROUP_MEMBER_HEADERS,[]);
  if(!ctx) return null;
  var rows=readSheetRows_(ctx.sheet,SAVINGS_GROUP_MEMBER_HEADERS);
  for(var i=0;i<rows.length;i++) if(String(rows[i].row[0])===String(memberId)&&String(rows[i].row[1])===String(planId)) return rows[i];
  return null;
}
function savingsAnyPaidRound_(planId){
  return savingsAllRounds_().some(function(r){return String(r[1])===String(planId)&&String(r[9]).toUpperCase()==="PAID";});
}
// Smallest round not yet PAID = the only round open for contributions.
function savingsCurrentOpenRound_(plan){
  var paid={};
  savingsAllRounds_().forEach(function(r){ if(String(r[1])===String(plan.planId)&&String(r[9]).toUpperCase()==="PAID") paid[parseInt(r[2],10)]=true; });
  var max=plan.group.rounds||savingsGroupMemberCount_(plan.planId,plan.walletId)||0;
  for(var n=1;n<=max;n++) if(!paid[n]) return n;
  return 0;
}

// ---------------- WALLET EFFECT TYPES ----------------

var SAVINGS_TXN_EFFECT = {
  "Savings Deposit": -1,
  "Savings Withdrawal": 1,
  "Savings Contribution": -1,
  "Savings Payout": 1,
  "Savings Payment": -1,
};

function savingsEffectDescription_(effectType) {
  if (effectType === "Savings Deposit") return "সঞ্চয় জমা";
  if (effectType === "Savings Withdrawal") return "সঞ্চয় উত্তোলন";
  if (effectType === "Savings Contribution") return "সঞ্চয় কিস্তি";
  if (effectType === "Savings Payout") return "সঞ্চয় পেলাম";
  if (effectType === "Savings Payment") return "সঞ্চয় পরিশোধ";
  return effectType;
}

// ---------------- V2 WALLET-SCOPED SHEET HELPERS ----------------
// Savings data lives in each wallet spreadsheet. Reads aggregate across wallets;
// writes locate the owning plan/wallet row first.

function bumpSavingsCaches_(){ bumpDataEpoch_('savings'); }

function _savingsWalletSheet_(walletId, name, headers, dateCols) {
  var resolved = resolveWalletSheet_(walletId);
  if (!resolved) return null;
  var sheet = resolved.spreadsheet.getSheetByName(name) || getWalletDataSheet_(walletId, name, headers);
  ensureHeaderColumns_(sheet, headers);
  if (dateCols && dateCols.length) setDateColumnsAsText_(sheet, dateCols);
  return { walletId:String(walletId), wallet:resolved.wallet, sheet:sheet, spreadsheet:resolved.spreadsheet };
}
function getSavingsPlansSheet_(walletId) { return (_savingsWalletSheet_(walletId,'SavingsPlans',SAVINGS_PLAN_HEADERS,[7,24])||{}).sheet; }
function getSavingsGroupMembersSheet_(walletId) { return (_savingsWalletSheet_(walletId,'SavingsGroupMembers',SAVINGS_GROUP_MEMBER_HEADERS,[])||{}).sheet; }
function getSavingsGroupObligationsSheet_(walletId) { return (_savingsWalletSheet_(walletId,'SavingsGroupObligations',SAVINGS_GROUP_OBLIGATION_HEADERS,[5,10])||{}).sheet; }

function getSavingsFixedInstallmentsSheet_(walletId) { return (_savingsWalletSheet_(walletId,'SavingsFixedInstallments',SAVINGS_FIXED_INSTALLMENT_HEADERS,[4,7])||{}).sheet; }
function getSavingsFlexDepositsSheet_(walletId) { return (_savingsWalletSheet_(walletId,'SavingsFlexDeposits',SAVINGS_FLEX_DEPOSIT_HEADERS,[4])||{}).sheet; }
function getSavingsFlexWithdrawalsSheet_(walletId) { return (_savingsWalletSheet_(walletId,'SavingsFlexWithdrawals',SAVINGS_FLEX_WITHDRAWAL_HEADERS,[4])||{}).sheet; }

function _scanWalletSheets_(name, headers, dateCols, fn) {
  var out = [];
  getAllWalletIds_().forEach(function(walletId){
    var ctx = _savingsWalletSheet_(walletId, name, headers, dateCols);
    if (!ctx) return;
    var rows = readSheetRows_(ctx.sheet, headers);
    for (var i=0;i<rows.length;i++) out.push(fn ? fn(rows[i], ctx) : rows[i]);
  });
  return out;
}
function _findInWalletSheets_(name, headers, dateCols, col1Based, value, preferredWalletId) {
  var order=[]; if(preferredWalletId) order.push(String(preferredWalletId));
  getAllWalletIds_().forEach(function(w){ w=String(w); if(order.indexOf(w)===-1) order.push(w); });
  for (var i=0;i<order.length;i++) {
    var ctx = _savingsWalletSheet_(order[i], name, headers, dateCols);
    if (!ctx) continue;
    var rn = findSavingsRowByColValue_(ctx.sheet, col1Based, value);
    if (rn !== -1) return { walletId:ctx.walletId, wallet:ctx.wallet, sheet:ctx.sheet, rowIndex:rn, spreadsheet:ctx.spreadsheet };
  }
  return null;
}
function findSavingsPlanLoc_(planId, preferredWalletId){ return _findInWalletSheets_('SavingsPlans',SAVINGS_PLAN_HEADERS,[7,24],1,planId,preferredWalletId); }
function findSavingsMemberLoc_(memberId, preferredWalletId){ return _findInWalletSheets_('SavingsGroupMembers',SAVINGS_GROUP_MEMBER_HEADERS,[],1,memberId,preferredWalletId); }

function findSavingsDepositLoc_(id, preferredWalletId){ return _findInWalletSheets_('SavingsFlexDeposits',SAVINGS_FLEX_DEPOSIT_HEADERS,[4],1,id,preferredWalletId); }
function findSavingsWithdrawalLoc_(id, preferredWalletId){ return _findInWalletSheets_('SavingsFlexWithdrawals',SAVINGS_FLEX_WITHDRAWAL_HEADERS,[4],1,id,preferredWalletId); }

// ---------------- LOW-LEVEL ROW HELPERS ----------------

function readSheetRows_(sheet, headers) {
  var out = [];
  if (sheet.getLastRow() >= 2) {
    var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length).getValues();
    for (var i = 0; i < data.length; i++) {
      if (!data[i][0]) continue;
      out.push({ row: data[i], rowNum: i + 2 });
    }
  }
  return out;
}

function findSavingsRowByColValue_(sheet, col, value) {
  if (value === undefined || value === null || value === "") return -1;
  if (sheet.getLastRow() < 2) return -1;
  var vals = sheet.getRange(2, col, sheet.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]) === String(value)) return i + 2;
  }
  return -1;
}

// ---------------- CLIENT SHAPES ----------------

function rowToSavingsPlan_(row) {
  return {
    _row: row,
    planId: String(row[0] || ""),
    type: String(row[1] || "").toUpperCase(),
    name: row[2] || "",
    walletId: row[3] || "",
    account: row[4] || "",
    currency: row[5] || "",
    startDate: normDateStr_(row[6]),
    status: String(row[7] || "").toUpperCase(),
    user: row[8] || "",
    createdBy: row[9] || "",
    createdAt: row[10] || "",
    updatedAt: row[11] || "",
    requestId: row[12] || "",
    group: {
      memberCount: parseInt(row[13], 10) || 0,
      contribution: safeAmountNumber_(row[14]),
      frequency: row[15] || "",
      rounds: parseInt(row[16], 10) || 0,
      recipientOrder: row[17] || "",
      note: row[18] || "",
    },
    fixed: {
      amount: safeAmountNumber_(row[19]),
      durationMonths: parseInt(row[20], 10) || 0,
      dueDay: parseInt(row[21], 10) || 0,
      note: row[22] || "",
      closedDate: normDateStr_(row[23]),
      closureAmount: row[24] === "" || row[24] === undefined ? 0 : safeAmountNumber_(row[24]),
      closureNote: row[25] || "",
    },
    flex: {
      note: row[26] || "",
    },
  };
}

function savingsPlanToClient_(plan, wallet, summary) {
  var out = {
    PlanID: plan.planId, Type: plan.type, Name: plan.name,
    WalletID: plan.walletId, WalletName: wallet ? wallet.WalletName : "",
    Account: plan.account, Currency: plan.currency, StartDate: plan.startDate,
    Status: plan.status, CreatedBy: plan.createdBy, CreatedAt: plan.createdAt,
    UpdatedAt: plan.updatedAt,
    Group: plan.type === "GROUP" ? {
      MemberCount: plan.group.memberCount, Contribution: plan.group.contribution,
      Frequency: plan.group.frequency, Rounds: plan.group.rounds,
      RecipientOrder: plan.group.recipientOrder, Note: plan.group.note,
    } : null,
    Fixed: plan.type === "FIXED" ? {
      Amount: plan.fixed.amount, DurationMonths: plan.fixed.durationMonths,
      DueDay: plan.fixed.dueDay, Note: plan.fixed.note,
      ClosedDate: plan.fixed.closedDate, ClosureAmount: plan.fixed.closureAmount,
      ClosureNote: plan.fixed.closureNote,
    } : null,
    // Closure fields (ClosedDate/ClosureAmount/ClosureNote) live in the shared
    // plan columns 24-26 and are used by FIXED and FLEXIBLE alike.
    Flexible: plan.type === "FLEXIBLE" ? {
      Note: plan.flex.note,
      ClosedDate: plan.fixed.closedDate, ClosureAmount: plan.fixed.closureAmount,
      ClosureNote: plan.fixed.closureNote,
    } : null,
  };
  if (summary) out.Summary = summary;
  return out;
}

// ---------------- SUMMARIES (ledger-derived) ----------------

function savingsAllObligations_() {
  return _scanWalletSheets_('SavingsGroupObligations', SAVINGS_GROUP_OBLIGATION_HEADERS, [5,10], function(r,ctx){ r._walletId=ctx.walletId; return r; })
    .map(function (r) { return r.row; });
}
function savingsAllRounds_() {
  return _scanWalletSheets_('SavingsGroupRounds', SAVINGS_GROUP_ROUND_HEADERS, [7,9], function(r,ctx){ r._walletId=ctx.walletId; return r; })
    .map(function (r) { return r.row; });
}
function savingsAllInstallments_() {
  return _scanWalletSheets_('SavingsFixedInstallments', SAVINGS_FIXED_INSTALLMENT_HEADERS, [4,7], function(r,ctx){ r._walletId=ctx.walletId; return r; })
    .map(function (r) { return r.row; });
}
function savingsAllDeposits_() {
  return _scanWalletSheets_('SavingsFlexDeposits', SAVINGS_FLEX_DEPOSIT_HEADERS, [4], function(r,ctx){ r._walletId=ctx.walletId; return r; })
    .map(function (r) { return r.row; });
}
function savingsAllWithdrawals_() {
  return _scanWalletSheets_('SavingsFlexWithdrawals', SAVINGS_FLEX_WITHDRAWAL_HEADERS, [4], function(r,ctx){ r._walletId=ctx.walletId; return r; })
    .map(function (r) { return r.row; });
}

function savingsSummaryForPlan_(plan) {
  if (plan.type === "FLEXIBLE") {
    var depCents = 0, wdCents = 0;
    savingsAllDeposits_().forEach(function (r) { if (String(r[1]) === String(plan.planId)) depCents += centsOf_(r[2]); });
    savingsAllWithdrawals_().forEach(function (r) { if (String(r[1]) === String(plan.planId)) wdCents += centsOf_(r[2]); });
    return { Deposited: amountOf_(depCents), Withdrawn: amountOf_(wdCents), Balance: amountOf_(depCents - wdCents) };
  }
  if (plan.type === "FIXED") {
    var reqCents = 0, paidCents = 0, count = 0;
    savingsAllInstallments_().forEach(function (r) {
      if (String(r[1]) !== String(plan.planId)) return;
      count++;
      reqCents += centsOf_(r[4]);
      paidCents += centsOf_(r[5]);
    });
    return { InstallmentCount: count, Required: amountOf_(reqCents), Paid: amountOf_(paidCents), Balance: amountOf_(reqCents - paidCents) };
  }
  if (plan.type === "GROUP") {
    var collectedCents = 0, payoutCents = 0, receivedCount = 0;
    savingsAllObligations_().forEach(function (r) { if (String(r[1]) === String(plan.planId)) collectedCents += centsOf_(r[6]); });
    savingsAllRounds_().forEach(function (r) {
      if (String(r[1]) !== String(plan.planId)) return;
      payoutCents += centsOf_(r[7]);
      // One PAID round == one member has received the pot. The dashboard card
      // shows this as "কতজন টাকা নিয়েছেন" without loading every round.
      if (String(r[9]).toUpperCase() === "PAID") receivedCount++;
    });
    return { Collected: amountOf_(collectedCents), PaidOut: amountOf_(payoutCents), Balance: amountOf_(collectedCents - payoutCents), ReceivedCount: receivedCount };
  }
  return null;
}

// ---------------- VALIDATION HELPERS ----------------

function savingsTypePerm_(type) {
  if (type === "GROUP") return "SAVINGS_GROUP";
  if (type === "FIXED") return "SAVINGS_FIXED";
  if (type === "FLEXIBLE") return "SAVINGS_FLEXIBLE";
  return null;
}

function savingsValidType_(type) {
  return type === "GROUP" || type === "FIXED" || type === "FLEXIBLE";
}

// ---------------- LIVE STATUS + DUE DATES ----------------
//
// A stored status is written when money moves, so it goes stale the moment a
// due date passes. "DUE"/"MISSED" are therefore recomputed at read time (mirrors
// loans' statusOf): PAID stays PAID; otherwise a past due date means MISSED,
// today means DUE, and an unmet future date keeps the stored UNPAID/PARTIAL.

function savingsTodayStr_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
}

function savingsEffectiveStatus_(storedStatus, dueDate, today) {
  var s = String(storedStatus || "").toUpperCase();
  if (s === "PAID") return "PAID";
  var due = normDateStr_(dueDate);
  var t = today || savingsTodayStr_();
  if (due && due < t) return "MISSED";
  if (due && due === t) return "DUE";
  if (s === "PARTIAL") return "PARTIAL";
  return s || "UNPAID";
}

function savingsAddDays_(dateStr, dayOffset) {
  var parts = String(dateStr).split("-").map(Number);
  var d = new Date(parts[0], parts[1] - 1, parts[2] + dayOffset);
  return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
}

// Expected due date for a group round, derived from the plan's start date and
// frequency (WEEKLY = +7 days, YEARLY = +12 months, otherwise monthly).
function savingsRoundDueDate_(plan, round) {
  var offset = Math.max(0, (parseInt(round, 10) || 1) - 1);
  if (plan.group.frequency === "WEEKLY") return savingsAddDays_(plan.startDate, offset * 7);
  if (plan.group.frequency === "YEARLY") return savingsAddMonths_(plan.startDate, offset * 12, 0);
  return savingsAddMonths_(plan.startDate, offset, 0);
}

// Resolve + authorize the plan's wallet for a write. Mirrors
// loanWalletCurrency_: wallet access, active wallet, valid account and a
// currency that matches the plan (when the plan already has one).
// previousAccount (optional) is the plan's stored account: an edit that leaves
// the account untouched may keep an account that has since been deactivated.
function savingsWalletCurrency_(username, walletId, account, expectedCurrency, previousAccount, skipAccountCheck) {
  if (!walletId) return { error: savingsErr_("WALLET_REQUIRED", "Wallet নির্বাচন করুন।") };
  var accessErr = requireWalletAccess_(username, walletId);
  if (accessErr) return { error: savingsErr_("INVALID_WALLET", accessErr.message) };
  var activeErr = requireActiveWallet_(walletId);
  if (activeErr) return { error: savingsErr_(activeErr.code || "INVALID_WALLET", activeErr.message) };
  var wallet = getWalletById_(walletId);
  var accountErr = skipAccountCheck ? null : requireActiveAccount_(walletId, account);
  if (accountErr) {
    var unchanged = previousAccount !== undefined && previousAccount !== null &&
      String(previousAccount) === String(account);
    if (!unchanged || !isValidAccountForWallet_(walletId, account)) {
      return { error: savingsErr_("INVALID_ACCOUNT", accountErr.message) };
    }
  }
  if (expectedCurrency && String(wallet.Currency) !== String(expectedCurrency)) {
    return { error: savingsErr_("CURRENCY_MISMATCH", "Wallet কারেন্সি সঞ্চয় পরিকল্পনার কারেন্সির সাথে মেলে না।") };
  }
  return { wallet: wallet };
}

// ---------------- WALLET EFFECT ROWS ----------------

function savingsEffectTxnObj_(wallet, effectType, amount, date, account, label, rowId, user) {
  return {
    ID: rowId, Date: date, Type: effectType, Currency: wallet.Currency, Account: account,
    SourceCategory: "Savings", WhereVendor: label,
    Description: savingsEffectDescription_(effectType), Amount: amount, Note: "", User: user,
    WalletID: wallet.WalletID, WalletName: wallet.WalletName,
  };
}

function writeSavingsEffectRow_(wallet, effectType, amount, date, account, label, rowId, user) {
  var resolved = resolveWalletSheet_(wallet.WalletID);
  if (!resolved) throw new Error("wallet sheet not found");
  resolved.sheet.appendRow([rowId, normDateStr_(date), effectType, wallet.Currency, account, "Savings",
    savingsSafeText_(label), savingsEffectDescription_(effectType), amount, "", user, new Date()]);
  cacheRemove_("txns", "txns_" + wallet.WalletID);
}

function deleteSavingsEffectRow_(walletId, effectRowId) {
  var resolved = resolveWalletSheet_(walletId);
  if (!resolved) return false;
  var rn = findTxnRow_(resolved.sheet, effectRowId);
  if (rn === -1) return false;
  resolved.sheet.deleteRow(rn);
  cacheRemove_("txns", "txns_" + walletId);
  return true;
}

// A20: deterministic closure effect rows (SWC_<planId> fixed / SFC_<planId>
// flex) are existence-checked before writing. If a previous close attempt
// wrote the credit but died before the plan status/closure columns landed
// (or its rollback delete failed), a retry finds the row here and completes
// the closure WITHOUT crediting a second time. Returns the stored row
// object, or null when no such effect row exists.
function savingsExistingEffectRow_(walletId, effectRowId) {
  var resolved = resolveWalletSheet_(walletId);
  if (!resolved) return null;
  var rn = findTxnRow_(resolved.sheet, effectRowId);
  if (rn === -1) return null;
  return rowValsToObj_(resolved.sheet.getRange(rn, 1, 1, TRANSACTION_HEADERS.length).getValues()[0]);
}

// A pre-existing closure credit is only safe to complete against when it is
// exactly the closure being retried: same effect type and same amount in
// exact cents. Anything else means the plan changed after the partial
// write; refuse for admin review instead of guessing or double-crediting.
function savingsClosureEffectMismatch_(existing, expectedCents) {
  if (!existing) return null;
  if (String(existing.Type) !== "Savings Withdrawal" || centsOf_(existing.Amount) !== expectedCents) {
    return savingsErr_("INCONSISTENT_STATE",
      "আগের বন্ধ করার চেষ্টায় Wallet-এ একটি অসম্পূর্ণ ক্রেডিট রয়ে গেছে যা বর্তমান হিসাবের সাথে মেলে না — দ্বিগুণ ক্রেডিট এড়াতে বন্ধ করা হয়নি। অনুগ্রহ করে Admin দিয়ে যাচাই করান।");
  }
  return null;
}

// ============================================================
// API: GET
// ============================================================

function getSavingsPlans(username, type, opts) {
  setupDatabase();
  var permErr = requirePermission_(username, "VIEW_SAVINGS");
  if (permErr) return permErr;

  var accessible = getUserWalletAccess_(getUserRecord_(username));
  var wanted = type ? String(type).toUpperCase() : "";
  var plans = _scanWalletSheets_('SavingsPlans', SAVINGS_PLAN_HEADERS, [7,24], function(r,ctx){ r._walletId=ctx.walletId; return r; })
    .map(function (r) { return rowToSavingsPlan_(r.row); })
    .filter(function (p) { return p.planId && accessible.indexOf(String(p.walletId)) !== -1; });

  if (wanted && wanted !== "ALL") {
    plans = plans.filter(function (p) { return p.type === wanted; });
  }
  if (!(opts && opts.includeClosed)) {
    plans = plans.filter(function (p) { return p.status !== "CLOSED"; });
  }

  var out = plans.map(function (p) {
    return savingsPlanToClient_(p, getWalletById_(p.walletId), savingsSummaryForPlan_(p));
  });
  return { status: "SUCCESS", plans: out };
}

function getSavingsPlanDetails(planId, username) {
  setupDatabase();
  var permErr = requirePermission_(username, "VIEW_SAVINGS");
  if (permErr) return permErr;

  var planLoc = findSavingsPlanLoc_(planId);
  if (!planLoc) return savingsErr_("NOT_FOUND", "সঞ্চয় প্ল্যান পাওয়া যায়নি।");
  var plan = rowToSavingsPlan_(planLoc.sheet.getRange(planLoc.rowIndex, 1, 1, SAVINGS_PLAN_HEADERS.length).getValues()[0]);
  if (!hasWalletAccess_(username, plan.walletId)) {
    return savingsErr_("WALLET_ACCESS_DENIED", "এই সঞ্চয় প্ল্যানে আপনার অ্যাক্সেস নেই।");
  }

  var today = savingsTodayStr_();
  var details = {
    status: "SUCCESS",
    plan: savingsPlanToClient_(plan, getWalletById_(plan.walletId), savingsSummaryForPlan_(plan)),
    members: [], obligations: [], rounds: [], installments: [], deposits: [], withdrawals: [],
  };

  function filterById(rows, idColIndex) {
    return rows.filter(function (r) { return String(r[idColIndex]) === String(planId); });
  }

  if (plan.type === "GROUP") {
    details.members = (function(){ var ctx=_savingsWalletSheet_(plan.walletId,'SavingsGroupMembers',SAVINGS_GROUP_MEMBER_HEADERS,[]); return ctx?readSheetRows_(ctx.sheet,SAVINGS_GROUP_MEMBER_HEADERS):[]; })()
      .map(function (r) { return r.row; })
      .filter(function (r) { return String(r[1]) === String(planId); })
      .map(function (r) {
        var isSelf = String(r[6] || "").toUpperCase() === "TRUE";
        return { MemberID: r[0], PlanID: r[1], MemberName: r[2], OrderIndex: r[3], Status: r[4], CreatedAt: r[5], IsSelf: isSelf };
      });
    details.obligations = filterById(savingsAllObligations_(), 1).map(function (r) {
      return { ObligationID: r[0], PlanID: r[1], Round: r[2], MemberID: r[3], DueDate: normDateStr_(r[4]),
        RequiredAmount: safeAmountNumber_(r[5]), PaidAmount: safeAmountNumber_(r[6]), Balance: safeAmountNumber_(r[7]),
        Status: r[8], EffectiveStatus: savingsEffectiveStatus_(r[8], r[4], today), PaidDate: normDateStr_(r[9]), Note: r[10] };
    });
    details.rounds = filterById(savingsAllRounds_(), 1).map(function (r) {
      return { RoundID: r[0], PlanID: r[1], Round: r[2], RecipientMemberID: r[3],
        ExpectedAmount: safeAmountNumber_(r[4]), CollectedAmount: safeAmountNumber_(r[5]),
        CollectionDate: normDateStr_(r[6]), PayoutAmount: safeAmountNumber_(r[7]),
        PayoutDate: normDateStr_(r[8]), Status: r[9], Note: r[10] };
    });
  } else if (plan.type === "FIXED") {
    details.installments = filterById(savingsAllInstallments_(), 1).map(function (r) {
      return { InstallmentID: r[0], PlanID: r[1], InstallmentNo: r[2], DueDate: normDateStr_(r[3]),
        RequiredAmount: safeAmountNumber_(r[4]), ActualAmount: safeAmountNumber_(r[5]),
        PaidDate: normDateStr_(r[6]), Status: r[7], EffectiveStatus: savingsEffectiveStatus_(r[7], r[3], today),
        TransactionRef: r[8], Note: r[9] };
    });
  } else if (plan.type === "FLEXIBLE") {
    details.deposits = filterById(savingsAllDeposits_(), 1).map(function (r) {
      return { DepositID: r[0], PlanID: r[1], Amount: safeAmountNumber_(r[2]), Date: normDateStr_(r[3]),
        WalletID: r[4], Account: r[5], Description: r[6], TransactionRef: r[7], CreatedBy: r[8], CreatedAt: r[9] };
    });
    details.withdrawals = filterById(savingsAllWithdrawals_(), 1).map(function (r) {
      return { WithdrawalID: r[0], PlanID: r[1], Amount: safeAmountNumber_(r[2]), Date: normDateStr_(r[3]),
        WalletID: r[4], Account: r[5], Description: r[6], TransactionRef: r[7], CreatedBy: r[8], CreatedAt: r[9] };
    });
  }
  return details;
}

// ============================================================
// API: CREATE / UPDATE / DELETE PLAN
// ============================================================

function createSavingsPlan(data) {
  setupDatabase();
  if (!data || !data.user) return savingsErr_("INVALID_INPUT", "সঞ্চয় পরিকল্পনার তথ্য অসম্পূর্ণ।");

  var type = String(data.type || data.Type || "").toUpperCase();
  if (!savingsValidType_(type)) return savingsErr_("INVALID_TYPE", "সঞ্চয়ের ধরন GROUP, FIXED বা FLEXIBLE হতে হবে।");
  var typePerm = savingsTypePerm_(type);

  var name = String(data.name || data.Name || "").trim();
  if (!name) return savingsErr_("INVALID_NAME", "সঞ্চয় পরিকল্পনার একটি নাম দিন।");
  if (name.length > 80) return savingsErr_("INVALID_NAME", "নাম ৮০ অক্ষরের বেশি হতে পারবে না।");

  if (!isValidTransactionDate_(data.startDate || data.StartDate)) {
    return savingsErr_("INVALID_DATE", "সঠিক শুরুর তারিখ দিন।");
  }
  var startDate = normDateStr_(data.startDate || data.StartDate);

  // The plan must be tied to a wallet the caller can reach and holds the type
  // permission (SAVINGS_GROUP/FIXED/FLEXIBLE is auto-granted by wallet access).
  var wc = savingsWalletCurrency_(data.user, data.walletId || data.WalletID, data.account || data.Account, data.currency || data.Currency);
  if (wc.error) return wc.error;
  if (!savingsHasAny_(data.user, [typePerm, "MANAGE_SAVINGS"])) {
    return savingsErr_("PERMISSION_DENIED", "এই ধরনের সঞ্চয় তৈরির অনুমতি আপনার নেই।");
  }

  // Type-specific validation.
  var group = {}, fixed = {};
  if (type === "GROUP") {
    var contribution = data.contribution !== undefined ? data.contribution : data.Group_Contribution;
    if (!isValidAmount_(contribution, walletCurrencyDecimals_(data.walletId || data.WalletID))) return savingsErr_("INVALID_AMOUNT", amountError_(contribution, { decimals: walletCurrencyDecimals_(data.walletId || data.WalletID) }));
    group.contribution = amountOf_(toCents_(contribution));
    var roundsRaw = data.rounds !== undefined ? data.rounds : data.Group_Rounds;
    var rounds = parseInt(roundsRaw, 10);
    if (!Number.isFinite(rounds) || rounds < 1 || rounds > 1000) return savingsErr_("INVALID_ROUNDS", "রাউন্ড সংখ্যা ১ থেকে ১০০০ এর মধ্যে দিন।");
    group.rounds = rounds;
    var freq = String(data.frequency || data.Group_Frequency || "MONTHLY").toUpperCase();
    if (["WEEKLY", "MONTHLY", "YEARLY"].indexOf(freq) === -1) return savingsErr_("INVALID_FREQUENCY", "ফ্রিকোয়েন্সি WEEKLY, MONTHLY বা YEARLY হতে হবে।");
    group.frequency = freq;
    group.note = String(data.groupNote || data.Group_Note || "").trim();
    var members = Array.isArray(data.members) ? data.members : [];
    group.members = members.map(function (m, i) {
      var isSelf = !!(m && (m.isSelf || m.IsSelf));
      return { name: String((m && (m.name || m.MemberName)) || "").trim(), orderIndex: i + 1, isSelf: isSelf };
    }).filter(function (m) { return m.name; });
    group.memberCount = group.members.length;
    if (data.memberCount !== undefined && group.memberCount === 0) group.memberCount = parseInt(data.memberCount, 10) || 0;
    // When members exist, rounds = member count (so every member contributes once per round)
    if (group.members.length > 0) {
      group.rounds = group.members.length;
    }
  } else if (type === "FIXED") {
    var amount = data.amount !== undefined ? data.amount : data.Fixed_Amount;
    if (!isValidAmount_(amount, walletCurrencyDecimals_(data.walletId || data.WalletID))) return savingsErr_("INVALID_AMOUNT", amountError_(amount, { decimals: walletCurrencyDecimals_(data.walletId || data.WalletID) }));
    fixed.amount = amountOf_(toCents_(amount));
    var months = parseInt(data.durationMonths !== undefined ? data.durationMonths : data.Fixed_DurationMonths, 10);
    if (!Number.isFinite(months) || months < 1 || months > 600) return savingsErr_("INVALID_DURATION", "মেয়াদ ১ থেকে ৬০০ মাসের মধ্যে দিন।");
    fixed.durationMonths = months;
    var dueDay = data.dueDay !== undefined && data.dueDay !== "" ? parseInt(data.dueDay, 10) : (data.Fixed_DueDay ? parseInt(data.Fixed_DueDay, 10) : 0);
    if (dueDay && (dueDay < 1 || dueDay > 31)) return savingsErr_("INVALID_DUE_DAY", "মাসিক কিস্তির দিন ১ থেকে ৩১ এর মধ্যে দিন।");
    fixed.dueDay = dueDay || 0;
    fixed.note = String(data.fixedNote || data.Fixed_Note || "").trim();
  } else {
    var flexNote = String(data.flexNote || data.Flex_Note || "").trim();
    group = {};
    fixed = {};
  }

  // Idempotency: an identical retry (same RequestID) returns the same plan.
  var requestId = String(data.requestId || data.RequestID || data.clientId || "");
  if (requestId) {
    var dupLoc = _findInWalletSheets_('SavingsPlans', SAVINGS_PLAN_HEADERS, [7,24], 13, requestId, wc.wallet.WalletID);
    if (dupLoc) {
      var dup = rowToSavingsPlan_(dupLoc.sheet.getRange(dupLoc.rowIndex, 1, 1, SAVINGS_PLAN_HEADERS.length).getValues()[0]);
      var sameRequest = String(dup.user) === String(data.user) && dup.type === type &&
        dup.name === name && String(dup.walletId) === String(wc.wallet.WalletID) &&
        sameAmount_(dup.group.contribution, group.contribution || 0) && sameAmount_(dup.fixed.amount, fixed.amount || 0);
      if (!sameRequest) return savingsErr_("DUPLICATE_REQUEST", "এই request ID আগে ভিন্ন তথ্য দিয়ে ব্যবহার করা হয়েছে।");
      // Resumable: if the first attempt died after the plan row but before all
      // member rows landed, finish creating the missing members on retry.
      if (type === "GROUP" && group.members.length) {
        var existingMembers = savingsGroupMemberCount_(dup.planId, wc.wallet.WalletID);
        if (existingMembers < group.members.length) {
          var mSheet0 = getSavingsGroupMembersSheet_(wc.wallet.WalletID);
          var haveOrders = {};
          readSheetRows_(mSheet0, SAVINGS_GROUP_MEMBER_HEADERS).forEach(function(x){ if(String(x.row[1])===String(dup.planId)) haveOrders[parseInt(x.row[3],10)]=true; });
          group.members.forEach(function(m){ if(!haveOrders[m.orderIndex]) mSheet0.appendRow([Utilities.getUuid(), dup.planId, savingsSafeText_(m.name), m.orderIndex, "ACTIVE", nowStr(), m.isSelf ? "TRUE" : ""]); });
        }
      }
      return { status: "SUCCESS", message: "সঞ্চয় পরিকল্পনা আগেই তৈরি হয়েছে।", plan: savingsPlanToClient_(dup, wc.wallet, savingsSummaryForPlan_(dup)), duplicated: true };
    }
  }

  var planId = Utilities.getUuid();
  var ts = nowStr();
  var row = [
    planId, type, savingsSafeText_(name), wc.wallet.WalletID, String(data.account || data.Account), wc.wallet.Currency, startDate,
    "ACTIVE", data.user, data.user, ts, ts, requestId,
    group.memberCount || "", group.contribution || "", group.frequency || "", group.rounds || "",
    "", savingsSafeText_(group.note || ""),
    fixed.amount || "", fixed.durationMonths || "", fixed.dueDay || "", savingsSafeText_(fixed.note || ""),
    "", "", "",
    (type === "FLEXIBLE" ? savingsSafeText_(String(data.flexNote || data.Flex_Note || "").trim()) : ""),
  ];

  try {
    var planSheet = getSavingsPlansSheet_(wc.wallet.WalletID);
    if (!planSheet) throw new Error('wallet savings sheet missing');
    planSheet.appendRow(row);
  } catch (e) {
    logAudit(data.user, "Savings create FAILED", planId, String(e));
    return savingsErr_("DATA_CONFLICT", "সঞ্চয় পরিকল্পনা তৈরি ব্যর্থ হয়েছে। কোনো পরিবর্তন হয়নি।");
  }

  // Group members (optional at creation). If member writes fail, remove the
  // plan row too so a retry starts clean instead of leaving a partial plan.
  if (type === "GROUP" && group.members.length) {
    var memberSheet = getSavingsGroupMembersSheet_(wc.wallet.WalletID);
    try {
      group.members.forEach(function (m) {
        memberSheet.appendRow([Utilities.getUuid(), planId, savingsSafeText_(m.name), m.orderIndex, "ACTIVE", ts, m.isSelf ? "TRUE" : ""]);
      });
    } catch (eM) {
      try { var prn = findSavingsRowByColValue_(planSheet, 1, planId); if (prn !== -1) planSheet.deleteRow(prn); } catch (eM2) {}
      logAudit(data.user, "Savings create FAILED (members)", planId, String(eM));
      return savingsErr_("DATA_CONFLICT", "সঞ্চয় পরিকল্পনা তৈরি ব্যর্থ হয়েছে। কোনো পরিবর্তন হয়নি।");
    }
    var order = group.members.slice().sort(function (a, b) { return a.orderIndex - b.orderIndex; })
      .map(function (m) { return m.name; }).join(", ");
    order = savingsSafeText_(order);
    var pRn = findSavingsRowByColValue_(planSheet, 1, planId);
    if (pRn !== -1) planSheet.getRange(pRn, 18, 1, 1).setValue(order);
  }

  logAudit(data.user, "Savings plan created", planId, type + " " + name);
  var createdRn = findSavingsRowByColValue_(planSheet, 1, planId);
  var created = rowToSavingsPlan_(planSheet.getRange(createdRn, 1, 1, SAVINGS_PLAN_HEADERS.length).getValues()[0]);
  return {
    status: "SUCCESS", message: "সঞ্চয় পরিকল্পনা সফলভাবে তৈরি হয়েছে!",
    plan: savingsPlanToClient_(created, wc.wallet, savingsSummaryForPlan_(created)),
  };
}

function updateSavingsPlan(data, adminUsername) {
  setupDatabase();
  if (!data) return savingsErr_("INVALID_INPUT", "Invalid input");
  var user = adminUsername || data.user;
  var permErr = requirePermission_(user, "MANAGE_SAVINGS");
  if (permErr) return savingsPermErr_(permErr);

  var planId = data.planId || data.PlanID;
  var loc = findSavingsPlanLoc_(planId);
  if (!loc) return savingsErr_("NOT_FOUND", "সঞ্চয় প্ল্যান পাওয়া যায়নি।");
  var sheet = loc.sheet;
  var rn = loc.rowIndex;
  var plan = rowToSavingsPlan_(sheet.getRange(rn, 1, 1, SAVINGS_PLAN_HEADERS.length).getValues()[0]);
  if (!hasWalletAccess_(user, plan.walletId)) return savingsErr_("WALLET_ACCESS_DENIED", "এই সঞ্চয় প্ল্যানে আপনার অ্যাক্সেস নেই।");
  // A5: Archived wallet = read-only.
  var planUpdateActiveErr = requireActiveWallets_([plan.walletId, loc.walletId]);
  if (planUpdateActiveErr) return savingsErr_(planUpdateActiveErr.code, planUpdateActiveErr.message);

  var name = data.name !== undefined ? String(data.name).trim() : plan.name;
  if (!name) return savingsErr_("INVALID_NAME", "সঞ্চয় পরিকল্পনার একটি নাম দিন।");

  // Structural fields can only change while the plan has no ledger activity —
  // otherwise earlier rows would disagree with the plan they belong to.
  var hasActivity = savingsPlanHasActivity_(planId);
  var values = sheet.getRange(rn, 1, 1, SAVINGS_PLAN_HEADERS.length).getValues()[0];
  values[2] = savingsSafeText_(name);
  if (plan.type === "GROUP") {
    if (data.groupNote !== undefined) values[18] = savingsSafeText_(String(data.groupNote).trim());
    if (!hasActivity && data.contribution !== undefined && isValidAmount_(data.contribution, walletCurrencyDecimals_(plan.walletId))) values[14] = amountOf_(toCents_(data.contribution));
    if (!hasActivity && data.frequency !== undefined) {
      var freq = String(data.frequency).toUpperCase();
      if (["WEEKLY", "MONTHLY", "YEARLY"].indexOf(freq) !== -1) values[15] = freq;
    }
    if (!hasActivity && data.rounds !== undefined) {
      var memberCountCur = savingsGroupMemberCount_(plan.planId);
      if (memberCountCur > 0) {
        values[16] = memberCountCur;
      } else {
        var rounds = parseInt(data.rounds, 10);
        if (Number.isFinite(rounds) && rounds >= 1 && rounds <= 1000) values[16] = rounds;
      }
    }
  } else if (plan.type === "FIXED") {
    if (data.fixedNote !== undefined) values[22] = savingsSafeText_(String(data.fixedNote).trim());
    if (!hasActivity && data.amount !== undefined && isValidAmount_(data.amount, walletCurrencyDecimals_(plan.walletId))) values[19] = amountOf_(toCents_(data.amount));
    if (!hasActivity && data.durationMonths !== undefined) {
      var months = parseInt(data.durationMonths, 10);
      if (Number.isFinite(months) && months >= 1 && months <= 600) values[20] = months;
    }
  } else {
    if (data.flexNote !== undefined) values[26] = savingsSafeText_(String(data.flexNote).trim());
  }
  values[11] = nowStr();
  sheet.getRange(rn, 1, 1, SAVINGS_PLAN_HEADERS.length).setValues([values]);
  bumpSavingsCaches_();
  logAudit(user, "Savings plan updated", planId, plan.type);

  var updated = rowToSavingsPlan_(values);
  return { status: "SUCCESS", message: "সঞ্চয় পরিকল্পনা আপডেট হয়েছে।", plan: savingsPlanToClient_(updated, getWalletById_(updated.walletId), savingsSummaryForPlan_(updated)) };
}

function savingsPlanHasActivity_(planId, preferredWalletId) {
  function anyName(name, headers, dateCols) {
    if (preferredWalletId) {
      var ctx=_savingsWalletSheet_(preferredWalletId,name,headers,dateCols); if(!ctx) return false;
      return findSavingsRowByColValue_(ctx.sheet,2,planId) !== -1;
    }
    var found=false; getAllWalletIds_().forEach(function(wid){ if(found) return; var ctx=_savingsWalletSheet_(wid,name,headers,dateCols); if(!ctx) return; if(findSavingsRowByColValue_(ctx.sheet,2,planId)!==-1) found=true; }); return found;
  }
  return anyName('SavingsGroupMembers',SAVINGS_GROUP_MEMBER_HEADERS,[]) ||
    anyName('SavingsGroupObligations',SAVINGS_GROUP_OBLIGATION_HEADERS,[5,10]) ||
    anyName('SavingsGroupRounds',SAVINGS_GROUP_ROUND_HEADERS,[7,9]) ||
    anyName('SavingsFixedInstallments',SAVINGS_FIXED_INSTALLMENT_HEADERS,[4,7]) ||
    anyName('SavingsFlexDeposits',SAVINGS_FLEX_DEPOSIT_HEADERS,[4]) ||
    anyName('SavingsFlexWithdrawals',SAVINGS_FLEX_WITHDRAWAL_HEADERS,[4]);
}

function deleteSavingsPlan(planId, adminUsername) {
  setupDatabase();
  var permErr = requirePermission_(adminUsername, "MANAGE_SAVINGS");
  if (permErr) return savingsPermErr_(permErr);

  var loc = findSavingsPlanLoc_(planId);
  if (!loc) return savingsErr_("NOT_FOUND", "সঞ্চয় প্ল্যান পাওয়া যায়নি।");
  var sheet = loc.sheet;
  var rn = loc.rowIndex;
  var plan = rowToSavingsPlan_(sheet.getRange(rn, 1, 1, SAVINGS_PLAN_HEADERS.length).getValues()[0]);
  if (!hasWalletAccess_(adminUsername, plan.walletId)) return savingsErr_("WALLET_ACCESS_DENIED", "এই সঞ্চয় প্ল্যানে আপনার অ্যাক্সেস নেই।");
  // A5: Archived wallet = read-only.
  var planDeleteActiveErr = requireActiveWallets_([plan.walletId, loc.walletId]);
  if (planDeleteActiveErr) return savingsErr_(planDeleteActiveErr.code, planDeleteActiveErr.message);

  // Protect history: a plan with any ledger row cannot be hard-deleted. It must
  // be CLOSED instead so every past deposit/payment keeps its audit trail.
  if (savingsPlanHasActivity_(planId, plan.walletId)) {
    return savingsErr_("PLAN_HAS_ACTIVITY", "এই সঞ্চয় পরিকল্পনায় লেনদেন রয়েছে — মুছে ফেলা যাবে না। বদলে এটি বন্ধ (CLOSE) করুন।");
  }

  sheet.deleteRow(rn);
  bumpSavingsCaches_();
  logAudit(adminUsername, "Savings plan deleted", planId, plan.type + " " + plan.name);
  return { status: "SUCCESS", message: "সঞ্চয় পরিকল্পনা মুছে ফেলা হয়েছে।", deletedId: planId };
}

// ============================================================
// API: GROUP OPERATIONS
// ============================================================

function savingsRequirePlan_(planId, user, acceptTypes) {
  var loc = findSavingsPlanLoc_(planId);
  if (!loc) return { error: savingsErr_("NOT_FOUND", "সঞ্চয় প্ল্যান পাওয়া যায়নি।") };
  var sheet = loc.sheet; var rn = loc.rowIndex;
  var plan = rowToSavingsPlan_(sheet.getRange(rn, 1, 1, SAVINGS_PLAN_HEADERS.length).getValues()[0]);
  if (acceptTypes && acceptTypes.indexOf(plan.type) === -1) {
    return { error: savingsErr_("INVALID_TYPE", "এই কাজটি এই ধরনের সঞ্চয়ে প্রযোজ্য নয়।") };
  }
  if (user && !hasWalletAccess_(user, plan.walletId)) {
    return { error: savingsErr_("WALLET_ACCESS_DENIED", "এই সঞ্চয় পরিকল্পনায় আপনার অ্যাক্সেস নেই।") };
  }
  // A5: every caller of savingsRequirePlan_ is a mutation (member add/order,
  // contribution, payout, installment generate/pay, fixed/flex close, flex
  // deposit/withdraw/delete), so the Archived read-only guard lives here
  // centrally. Reads (getSavingsPlans/Details) do not use this helper.
  var planActiveErr = requireActiveWallets_([plan.walletId, loc.walletId]);
  if (planActiveErr) return { error: savingsErr_(planActiveErr.code, planActiveErr.message) };
  if (plan.status === "CLOSED") {
    return { error: savingsErr_("PLAN_CLOSED", "এই সঞ্চয় পরিকল্পনা বন্ধ করা হয়েছে।") };
  }
  return { plan: plan, rowNum: rn, sheet: sheet, walletId: String(plan.walletId), loc: loc };
}

function addSavingsGroupMember(data) {
  setupDatabase();
  if (!data || !data.user) return savingsErr_("INVALID_INPUT", "তথ্য অসম্পূর্ণ।");
  var r = savingsRequirePlan_(data.planId, data.user, ["GROUP"]);
  if (r.error) return r.error;
  if (!savingsHasAny_(data.user, ["SAVINGS_GROUP", "MANAGE_SAVINGS"])) return savingsErr_("PERMISSION_DENIED", "অনুমতি নেই।");
  var name = String(data.memberName || data.name || "").trim();
  if (!name) return savingsErr_("INVALID_NAME", "সদস্যের নাম দিন।");
  // Once any round is PAID the membership/rounds are frozen: adding a member
  // would rewrite Rounds and extend a finished committee.
  if (savingsAnyPaidRound_(data.planId)) return savingsErr_("ROUNDS_LOCKED", "পেআউট হয়ে যাওয়ার পর নতুন সদস্য যোগ করা যাবে না।");
  var memberSheetCtx = _savingsWalletSheet_(r.walletId,'SavingsGroupMembers',SAVINGS_GROUP_MEMBER_HEADERS,[]);
  if (!memberSheetCtx) return savingsErr_("NOT_FOUND", "সদস্য তালিকা পাওয়া যায়নি।");
  var memberSheet = memberSheetCtx.sheet;
  var existing = readSheetRows_(memberSheet, SAVINGS_GROUP_MEMBER_HEADERS)
    .filter(function (x) { return String(x.row[1]) === String(data.planId); });
  var requestId = String(data.requestId || data.clientId || "");
  var explicitOrder = parseInt(data.orderIndex, 10);
  // Idempotent retry: same requestId (stored in col H), or same explicit
  // orderIndex+name natural key, returns the existing member.
  for (var i = 0; i < existing.length; i++) {
    var row = existing[i].row;
    var storedReq = memberSheet.getRange(existing[i].rowNum, 8).getValue();
    if ((requestId && String(storedReq) === requestId) ||
        (Number.isFinite(explicitOrder) && explicitOrder >= 1 && parseInt(row[3],10) === explicitOrder && String(row[2]) === savingsSafeText_(name))) {
      return { status: "SUCCESS", message: "সদস্য আগেই যোগ হয়েছে।", duplicated: true,
        member: { MemberID: row[0], PlanID: data.planId, MemberName: row[2], OrderIndex: row[3], Status: row[4], CreatedAt: row[5] } };
    }
  }
  var orderIndex = (Number.isFinite(explicitOrder) && explicitOrder >= 1) ? explicitOrder : existing.length + 1;
  var ts = nowStr();
  var memberId = Utilities.getUuid();
  var isSelf = !!(data.isSelf || data.IsSelf);
  memberSheet.appendRow([memberId, data.planId, savingsSafeText_(name), orderIndex, "ACTIVE", ts, isSelf ? "TRUE" : "", requestId]);
  logAudit(data.user, "Savings group member added", data.planId, name);
  var count = savingsGroupMemberCount_(data.planId, r.walletId);
  r.sheet.getRange(r.rowNum, 14, 1, 1).setValue(count);
  r.sheet.getRange(r.rowNum, 17, 1, 1).setValue(count);
  bumpSavingsCaches_();
  return { status: "SUCCESS", message: "সদস্য যোগ হয়েছে।", member: { MemberID: memberId, PlanID: data.planId, MemberName: name, OrderIndex: orderIndex, Status: "ACTIVE", CreatedAt: ts } };
}

function savingsGroupMemberCount_(planId, preferredWalletId) {
  var rows = [];
  if (preferredWalletId) {
    var ctx = _savingsWalletSheet_(preferredWalletId,'SavingsGroupMembers',SAVINGS_GROUP_MEMBER_HEADERS,[]);
    rows = ctx ? readSheetRows_(ctx.sheet, SAVINGS_GROUP_MEMBER_HEADERS).map(function(x){return x.row;}) : [];
  } else {
    rows = _scanWalletSheets_('SavingsGroupMembers',SAVINGS_GROUP_MEMBER_HEADERS,[], function(r){ return r; });
  }
  return rows.filter(function (row) { return String(row[1]) === String(planId); }).length;
}

function updateSavingsGroupMember(data, adminUsername) {
  setupDatabase();
  var user = adminUsername || (data && data.user);
  var permErr = requirePermission_(user, "MANAGE_SAVINGS");
  if (permErr) return savingsPermErr_(permErr);
  if (!data) return savingsErr_("INVALID_INPUT", "তথ্য অসম্পূর্ণ।");
  var mLoc = findSavingsMemberLoc_(data.memberId || data.MemberID);
  if (!mLoc) return savingsErr_("NOT_FOUND", "সদস্য পাওয়া যায়নি।");
  var sheet = mLoc.sheet; var rn = mLoc.rowIndex;
  var mRow = sheet.getRange(rn, 1, 1, SAVINGS_GROUP_MEMBER_HEADERS.length).getValues()[0];
  var planLoc = findSavingsPlanLoc_(mRow[1], mLoc.walletId);
  if (!planLoc) return savingsErr_("NOT_FOUND", "সঞ্চয় প্ল্যান পাওয়া যায়নি।");
  var plan = rowToSavingsPlan_(planLoc.sheet.getRange(planLoc.rowIndex, 1, 1, SAVINGS_PLAN_HEADERS.length).getValues()[0]);
  if (!hasWalletAccess_(user, plan.walletId)) return savingsErr_("WALLET_ACCESS_DENIED", "এই সঞ্চয় পরিকল্পনায় আপনার অ্যাক্সেস নেই।");
  // A5: Archived wallet (plan's or member-row's) = read-only. Checked before
  // any field write below (name write used to precede the IsSelf check).
  var memberUpdateActiveErr = requireActiveWallets_([plan.walletId, mLoc.walletId]);
  if (memberUpdateActiveErr) return savingsErr_(memberUpdateActiveErr.code, memberUpdateActiveErr.message);
  var name = String(data.memberName || data.name || "").trim();
  if (name === "") {
    if (data.isSelf === undefined && data.IsSelf === undefined) return savingsErr_("INVALID_NAME", "সদস্যের নাম দিন।");
  } else {
    sheet.getRange(rn, 3).setValue(savingsSafeText_(name));
  }
  if (data.isSelf !== undefined || data.IsSelf !== undefined) {
    // IsSelf decides whose money moves; it cannot change once rounds are PAID.
    if (savingsAnyPaidRound_(plan.planId)) return savingsErr_("ROUNDS_LOCKED", "পেআউট হয়ে যাওয়ার পর IsSelf পরিবর্তন করা যাবে না।");
    var isSelf = !!(data.isSelf || data.IsSelf);
    sheet.getRange(rn, 7).setValue(isSelf ? "TRUE" : "");
  }
  bumpSavingsCaches_();
  logAudit(user, "Savings group member updated", data.memberId, name || "");
  return { status: "SUCCESS", message: "সদস্যের তথ্য আপডেট হয়েছে।" };
}

function removeSavingsGroupMember(memberId, adminUsername) {
  setupDatabase();
  var permErr = requirePermission_(adminUsername, "MANAGE_SAVINGS");
  if (permErr) return savingsPermErr_(permErr);
  var mLoc = findSavingsMemberLoc_(memberId);
  if (!mLoc) return savingsErr_("NOT_FOUND", "সদস্য পাওয়া যায়নি।");
  var sheet = mLoc.sheet; var rn = mLoc.rowIndex;
  var row = sheet.getRange(rn, 1, 1, SAVINGS_GROUP_MEMBER_HEADERS.length).getValues()[0];
  var planId = row[1];
  var planLoc = findSavingsPlanLoc_(planId, mLoc.walletId);
  if (!planLoc) return savingsErr_("NOT_FOUND", "সঞ্চয় প্ল্যান পাওয়া যায়নি।");
  var plan = rowToSavingsPlan_(planLoc.sheet.getRange(planLoc.rowIndex, 1, 1, SAVINGS_PLAN_HEADERS.length).getValues()[0]);
  if (!hasWalletAccess_(adminUsername, plan.walletId)) return savingsErr_("WALLET_ACCESS_DENIED", "এই সঞ্চয় পরিকল্পনায় আপনার অ্যাক্সেস নেই।");
  // A5: Archived wallet (plan's or member-row's) = read-only.
  var memberRemoveActiveErr = requireActiveWallets_([plan.walletId, mLoc.walletId]);
  if (memberRemoveActiveErr) return savingsErr_(memberRemoveActiveErr.code, memberRemoveActiveErr.message);
  if (savingsAnyPaidRound_(planId)) return savingsErr_("ROUNDS_LOCKED", "পেআউট হয়ে যাওয়ার পর সদস্য মুছে ফেলা যাবে না।");
  var obligations = savingsAllObligations_().filter(function (o) { return String(o[3]) === String(memberId); });
  if (obligations.length) return savingsErr_("MEMBER_HAS_ACTIVITY", "এই সদস্যের সঞ্চয় রেকর্ড রয়েছে — মুছে ফেলা যাবে না।");
  var received = savingsAllRounds_().some(function (r2) { return String(r2[3]) === String(memberId); });
  if (received) return savingsErr_("MEMBER_HAS_ACTIVITY", "এই সদস্যের পেআউট রেকর্ড রয়েছে — মুছে ফেলা যাবে না।");
  sheet.deleteRow(rn);
  var count = savingsGroupMemberCount_(planId, planLoc.walletId);
  planLoc.sheet.getRange(planLoc.rowIndex, 14, 1, 1).setValue(count);
  planLoc.sheet.getRange(planLoc.rowIndex, 17, 1, 1).setValue(count);
  bumpSavingsCaches_();
  logAudit(adminUsername, "Savings group member removed", memberId, String(row[2]));
  return { status: "SUCCESS", message: "সদস্য মুছে ফেলা হয়েছে।" };
}

function setSavingsGroupRecipientOrder(data) {
  setupDatabase();
  var user = data && (data.user || data.username);
  var permErr = requirePermission_(user, "MANAGE_SAVINGS");
  if (permErr) return savingsPermErr_(permErr);
  var r = savingsRequirePlan_(data.planId, user, ["GROUP"]);
  if (r.error) return r.error;

  var orderedIds = Array.isArray(data.order) ? data.order.map(String) : [];
  if (!orderedIds.length) return savingsErr_("INVALID_INPUT", "সদস্যদের ক্রম দিন।");

  var memberCtx = _savingsWalletSheet_(r.walletId,'SavingsGroupMembers',SAVINGS_GROUP_MEMBER_HEADERS,[]);
  if (!memberCtx) return savingsErr_("NOT_FOUND", "সদস্য তালিকা পাওয়া যায়নি।");
  var sheet = memberCtx.sheet;
  var rows = readSheetRows_(sheet, SAVINGS_GROUP_MEMBER_HEADERS);
  // Order must be a complete, unique permutation of THIS plan's members.
  // A partial/duplicate/foreign list previously wrote duplicate OrderIndex
  // values and a corrupted RecipientOrder string with no error.
  var planMembers = rows.filter(function (x) { return String(x.row[1]) === String(data.planId); });
  var seen = {};
  var validOrder = orderedIds.length === planMembers.length && orderedIds.every(function (memberId) {
    if (seen[memberId]) return false;
    seen[memberId] = true;
    return planMembers.some(function (x) { return String(x.row[0]) === memberId; });
  });
  if (!validOrder) return savingsErr_("INVALID_INPUT", "সব সদস্যকে একবার করে ক্রমে দিন।");
  var names = [];
  orderedIds.forEach(function (memberId, idx) {
    for (var k = 0; k < rows.length; k++) {
      if (String(rows[k].row[0]) === String(memberId) && String(rows[k].row[1]) === String(data.planId)) {
        sheet.getRange(rows[k].rowNum, 4).setValue(idx + 1);
        names.push(rows[k].row[2]);
        break;
      }
    }
  });
  r.sheet.getRange(r.rowNum, 18).setValue(savingsSafeText_(names.join(", ")));
  bumpSavingsCaches_();
  logAudit(user, "Savings group order set", data.planId, names.join(", "));
  return { status: "SUCCESS", message: "গ্রহণের ক্রম সংরক্ষণ হয়েছে।", order: names };
}

function recordSavingsGroupContribution(data) {
  setupDatabase();
  if (!data || !data.user) return savingsErr_("INVALID_INPUT", "তথ্য অসম্পূর্ণ।");
  var r = savingsRequirePlan_(data.planId, data.user, ["GROUP"]);
  if (r.error) return r.error;
  var plan = r.plan;
  if (!savingsHasAny_(data.user, ["SAVINGS_GROUP", "MANAGE_SAVINGS", "MANAGE_SAVINGS_TRANSACTIONS"])) return savingsErr_("PERMISSION_DENIED", "অনুমতি নেই।");
  if (!isValidAmount_(data.amount, walletCurrencyDecimals_(r.walletId))) return savingsErr_("INVALID_AMOUNT", amountError_(data.amount, { decimals: walletCurrencyDecimals_(r.walletId) }));
  var amount = amountOf_(toCents_(data.amount));
  var date = data.date || data.Date;
  if (!isValidTransactionDate_(date)) return savingsErr_("INVALID_DATE", "সঠিক তারিখ দিন।");
  date = normDateStr_(date);
  if (date < plan.startDate) return savingsErr_("INVALID_DATE", "তারিখ শুরুর তারিখের আগে হতে পারবে না।");
  if (savingsIsFutureDate_(date)) return savingsErr_("INVALID_DATE", "ভবিষ্যতের তারিখে কিস্তি রেকর্ড করা যাবে না।");
  var round = parseInt(data.round, 10);
  if (!Number.isFinite(round) || round < 1) return savingsErr_("INVALID_ROUND", "সঠিক রাউন্ড দিন।");
  if (!data.memberId) return savingsErr_("INVALID_MEMBER", "সদস্য নির্বাচন করুন।");
  // Member must belong to THIS plan (fake/foreign memberIds are rejected).
  var member = savingsMemberRow_(plan.planId, data.memberId, plan.walletId);
  if (!member) return savingsErr_("INVALID_MEMBER", "এই সদস্য এই পরিকল্পনার নয়।");
  var isSelfMember = String(member.row[6] || "").toUpperCase() === "TRUE";
  // Non-self contribution is record-only: account optional/ignored.
  var account = isSelfMember ? (data.account || plan.account) : "";
  var requestId = String(data.requestId || data.clientId || "");
  var fingerprint = JSON.stringify([plan.planId, round, String(data.memberId), toCents_(amount), date, String(account), String(data.user), String(data.note || "").trim()]);
  var oblSheet = getSavingsGroupObligationsSheet_(r.walletId || plan.walletId);
  if (!oblSheet) return savingsErr_("NOT_FOUND", "সেভিংস শিট পাওয়া যায়নি।");
  // Idempotency BEFORE cap/balance/round checks: a retry of a landed payment
  // replays as duplicated even if the round has since filled or been paid.
  if (requestId) {
    var dup = savingsFindRequestInSheet_(oblSheet, 13, requestId);
    if (dup) {
      if (dup.fingerprint && dup.fingerprint !== fingerprint) return savingsErr_("DUPLICATE_REQUEST", "এই request ID আগে ভিন্ন তথ্য দিয়ে ব্যবহার করা হয়েছে।");
      return { status: "SUCCESS", message: "কিস্তি আগেই রেকর্ড হয়েছে।", duplicated: true,
        plan: savingsPlanToClient_(plan, getWalletById_(plan.walletId), savingsSummaryForPlan_(plan)) };
    }
  }
  if (plan.group && plan.group.rounds && round > plan.group.rounds) return savingsErr_("INVALID_ROUND", "রাউন্ড সংখ্যাটি সর্বোচ্চ রাউন্ডের বেশি হতে পারবে না।");
  var memberCount = savingsGroupMemberCount_(plan.planId, plan.walletId);
  if (memberCount && round > memberCount) return savingsErr_("INVALID_ROUND", "রাউন্ড সংখ্যাটি সদস্য সংখ্যার বেশি হতে পারবে না।");
  // Only the current open round accepts contributions (no future/PAID rounds).
  var openRound = savingsCurrentOpenRound_(plan);
  if (!openRound) return savingsErr_("NO_OPEN_ROUND", "সব রাউন্ডের পেআউট হয়ে গেছে।");
  if (round !== openRound) return savingsErr_("ROUND_NOT_OPEN", "শুধু চলমান রাউন্ড (" + openRound + ") এ কিস্তি দেওয়া যাবে।");
  var wc = savingsWalletCurrency_(data.user, plan.walletId, account, plan.currency, plan.account, !isSelfMember);
  if (wc.error) return wc.error;
  // Locate obligation + cap check before balance so errors are deterministic.
  var obligationId = null, oblRn = -1, paidCents = 0, existingReqCell = "";
  var oblRows = readSheetRows_(oblSheet, SAVINGS_GROUP_OBLIGATION_HEADERS);
  for (var i = 0; i < oblRows.length; i++) {
    var row = oblRows[i].row;
    if (String(row[1]) === String(plan.planId) && String(row[3]) === String(data.memberId) && String(row[2]) === String(round)) {
      obligationId = row[0]; oblRn = oblRows[i].rowNum; paidCents = centsOf_(row[6]); existingReqCell = row[12]; break;
    }
  }
  var requiredCents = centsOf_(plan.group.contribution);
  var newPaidCents = paidCents + toCents_(amount);
  if (requiredCents > 0 && newPaidCents > requiredCents) return savingsErr_("CONTRIBUTION_EXCEEDS", "এই রাউন্ডের নির্ধারিত কিস্তির চেয়ে বেশি যোগ করা যাবে না।");
  if (isSelfMember) {
    var balErr = requireSufficientBalance_(plan.walletId, account, amount, null);
    if (balErr) return savingsErr_("INSUFFICIENT_BALANCE", balErr.message);
  }
  // Unique effect row per payment (top-ups must not overwrite/duplicate ids).
  var effectRowId = "SC_" + (requestId ? requestId : Utilities.getUuid());
  var ts = nowStr();
  var status = requiredCents > 0 && newPaidCents >= requiredCents ? "PAID" : (newPaidCents > 0 ? "PARTIAL" : "UNPAID");
  try {
    if (isSelfMember) writeSavingsEffectRow_(wc.wallet, "Savings Contribution", amount, date, account, plan.name, effectRowId, data.user);
  } catch (e) { return savingsErr_("DATA_CONFLICT", "কিস্তি রেকর্ড করা যায়নি। কোনো পরিবর্তন হয়নি।"); }
  try {
    if (oblRn === -1) {
      obligationId = Utilities.getUuid();
      oblSheet.appendRow([obligationId, plan.planId, round, data.memberId, savingsRoundDueDate_(plan, round),
        requiredCents ? amountOf_(requiredCents) : "", amount, amountOf_(requiredCents - newPaidCents), status, date,
        savingsSafeText_(String(data.note || "").trim()), ts, savingsReqAppend_("", requestId, fingerprint)]);
    } else {
      oblSheet.getRange(oblRn, 7).setValue(amountOf_(newPaidCents));
      oblSheet.getRange(oblRn, 8).setValue(requiredCents ? amountOf_(requiredCents - newPaidCents) : "");
      oblSheet.getRange(oblRn, 9).setValue(status);
      oblSheet.getRange(oblRn, 10).setValue(date);
      oblSheet.getRange(oblRn, 12).setValue(ts);
      // Top-ups append their requestId to the history instead of losing it.
      oblSheet.getRange(oblRn, 13).setValue(savingsReqAppend_(existingReqCell, requestId, fingerprint));
    }
  } catch (e2) {
    try { if (isSelfMember) deleteSavingsEffectRow_(plan.walletId, effectRowId); } catch (e3) {}
    return savingsErr_("DATA_CONFLICT", "কিস্তি রেকর্ড করা যায়নি এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে।");
  }
  savingsUpdateRoundCollected_(plan, round, date); bumpSavingsCaches_();
  logAudit(data.user, "Savings contribution", plan.planId, "round " + round + " " + amount);
  return { status: "SUCCESS", message: "কিস্তি সফলভাবে রেকর্ড হয়েছে!",
    transaction: isSelfMember ? savingsEffectTxnObj_(wc.wallet, "Savings Contribution", amount, date, account, plan.name, effectRowId, data.user) : null,
    plan: savingsPlanToClient_(plan, wc.wallet, savingsSummaryForPlan_(plan)) };
}

function savingsUpdateRoundCollected_(plan, round, date) {
  var planId = plan.planId;
  var oblCtx = _savingsWalletSheet_(plan.walletId,'SavingsGroupObligations',SAVINGS_GROUP_OBLIGATION_HEADERS,[5,10]);
  var roundsCtx = _savingsWalletSheet_(plan.walletId,'SavingsGroupRounds',SAVINGS_GROUP_ROUND_HEADERS,[7,9]);
  if (!oblCtx || !roundsCtx) return;
  var oblSheet = oblCtx.sheet;
  var roundsSheet = roundsCtx.sheet;
  var collectedCents = 0;
  readSheetRows_(oblSheet, SAVINGS_GROUP_OBLIGATION_HEADERS).forEach(function (x) {
    var row = x.row;
    if (String(row[1]) === String(planId) && String(row[2]) === String(round)) collectedCents += centsOf_(row[6]);
  });
  var rn = -1;
  readSheetRows_(roundsSheet, SAVINGS_GROUP_ROUND_HEADERS).forEach(function (x) {
    if (rn === -1 && String(x.row[1]) === String(planId) && String(x.row[2]) === String(round)) rn = x.rowNum;
  });
  var expectedCents = centsOf_(plan.group.contribution) * savingsGroupMemberCount_(planId, plan.walletId);
  var ts = nowStr();
  if (rn === -1) {
    roundsSheet.appendRow([Utilities.getUuid(), planId, round, "", expectedCents ? amountOf_(expectedCents) : "",
      amountOf_(collectedCents), date, "", "", "OPEN", "", ts, ""]);
  } else {
    roundsSheet.getRange(rn, 6).setValue(amountOf_(collectedCents));
    roundsSheet.getRange(rn, 5).setValue(expectedCents ? amountOf_(expectedCents) : "");
    roundsSheet.getRange(rn, 12).setValue(ts);
  }
}

function recordSavingsGroupPayout(data) {
  setupDatabase();
  if (!data || !data.user) return savingsErr_("INVALID_INPUT", "তথ্য অসম্পূর্ণ।");
  var r = savingsRequirePlan_(data.planId, data.user, ["GROUP"]);
  if (r.error) return r.error;
  var plan = r.plan;
  if (!savingsHasAny_(data.user, ["SAVINGS_GROUP", "MANAGE_SAVINGS", "MANAGE_SAVINGS_TRANSACTIONS"])) return savingsErr_("PERMISSION_DENIED", "অনুমতি নেই।");
  if (!isValidAmount_(data.amount, walletCurrencyDecimals_(r.walletId))) return savingsErr_("INVALID_AMOUNT", amountError_(data.amount, { decimals: walletCurrencyDecimals_(r.walletId) }));
  var amount = amountOf_(toCents_(data.amount));
  var date = data.date || data.Date;
  if (!isValidTransactionDate_(date)) return savingsErr_("INVALID_DATE", "সঠিক তারিখ দিন।");
  date = normDateStr_(date);
  if (date < plan.startDate) return savingsErr_("INVALID_DATE", "পেআউটের তারিখ শুরুর তারিখের আগে হতে পারবে না।");
  if (savingsIsFutureDate_(date)) return savingsErr_("INVALID_DATE", "ভবিষ্যতের তারিখে পেআউট দেওয়া যাবে না।");
  var round = parseInt(data.round, 10);
  if (!Number.isFinite(round) || round < 1) return savingsErr_("INVALID_ROUND", "সঠিক রাউন্ড দিন।");
  var recipientMemberId = String(data.recipientMemberId || "");
  if (!recipientMemberId) return savingsErr_("INVALID_MEMBER", "গ্রহীতা সদস্য নির্বাচন করুন।");
  var recipient = savingsMemberRow_(plan.planId, recipientMemberId, plan.walletId);
  if (!recipient) return savingsErr_("INVALID_MEMBER", "গ্রহীতা এই পরিকল্পনার সদস্য নন।");
  var account = data.account || plan.account;
  var requestId = String(data.requestId || data.clientId || "");
  var fingerprint = JSON.stringify([plan.planId, round, recipientMemberId, toCents_(amount), date, String(account), String(data.user), !!data.allowCorrection]);
  var roundsCtx = _savingsWalletSheet_(plan.walletId,'SavingsGroupRounds',SAVINGS_GROUP_ROUND_HEADERS,[7,9]);
  var roundsSheet = roundsCtx ? roundsCtx.sheet : null;
  if (!roundsSheet) return savingsErr_("ROUND_NOT_OPEN", "আগে এই রাউন্ডে চাঁদা রেকর্ড করুন, তারপর পেআউট দিন।");
  // Idempotency before PAID/amount gates: identical retry replays, different
  // data with the same requestId is rejected.
  if (requestId) {
    var dup = savingsFindRequestInSheet_(roundsSheet, 13, requestId);
    if (dup) {
      if (dup.fingerprint && dup.fingerprint !== fingerprint) return savingsErr_("DUPLICATE_REQUEST", "এই request ID আগে ভিন্ন তথ্য দিয়ে ব্যবহার করা হয়েছে।");
      return { status: "SUCCESS", message: "পেআউট আগেই রেকর্ড হয়েছে।", duplicated: true,
        plan: savingsPlanToClient_(plan, getWalletById_(plan.walletId), savingsSummaryForPlan_(plan)) };
    }
  }
  if (plan.group && plan.group.rounds && round > plan.group.rounds) return savingsErr_("INVALID_ROUND", "রাউন্ড সংখ্যাটি সর্বোচ্চ রাউন্ডের বেশি হতে পারবে না।");
  var memberCount = savingsGroupMemberCount_(plan.planId, plan.walletId);
  if (memberCount && round > memberCount) return savingsErr_("INVALID_ROUND", "রাউন্ড সংখ্যাটি সদস্য সংখ্যার বেশি হতে পারবে না।");
  var wc = savingsWalletCurrency_(data.user, plan.walletId, account, plan.currency, plan.account);
  if (wc.error) return wc.error;
  var rn = -1, roundRow = null;
  readSheetRows_(roundsSheet, SAVINGS_GROUP_ROUND_HEADERS).forEach(function (x) {
    if (rn === -1 && String(x.row[1]) === String(plan.planId) && String(x.row[2]) === String(round)) { rn = x.rowNum; roundRow = x.row; }
  });
  if (rn === -1) return savingsErr_("ROUND_NOT_OPEN", "আগে এই রাউন্ডে চাঁদা রেকর্ড করুন, তারপর পেআউট দিন।");
  var roundId = String(roundRow[0]);
  var existingStatus = String(roundRow[9] || "").toUpperCase();
  var allowCorrection = !!(data.allowCorrection && hasPermission_(data.user, "MANAGE_SAVINGS"));
  if (existingStatus === "PAID" && !allowCorrection) return savingsErr_("ROUND_ALREADY_PAID", "এই রাউন্ডের পেআউট আগেই রেকর্ড হয়েছে। সংশোধনের অনুমতি ছাড়া আবার দেওয়া যাবে না।");
  // Recompute expected/collected from the CURRENT membership + obligations,
  // never trusting stale stored totals.
  var expectedCents = centsOf_(plan.group.contribution) * memberCount;
  var collectedCents = 0;
  savingsAllObligations_().forEach(function (o) {
    if (String(o[1]) === String(plan.planId) && String(o[2]) === String(round)) collectedCents += centsOf_(o[6]);
  });
  if (expectedCents <= 0) return savingsErr_("INVALID_AMOUNT", "এই রাউন্ডের প্রত্যাশিত পরিমাণ নির্ধারিত নয়।");
  if (collectedCents < expectedCents) return savingsErr_("NOT_ALL_COLLECTED", "সব সদস্য কিস্তি জমা দেওয়া পর্যন্ত পেআউট দেওয়া যাবে না।");
  // Payout must equal exactly what was collected (= expected) for the round.
  // Corrections are bound by the same rule — no arbitrary wallet credit.
  if (toCents_(amount) !== collectedCents || toCents_(amount) !== expectedCents) {
    return savingsErr_("PAYOUT_AMOUNT_MISMATCH", "পেআউটের পরিমাণ সংগৃহীত মোটের সমান হতে হবে (" + amountOf_(collectedCents) + ")।");
  }
  if (!allowCorrection) {
    var alreadyReceived = savingsAllRounds_().some(function (row) {
      return String(row[1]) === String(plan.planId) && String(row[3]) === recipientMemberId &&
        String(row[9]).toUpperCase() === "PAID" && String(row[0]) !== roundId;
    });
    if (alreadyReceived) return savingsErr_("MEMBER_ALREADY_RECEIVED", "এই সদস্য ইতিমধ্যে একবার গ্রহণ করেছেন। একই কমিটিতে দ্বিতীয়বার দেওয়া যাবে না।");
  }
  var recipientIsSelf = String(recipient.row[6] || "").toUpperCase() === "TRUE";
  // Write the NEW effect under a fresh id first; only after the round row is
  // updated do we delete the old effect. A failure mid-correction therefore
  // never leaves the round PAID with its wallet credit deleted.
  var oldEffectRowId = "SO_" + roundId;
  var newEffectRowId = oldEffectRowId + "_" + Utilities.getUuid();
  var oldRoundSnapshot = roundsSheet.getRange(rn, 1, 1, SAVINGS_GROUP_ROUND_HEADERS.length).getValues()[0];
  try {
    if (recipientIsSelf) writeSavingsEffectRow_(wc.wallet, "Savings Payout", amount, date, account, plan.name, newEffectRowId, data.user);
  } catch (e) { return savingsErr_("DATA_CONFLICT", "পেআউট রেকর্ড করা যায়নি। কোনো পরিবর্তন হয়নি।"); }
  try {
    roundsSheet.getRange(rn, 4).setValue(recipientMemberId);
    roundsSheet.getRange(rn, 5).setValue(amountOf_(expectedCents));
    roundsSheet.getRange(rn, 6).setValue(amountOf_(collectedCents));
    roundsSheet.getRange(rn, 8).setValue(amount);
    roundsSheet.getRange(rn, 9).setValue(date);
    roundsSheet.getRange(rn, 10).setValue("PAID");
    roundsSheet.getRange(rn, 12).setValue(nowStr());
    roundsSheet.getRange(rn, 13).setValue(savingsReqAppend_(roundRow[12], requestId, fingerprint));
  } catch (e2) {
    try { if (recipientIsSelf) deleteSavingsEffectRow_(plan.walletId, newEffectRowId); } catch (e3) {}
    try { roundsSheet.getRange(rn, 1, 1, SAVINGS_GROUP_ROUND_HEADERS.length).setValues([oldRoundSnapshot]); } catch (e4) {}
    return savingsErr_("DATA_CONFLICT", "পেআউট রেকর্ড করা যায়নি এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে।");
  }
  // Now remove every superseded effect for this round (legacy SO_<id> and any
  // earlier correction rows), keeping only the one just written.
  try {
    var resolved = resolveWalletSheet_(plan.walletId);
    if (resolved) {
      var txRows = readSheetRows_(resolved.sheet, TRANSACTION_HEADERS);
      // Delete bottom-up so row numbers stay valid.
      for (var ti = txRows.length - 1; ti >= 0; ti--) {
        var tid = String(txRows[ti].row[0] || "");
        if ((tid === oldEffectRowId || tid.indexOf(oldEffectRowId + "_") === 0) && tid !== newEffectRowId) {
          resolved.sheet.deleteRow(txRows[ti].rowNum);
        }
      }
      cacheRemove_("txns", "txns_" + plan.walletId);
    }
  } catch (e5) { invalidateLedgersAfterPartialWrite_([plan.walletId]); }
  bumpSavingsCaches_();
  logAudit(data.user, "Savings payout", plan.planId, "round " + round + " " + amount);
  return { status: "SUCCESS", message: "পেআউট সফলভাবে রেকর্ড হয়েছে!",
    transaction: recipientIsSelf ? savingsEffectTxnObj_(wc.wallet, "Savings Payout", amount, date, account, plan.name, newEffectRowId, data.user) : null,
    plan: savingsPlanToClient_(plan, wc.wallet, savingsSummaryForPlan_(plan)) };
}

function savingsAddMonths_(dateStr, monthOffset, dueDay) {
  var parts = String(dateStr).split("-").map(Number);
  var y = parts[0], m = parts[1], d = dueDay || parts[2];
  var target = new Date(y, m - 1 + monthOffset, 1);
  var lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  if (d > lastDay) d = lastDay;
  var mm = ("0" + (target.getMonth() + 1)).slice(-2);
  var dd = ("0" + d).slice(-2);
  return target.getFullYear() + "-" + mm + "-" + dd;
}

function generateSavingsFixedInstallments(data) {
  setupDatabase();
  var user = data && (data.user || data.username);
  var permErr = requirePermission_(user, "MANAGE_SAVINGS");
  if (permErr) return savingsPermErr_(permErr);
  var r = savingsRequirePlan_(data.planId, user, ["FIXED"]);
  if (r.error) return r.error;
  var plan = r.plan;
  var sheet = getSavingsFixedInstallmentsSheet_(plan.walletId);
  if (!sheet) return savingsErr_("NOT_FOUND", "কিস্তির শিট পাওয়া যায়নি।");
  var existing = readSheetRows_(sheet, SAVINGS_FIXED_INSTALLMENT_HEADERS)
    .filter(function (x) { return String(x.row[1]) === String(plan.planId); });
  var count = plan.fixed.durationMonths;
  var have = {};
  existing.forEach(function (x) { have[parseInt(x.row[2], 10)] = true; });
  if (existing.length >= count) return savingsErr_("ALREADY_GENERATED", "এই পরিকল্পনার কিস্তি আগেই তৈরি করা হয়েছে।");
  // Build only the missing installments (resumable after a partial failure)
  // and write them in one batch so the schedule lands atomically.
  var ts = nowStr();
  var rows = [];
  for (var n = 1; n <= count; n++) {
    if (have[n]) continue;
    rows.push([Utilities.getUuid(), plan.planId, n, savingsAddMonths_(plan.startDate, n, plan.fixed.dueDay),
      plan.fixed.amount, 0, "", "UNPAID", "", "", ts, ""]);
  }
  try {
    var startRow = sheet.getLastRow() + 1;
    sheet.getRange(startRow, 1, rows.length, SAVINGS_FIXED_INSTALLMENT_HEADERS.length).setValues(rows);
  } catch (e) {
    return savingsErr_("DATA_CONFLICT", "কিস্তি তৈরি ব্যর্থ হয়েছে। আবার চেষ্টা করুন — তৈরি হওয়া কিস্তি দ্বিগুণ হবে না।");
  }
  bumpSavingsCaches_();
  logAudit(user, "Savings fixed installments generated", plan.planId, String(rows.length));
  return { status: "SUCCESS", message: count + "টি কিস্তি তৈরি হয়েছে।", count: count };
}

function addSavingsFixedPayment(data) {
  setupDatabase();
  if (!data || !data.user) return savingsErr_("INVALID_INPUT", "তথ্য অসম্পূর্ণ।");
  var r = savingsRequirePlan_(data.planId, data.user, ["FIXED"]);
  if (r.error) return r.error;
  var plan = r.plan;
  if (!savingsHasAny_(data.user, ["SAVINGS_FIXED", "MANAGE_SAVINGS", "MANAGE_SAVINGS_TRANSACTIONS"])) return savingsErr_("PERMISSION_DENIED", "অনুমতি নেই।");
  if (!isValidAmount_(data.amount, walletCurrencyDecimals_(r.walletId))) return savingsErr_("INVALID_AMOUNT", amountError_(data.amount, { decimals: walletCurrencyDecimals_(r.walletId) }));
  var amount = amountOf_(toCents_(data.amount));
  var date = data.date || data.Date;
  if (!isValidTransactionDate_(date)) return savingsErr_("INVALID_DATE", "সঠিক তারিখ দিন।");
  date = normDateStr_(date);
  if (date < plan.startDate) return savingsErr_("INVALID_DATE", "তারিখ শুরুর তারিখের আগে হতে পারবে না।");
  if (savingsIsFutureDate_(date)) return savingsErr_("INVALID_DATE", "ভবিষ্যতের তারিখে পরিশোধ রেকর্ড করা যাবে না।");
  var account = data.account || plan.account;
  var requestId = String(data.requestId || data.clientId || "");
  var fingerprint = JSON.stringify([plan.planId, String(data.installmentId || ""), toCents_(amount), date, String(account), String(data.user)]);
  var instSheet = getSavingsFixedInstallmentsSheet_(plan.walletId);
  if (!instSheet) return savingsErr_("NOT_FOUND", "কিস্তি পাওয়া যায়নি।");
  // Idempotency BEFORE cap/balance: retries replay even when the installment
  // is now full or the wallet has since been drained. History is kept, so
  // retrying an earlier partial payment still dedupes after later payments.
  if (requestId) {
    var dup = savingsFindRequestInSheet_(instSheet, 12, requestId);
    if (dup) {
      if (dup.fingerprint && dup.fingerprint !== fingerprint) return savingsErr_("DUPLICATE_REQUEST", "এই request ID আগে ভিন্ন তথ্য দিয়ে ব্যবহার করা হয়েছে।");
      return { status: "SUCCESS", message: "পরিশোধ আগেই রেকর্ড হয়েছে।", duplicated: true,
        plan: savingsPlanToClient_(plan, getWalletById_(plan.walletId), savingsSummaryForPlan_(plan)) };
    }
  }
  var instRn = findSavingsRowByColValue_(instSheet, 1, data.installmentId);
  if (instRn === -1) return savingsErr_("NOT_FOUND", "কিস্তি পাওয়া যায়নি।");
  var inst = instSheet.getRange(instRn, 1, 1, SAVINGS_FIXED_INSTALLMENT_HEADERS.length).getValues()[0];
  if (String(inst[1]) !== String(plan.planId)) return savingsErr_("INVALID_INSTALLMENT", "এই কিস্তি এই পরিকল্পনার নয়।");
  var paidCents = centsOf_(inst[5]);
  var requiredCents = centsOf_(inst[4]);
  var newPaidCents = paidCents + toCents_(amount);
  if (requiredCents > 0 && newPaidCents > requiredCents) return savingsErr_("PAYMENT_EXCEEDS", "কিস্তির পরিমাণের চেয়ে বেশি পরিশোধ করা যাবে না।");
  var wc = savingsWalletCurrency_(data.user, plan.walletId, account, plan.currency, plan.account);
  if (wc.error) return wc.error;
  var balErr = requireSufficientBalance_(plan.walletId, account, amount, null);
  if (balErr) return savingsErr_("INSUFFICIENT_BALANCE", balErr.message);
  var effectRowId = "SF_" + String(inst[0]) + "_" + (requestId || Utilities.getUuid());
  try {
    writeSavingsEffectRow_(wc.wallet, "Savings Payment", amount, date, account, plan.name, effectRowId, data.user);
  } catch (e) { return savingsErr_("DATA_CONFLICT", "পরিশোধ রেকর্ড করা যায়নি। কোনো পরিবর্তন হয়নি।"); }
  try {
    instSheet.getRange(instRn, 6).setValue(amountOf_(newPaidCents));
    instSheet.getRange(instRn, 7).setValue(date);
    instSheet.getRange(instRn, 8).setValue(requiredCents > 0 && newPaidCents >= requiredCents ? "PAID" : "PARTIAL");
    instSheet.getRange(instRn, 9).setValue(effectRowId);
    instSheet.getRange(instRn, 11).setValue(nowStr());
    instSheet.getRange(instRn, 12).setValue(savingsReqAppend_(inst[11], requestId, fingerprint));
  } catch (e2) {
    try { deleteSavingsEffectRow_(plan.walletId, effectRowId); } catch (e3) {}
    return savingsErr_("DATA_CONFLICT", "পরিশোধ রেকর্ড করা যায়নি এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে।");
  }
  bumpSavingsCaches_();
  logAudit(data.user, "Savings fixed payment", plan.planId, amount + " " + plan.currency);
  return { status: "SUCCESS", message: "কিস্তি পরিশোধ সফলভাবে রেকর্ড হয়েছে!",
    transaction: savingsEffectTxnObj_(wc.wallet, "Savings Payment", amount, date, account, plan.name, effectRowId, data.user),
    plan: savingsPlanToClient_(plan, wc.wallet, savingsSummaryForPlan_(plan)) };
}

function closeSavingsFixedPlan(data) {
  setupDatabase();
  var user = data && (data.user || data.username);
  var permErr = requirePermission_(user, "MANAGE_SAVINGS");
  if (permErr) return savingsPermErr_(permErr);
  var r = savingsRequirePlan_(data.planId, user, ["FIXED"]);
  if (r.error) return r.error;
  var plan = r.plan;
  var closureDate = data.closureDate || data.date || data.ClosureDate;
  if (!isValidTransactionDate_(closureDate)) return savingsErr_("INVALID_DATE", "বন্ধ করার সঠিক তারিখ দিন।");
  closureDate = normDateStr_(closureDate);
  if (closureDate < plan.startDate) return savingsErr_("INVALID_DATE", "বন্ধ করার তারিখ শুরুর তারিখের আগে হতে পারবে না।");
  if (savingsIsFutureDate_(closureDate)) return savingsErr_("INVALID_DATE", "ভবিষ্যতের তারিখে পরিকল্পনা বন্ধ করা যাবে না।");
  // Money actually paid in, minus anything already credited back, is the
  // exact closure amount. Omitting it (or sending 0) defaults to that exact
  // amount so paid money is never stranded; anything else is rejected.
  var summary = savingsSummaryForPlan_(plan);
  var paidCents = centsOf_(summary.Paid);
  var alreadyCreditedCents = centsOf_(plan.fixed.closureAmount);
  var dueCents = paidCents - alreadyCreditedCents;
  if (dueCents < 0) dueCents = 0;
  // A20: a previous close attempt may have written the deterministic
  // SWC_<planId> credit but died before the status/closure columns landed.
  // Detect it up front: the retry completes the closure against that row
  // and must never write a second credit.
  var effectRowId = "SWC_" + plan.planId;
  var existingEffect = savingsExistingEffectRow_(plan.walletId, effectRowId);
  if (existingEffect && dueCents === 0 && centsOf_(existingEffect.Amount) === alreadyCreditedCents && alreadyCreditedCents > 0) {
    // Credit and closure amount already landed; only the status is missing.
    dueCents = alreadyCreditedCents;
  }
  var closureCents = dueCents;
  if (data.closureAmount !== undefined && data.closureAmount !== "" && data.closureAmount !== null && Number(data.closureAmount) !== 0) {
    if (!isValidAmount_(data.closureAmount, walletCurrencyDecimals_(plan.walletId))) return savingsErr_("INVALID_AMOUNT", amountError_(data.closureAmount, { decimals: walletCurrencyDecimals_(plan.walletId) }));
    closureCents = toCents_(data.closureAmount);
    if (closureCents !== dueCents) {
      return savingsErr_("INVALID_AMOUNT", "বন্ধ করার পরিমাণ পরিশোধিত মোটের সমান হতে হবে (" + amountOf_(dueCents) + ")।");
    }
  }
  var closureAmount = amountOf_(closureCents);
  var wc = null;
  var effectCreated = false;
  var closureAccount = data.account || plan.account;
  var effectiveClosureDate = closureDate;
  if (existingEffect && closureCents === 0 && centsOf_(existingEffect.Amount) > 0) {
    return savingsClosureEffectMismatch_(existingEffect, 0);
  }
  if (closureCents > 0) {
    var mismatch = savingsClosureEffectMismatch_(existingEffect, closureCents);
    if (mismatch) return mismatch;
    if (existingEffect) {
      // Money already landed in this account on this date; report/complete
      // against the stored row instead of the retry's account/date.
      closureAccount = existingEffect.Account;
      effectiveClosureDate = normDateStr_(existingEffect.Date) || closureDate;
    }
    wc = savingsWalletCurrency_(user, plan.walletId, closureAccount, plan.currency, plan.account);
    if (wc.error) return wc.error;
    if (!existingEffect) {
      try {
        writeSavingsEffectRow_(wc.wallet, "Savings Withdrawal", closureAmount, closureDate, closureAccount, plan.name, effectRowId, user);
        effectCreated = true;
      } catch (e) { return savingsErr_("DATA_CONFLICT", "পরিকল্পনা বন্ধ করা যায়নি। কোনো পরিবর্তন হয়নি।"); }
    }
  } else {
    effectRowId = null;
  }
  try {
    r.sheet.getRange(r.rowNum, 8).setValue("CLOSED");
    r.sheet.getRange(r.rowNum, 24).setValue(effectiveClosureDate);
    r.sheet.getRange(r.rowNum, 25).setValue(closureAmount || "");
    r.sheet.getRange(r.rowNum, 26).setValue(savingsSafeText_(String(data.closureNote || "").trim()));
    r.sheet.getRange(r.rowNum, 12).setValue(nowStr());
  } catch (e2) {
    // Roll back only a credit written by THIS attempt. A pre-existing
    // partial-write credit is left in place so the next retry can still
    // complete against it (deleting it here could also fail silently and
    // re-open the double-credit window this guard closes).
    if (effectCreated) { try { deleteSavingsEffectRow_(plan.walletId, effectRowId); } catch (e3) {} }
    return savingsErr_("DATA_CONFLICT", "পরিকল্পনা বন্ধ করা যায়নি এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে। আবার চেষ্টা করুন — ক্রেডিট দ্বিগুণ হবে না।");
  }
  bumpSavingsCaches_();
  logAudit(user, "Savings fixed plan closed", plan.planId, effectiveClosureDate + " " + closureAmount);
  return { status: "SUCCESS", message: "সঞ্চয় পরিকল্পনা বন্ধ করা হয়েছে।", closureAmount: closureAmount,
    transaction: wc ? savingsEffectTxnObj_(wc.wallet, "Savings Withdrawal", closureAmount, effectiveClosureDate, closureAccount, plan.name, effectRowId, user) : null };
}

// ============================================================
// API: FLEXIBLE OPERATIONS
// ============================================================

function addSavingsFlexDeposit(data) {
  setupDatabase();
  if (!data || !data.user) return savingsErr_("INVALID_INPUT", "তথ্য অসম্পূর্ণ।");
  var r = savingsRequirePlan_(data.planId, data.user, ["FLEXIBLE"]);
  if (r.error) return r.error;
  var plan = r.plan;
  if (!savingsHasAny_(data.user, ["SAVINGS_FLEXIBLE", "MANAGE_SAVINGS", "MANAGE_SAVINGS_TRANSACTIONS"])) {
    return savingsErr_("PERMISSION_DENIED", "অনুমতি নেই।");
  }
  if (!isValidAmount_(data.amount, walletCurrencyDecimals_(r.walletId))) return savingsErr_("INVALID_AMOUNT", amountError_(data.amount, { decimals: walletCurrencyDecimals_(r.walletId) }));
  var amount = amountOf_(toCents_(data.amount));
  var date = data.date || data.Date;
  if (!isValidTransactionDate_(date)) return savingsErr_("INVALID_DATE", "সঠিক তারিখ দিন।");
  date = normDateStr_(date);
  if (date < plan.startDate) return savingsErr_("INVALID_DATE", "তারিখ শুরুর তারিখের আগে হতে পারবে না।");
  if (savingsIsFutureDate_(date)) return savingsErr_("INVALID_DATE", "ভবিষ্যতের তারিখে জমা রেকর্ড করা যাবে না।");
  var requestId = String(data.requestId || data.clientId || "");
  if (requestId) {
    var depCtx=_savingsWalletSheet_(plan.walletId,'SavingsFlexDeposits',SAVINGS_FLEX_DEPOSIT_HEADERS,[4]);
    var dupRn = depCtx ? findSavingsRowByColValue_(depCtx.sheet, 11, requestId) : -1;
    if (dupRn !== -1) {
      var dupRow = depCtx.sheet.getRange(dupRn, 1, 1, SAVINGS_FLEX_DEPOSIT_HEADERS.length).getValues()[0];
      var same = String(dupRow[1]) === String(plan.planId) && centsOf_(dupRow[2]) === toCents_(amount) &&
        normDateStr_(dupRow[3]) === date && String(dupRow[5]) === String(data.account || plan.account);
      if (!same) return savingsErr_("DUPLICATE_REQUEST", "এই request ID আগে ভিন্ন তথ্য দিয়ে ব্যবহার করা হয়েছে।");
      return { status: "SUCCESS", message: "জমা আগেই রেকর্ড হয়েছে।", duplicated: true };
    }
  }
  var wc = savingsWalletCurrency_(data.user, plan.walletId, data.account || plan.account, plan.currency, plan.account);
  if (wc.error) return wc.error;
  var balErr = requireSufficientBalance_(plan.walletId, data.account || plan.account, amount, null);
  if (balErr) return savingsErr_("INSUFFICIENT_BALANCE", balErr.message);

  var depositId = Utilities.getUuid();
  var effectRowId = "SD_" + depositId;
  try {
    writeSavingsEffectRow_(wc.wallet, "Savings Deposit", amount, date, data.account || plan.account, plan.name, effectRowId, data.user);
  } catch (e) {
    return savingsErr_("DATA_CONFLICT", "জমা রেকর্ড করা যায়নি। কোনো পরিবর্তন হয়নি।");
  }
  try {
    (getSavingsFlexDepositsSheet_(plan.walletId)).appendRow([depositId, plan.planId, amount, date, plan.walletId,
      data.account || plan.account, savingsSafeText_(String(data.description || "").trim()), effectRowId, data.user, nowStr(), requestId]);
  } catch (e2) {
    try { deleteSavingsEffectRow_(plan.walletId, effectRowId); } catch (e3) { /* best effort */ }
    return savingsErr_("DATA_CONFLICT", "জমা রেকর্ড করা যায়নি এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে।");
  }
  logAudit(data.user, "Savings flex deposit", plan.planId, amount + " " + plan.currency);
  return {
    status: "SUCCESS", message: "জমা সফলভাবে রেকর্ড হয়েছে!",
    transaction: savingsEffectTxnObj_(wc.wallet, "Savings Deposit", amount, date, data.account || plan.account, plan.name, effectRowId, data.user),
    plan: savingsPlanToClient_(plan, wc.wallet, savingsSummaryForPlan_(plan)),
  };
}

function addSavingsFlexWithdrawal(data) {
  setupDatabase();
  if (!data || !data.user) return savingsErr_("INVALID_INPUT", "তথ্য অসম্পূর্ণ।");
  var r = savingsRequirePlan_(data.planId, data.user, ["FLEXIBLE"]);
  if (r.error) return r.error;
  var plan = r.plan;
  if (!savingsHasAny_(data.user, ["SAVINGS_FLEXIBLE", "MANAGE_SAVINGS", "MANAGE_SAVINGS_TRANSACTIONS"])) {
    return savingsErr_("PERMISSION_DENIED", "অনুমতি নেই।");
  }
  if (!isValidAmount_(data.amount, walletCurrencyDecimals_(r.walletId))) return savingsErr_("INVALID_AMOUNT", amountError_(data.amount, { decimals: walletCurrencyDecimals_(r.walletId) }));
  var amount = amountOf_(toCents_(data.amount));
  var date = data.date || data.Date;
  if (!isValidTransactionDate_(date)) return savingsErr_("INVALID_DATE", "সঠিক তারিখ দিন।");
  date = normDateStr_(date);
  if (date < plan.startDate) return savingsErr_("INVALID_DATE", "তারিখ শুরুর তারিখের আগে হতে পারবে না।");
  if (savingsIsFutureDate_(date)) return savingsErr_("INVALID_DATE", "ভবিষ্যতের তারিখে উত্তোলন রেকর্ড করা যাবে না।");
  var requestId = String(data.requestId || data.clientId || "");
  if (requestId) {
    var wdCtx0=_savingsWalletSheet_(plan.walletId,'SavingsFlexWithdrawals',SAVINGS_FLEX_WITHDRAWAL_HEADERS,[4]);
    var dupRn0 = wdCtx0 ? findSavingsRowByColValue_(wdCtx0.sheet, 11, requestId) : -1;
    if (dupRn0 !== -1) {
      var dupRow0 = wdCtx0.sheet.getRange(dupRn0, 1, 1, SAVINGS_FLEX_WITHDRAWAL_HEADERS.length).getValues()[0];
      var same0 = String(dupRow0[1]) === String(plan.planId) && centsOf_(dupRow0[2]) === toCents_(amount) &&
        normDateStr_(dupRow0[3]) === date && String(dupRow0[5]) === String(data.account || plan.account);
      if (!same0) return savingsErr_("DUPLICATE_REQUEST", "এই request ID আগে ভিন্ন তথ্য দিয়ে ব্যবহার করা হয়েছে।");
      return { status: "SUCCESS", message: "উত্তোলন আগেই রেকর্ড হয়েছে।", duplicated: true };
    }
  }

  // A withdrawal can never exceed what has actually been deposited into THIS
  // plan (deposited - already withdrawn), independent of the wallet balance.
  var summary = savingsSummaryForPlan_(plan);
  if (toCents_(amount) > centsOf_(summary.Balance)) {
    return savingsErr_("INSUFFICIENT_SAVINGS", "সঞ্চয় ব্যালেন্সের চেয়ে বেশি উত্তোলন করা যাবে না।");
  }

  var wc = savingsWalletCurrency_(data.user, plan.walletId, data.account || plan.account, plan.currency, plan.account);
  if (wc.error) return wc.error;

  var withdrawalId = Utilities.getUuid();
  var effectRowId = "SW_" + withdrawalId;
  try {
    writeSavingsEffectRow_(wc.wallet, "Savings Withdrawal", amount, date, data.account || plan.account, plan.name, effectRowId, data.user);
  } catch (e) {
    return savingsErr_("DATA_CONFLICT", "উত্তোলন রেকর্ড করা যায়নি। কোনো পরিবর্তন হয়নি।");
  }
  try {
    (getSavingsFlexWithdrawalsSheet_(plan.walletId)).appendRow([withdrawalId, plan.planId, amount, date, plan.walletId,
      data.account || plan.account, savingsSafeText_(String(data.description || "").trim()), effectRowId, data.user, nowStr(), requestId]);
  } catch (e2) {
    try { deleteSavingsEffectRow_(plan.walletId, effectRowId); } catch (e3) { /* best effort */ }
    return savingsErr_("DATA_CONFLICT", "উত্তোলন রেকর্ড করা যায়নি এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে।");
  }
  logAudit(data.user, "Savings flex withdrawal", plan.planId, amount + " " + plan.currency);
  return {
    status: "SUCCESS", message: "উত্তোলন সফলভাবে রেকর্ড হয়েছে!",
    transaction: savingsEffectTxnObj_(wc.wallet, "Savings Withdrawal", amount, date, data.account || plan.account, plan.name, effectRowId, data.user),
    plan: savingsPlanToClient_(plan, wc.wallet, savingsSummaryForPlan_(plan)),
  };
}

function deleteSavingsFlexTransaction(txnId, type, adminUsername) {
  setupDatabase();
  var permErr = requirePermission_(adminUsername, "MANAGE_SAVINGS_TRANSACTIONS");
  if (permErr) return savingsPermErr_(permErr);
  var t = String(type || "").toLowerCase();
  if (t !== "deposit" && t !== "withdrawal") return savingsErr_("INVALID_TYPE", "ধরন deposit বা withdrawal হতে হবে।");
  var isDeposit = t === "deposit";
  var loc = isDeposit ? findSavingsDepositLoc_(txnId) : findSavingsWithdrawalLoc_(txnId);
  if (!loc) return savingsErr_("NOT_FOUND", "লেনদেন পাওয়া যায়নি।");
  var sheet = loc.sheet, rn = loc.rowIndex;
  var row = sheet.getRange(rn, 1, 1, (isDeposit ? SAVINGS_FLEX_DEPOSIT_HEADERS : SAVINGS_FLEX_WITHDRAWAL_HEADERS).length).getValues()[0];
  var planId = row[1], walletId = row[4], effectRowId = row[7];
  var amountCents = centsOf_(row[2]);
  var r = savingsRequirePlan_(planId, adminUsername, ["FLEXIBLE"]);
  if (r.error) return r.error;
  // A5: the ledger row / effect row may sit in a different wallet than the
  // plan (legacy); that wallet must be Active too.
  var flexDelActiveErr = requireActiveWallets_([walletId, loc.walletId]);
  if (flexDelActiveErr) return savingsErr_(flexDelActiveErr.code, flexDelActiveErr.message);
  // Guards: deleting must not drive the savings balance OR the wallet
  // account balance negative (that is how money was created/destroyed).
  var summary = savingsSummaryForPlan_(r.plan);
  var balanceCents = centsOf_(summary.Balance);
  if (isDeposit && balanceCents - amountCents < 0) {
    return savingsErr_("INSUFFICIENT_SAVINGS", "এই জমা মুছলে সঞ্চয় ব্যালেন্স ঋণাত্মক হয়ে যাবে — আগে উত্তোলন মুছুন।");
  }
  if (!isDeposit) {
    // Deleting a withdrawal debits the wallet account again.
    var acctBalCents = centsOf_(getAccountBalance_(walletId, row[5], null));
    if (acctBalCents - amountCents < 0) {
      return savingsErr_("INSUFFICIENT_BALANCE", "এই উত্তোলন মুছলে Wallet অ্যাকাউন্টের ব্যালেন্স ঋণাত্মক হয়ে যাবে।");
    }
  }
  try {
    if (effectRowId) deleteSavingsEffectRow_(walletId, effectRowId);
  } catch (e) { return savingsErr_("DATA_CONFLICT", "লেনদেন মুছে ফেলা যায়নি। কোনো পরিবর্তন হয়নি।"); }
  try {
    sheet.deleteRow(rn);
  } catch (e2) {
    try {
      var wallet = getWalletById_(walletId);
      if (wallet) writeSavingsEffectRow_(wallet, isDeposit ? "Savings Deposit" : "Savings Withdrawal", row[2], row[3], row[5], r.plan.name, effectRowId, row[8]);
    } catch (e3) { invalidateLedgersAfterPartialWrite_([walletId]); }
    return savingsErr_("DATA_CONFLICT", "লেনদেন মুছে ফেলা যায়নি এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে।");
  }
  bumpSavingsCaches_();
  logAudit(adminUsername, "Savings flex txn deleted", planId, (isDeposit ? "deposit " : "withdrawal ") + txnId);
  return { status: "SUCCESS", message: "লেনদেন মুছে ফেলা হয়েছে।" };
}

function closeSavingsFlexPlan(data) {
  setupDatabase();
  var user = data && (data.user || data.username);
  var permErr = requirePermission_(user, "MANAGE_SAVINGS");
  if (permErr) return savingsPermErr_(permErr);
  var r = savingsRequirePlan_(data.planId, user, ["FLEXIBLE"]);
  if (r.error) return r.error;
  var plan = r.plan;

  var closureDate = data.closureDate || data.date || data.ClosureDate;
  if (!isValidTransactionDate_(closureDate)) return savingsErr_("INVALID_DATE", "বন্ধ করার সঠিক তারিখ দিন।");
  closureDate = normDateStr_(closureDate);
  if (closureDate < plan.startDate) return savingsErr_("INVALID_DATE", "বন্ধ করার তারিখ শুরুর তারিখের আগে হতে পারবে না।");
  if (savingsIsFutureDate_(closureDate)) return savingsErr_("INVALID_DATE", "ভবিষ্যতের তারিখে পরিকল্পনা বন্ধ করা যাবে না।");

  // A20: a previous close attempt may have written the deterministic
  // SFC_<planId> wallet credit and/or its withdrawal ledger row but died
  // before the plan status/closure columns landed (or a rollback delete
  // failed). Detect both up front so the retry completes the closure
  // against the rows that already exist and never credits a second time.
  var effectRowId = "SFC_" + plan.planId;
  var existingEffect = savingsExistingEffectRow_(plan.walletId, effectRowId);
  var existingLedger = null;
  var wdSheet0 = getSavingsFlexWithdrawalsSheet_(plan.walletId);
  if (wdSheet0) {
    var wdRows = readSheetRows_(wdSheet0, SAVINGS_FLEX_WITHDRAWAL_HEADERS);
    for (var wi = 0; wi < wdRows.length; wi++) {
      if (String(wdRows[wi].row[1]) === String(plan.planId) && String(wdRows[wi].row[7]) === effectRowId) {
        existingLedger = wdRows[wi];
        break;
      }
    }
  }
  var existingLedgerCents = existingLedger ? centsOf_(existingLedger.row[2]) : 0;

  // Closing returns the ENTIRE remaining savings balance to the wallet. An
  // explicit amount is accepted only when it equals the full balance, so a
  // closed plan can never silently strand money inside it. When a closure
  // ledger row already landed, Summary.Balance is already net of it, so the
  // full closure amount is balance + that ledger row.
  var summary = savingsSummaryForPlan_(plan);
  var balanceCents = centsOf_(summary.Balance);
  var closureAmountCents = balanceCents + existingLedgerCents;
  // A non-empty, non-zero amount is accepted only when it equals the full
  // balance. An empty/omitted amount (or an explicit 0, which the UI sends for an
  // already-empty plan) simply means "return the whole balance" (possibly 0).
  if (data.closureAmount !== undefined && data.closureAmount !== "" && data.closureAmount !== null && Number(data.closureAmount) !== 0) {
    if (!isValidAmount_(data.closureAmount, walletCurrencyDecimals_(plan.walletId))) return savingsErr_("INVALID_AMOUNT", amountError_(data.closureAmount, { decimals: walletCurrencyDecimals_(plan.walletId) }));
    var requestedCents = toCents_(data.closureAmount);
    if (requestedCents !== closureAmountCents) {
      return savingsErr_("INVALID_AMOUNT", "বন্ধ করার পরিমাণ অবশিষ্ট সঞ্চয় ব্যালেন্সের সমান হতে হবে (" + amountOf_(closureAmountCents) + ")।");
    }
    closureAmountCents = requestedCents;
  }
  var closureAmount = amountOf_(closureAmountCents);

  var wc = null;
  var effectCreated = false;
  var closureAccount = data.account || plan.account;
  var effectiveClosureDate = closureDate;
  if (existingEffect && closureAmountCents === 0 && centsOf_(existingEffect.Amount) > 0) {
    return savingsClosureEffectMismatch_(existingEffect, 0);
  }
  if (closureAmountCents > 0) {
    var mismatch = savingsClosureEffectMismatch_(existingEffect, closureAmountCents);
    if (mismatch) return mismatch;
    if (existingEffect) {
      // Money already landed in this account on this date.
      closureAccount = existingEffect.Account;
      effectiveClosureDate = normDateStr_(existingEffect.Date) || closureDate;
    } else if (existingLedger) {
      // Ledger landed but its credit was rolled back: re-credit exactly the
      // ledger's account/date/amount, once.
      closureAccount = existingLedger.row[5];
      effectiveClosureDate = normDateStr_(existingLedger.row[3]) || closureDate;
    }
    wc = savingsWalletCurrency_(user, plan.walletId, closureAccount, plan.currency, plan.account);
    if (wc.error) return wc.error;
    if (!existingEffect) {
      try {
        writeSavingsEffectRow_(wc.wallet, "Savings Withdrawal", closureAmount, effectiveClosureDate, closureAccount, plan.name, effectRowId, user);
        effectCreated = true;
      } catch (e) {
        return savingsErr_("DATA_CONFLICT", "পরিকল্পনা বন্ধ করা যায়নি। কোনো পরিবর্তন হয়নি।");
      }
    }
  } else {
    effectRowId = null;
  }

  var ledgerId = existingLedger ? String(existingLedger.row[0]) : null;
  var ledgerCreated = false;
  try {
    if (closureAmountCents > 0 && !existingLedger) {
      // A withdrawal ledger row keeps Summary.Balance at zero and leaves a
      // visible trail of where the closing money went.
      ledgerId = Utilities.getUuid();
      (getSavingsFlexWithdrawalsSheet_(plan.walletId)||{appendRow:function(){throw new Error('missing wallet sheet');}}).appendRow([ledgerId, plan.planId, closureAmount, effectiveClosureDate, plan.walletId,
        closureAccount, savingsSafeText_(String(data.description || "").trim() || "সঞ্চয় পরিকল্পনা বন্ধের ফলে ফেরত"),
        effectRowId, user, nowStr(), ""]);
      ledgerCreated = true;
    }
    r.sheet.getRange(r.rowNum, 8).setValue("CLOSED");
    r.sheet.getRange(r.rowNum, 24).setValue(effectiveClosureDate);
    r.sheet.getRange(r.rowNum, 25).setValue(closureAmount || "");
    r.sheet.getRange(r.rowNum, 26).setValue(savingsSafeText_(String(data.closureNote || "").trim()));
    r.sheet.getRange(r.rowNum, 12).setValue(nowStr());
  } catch (e2) {
    // Roll back only rows written by THIS attempt; pre-existing partial-
    // write rows stay so the next retry completes against them instead of
    // re-crediting (their rollback deletes could also fail silently).
    if (ledgerCreated && ledgerId) {
      try {
        var wdSheet=getSavingsFlexWithdrawalsSheet_(plan.walletId); var ledgerRn = wdSheet ? findSavingsRowByColValue_(wdSheet, 1, ledgerId) : -1;
        if (ledgerRn !== -1 && wdSheet) wdSheet.deleteRow(ledgerRn);
      } catch (eL) { /* best effort */ }
    }
    if (effectCreated) { try { deleteSavingsEffectRow_(plan.walletId, effectRowId); } catch (e3) { /* best effort */ } }
    return savingsErr_("DATA_CONFLICT", "পরিকল্পনা বন্ধ করা যায়নি এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে। আবার চেষ্টা করুন — ক্রেডিট দ্বিগুণ হবে না।");
  }
  bumpSavingsCaches_();
  logAudit(user, "Savings flex plan closed", plan.planId, effectiveClosureDate + " " + closureAmount);
  var closed = rowToSavingsPlan_(r.sheet.getRange(r.rowNum, 1, 1, SAVINGS_PLAN_HEADERS.length).getValues()[0]);
  return {
    status: "SUCCESS", message: "সঞ্চয় পরিকল্পনা বন্ধ করা হয়েছে।",
    transaction: wc ? savingsEffectTxnObj_(wc.wallet, "Savings Withdrawal", closureAmount, effectiveClosureDate, closureAccount, plan.name, effectRowId, user) : null,
    plan: savingsPlanToClient_(closed, getWalletById_(closed.walletId), savingsSummaryForPlan_(closed)),
  };
}
