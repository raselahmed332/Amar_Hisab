// ============================================================
// হাওলাত (LOAN) MODULE
// ============================================================
// Loan ledger lives in two logical sheets (Loans + LoanPayments).
// Every loan/payment money movement is ALSO written into the owning
// wallet's transaction sheet under dedicated types that change the
// wallet balance but are NEVER counted as Income/Expense:
//   GIVEN  loan   -> "Loan Out"      (wallet -)
//   GIVEN  repay  -> "Loan Repaid"   (wallet +)
//   TAKEN  loan   -> "Loan In"       (wallet +)
//   TAKEN  repay  -> "Loan Payment"  (wallet -)
// Currency is ALWAYS derived from the selected wallet; the
// frontend-supplied currency is only cross-checked and rejected on mismatch.
// ============================================================

// ---------------- ERROR HELPERS ----------------

function loanErr_(code, message) {
  return { status: "ERROR", message: message, code: code };
}

function permErrWithCode_(permErr) {
  return { status: "ERROR", message: permErr.message, code: "PERMISSION_DENIED" };
}


function loanSafeText_(v){ return typeof spreadsheetSafeText_==="function" ? spreadsheetSafeText_(v) : v; }
function loanTodayStr_(){ return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd"); }
function loanIsFutureDate_(d){ return normDateStr_(d) > loanTodayStr_(); }
// Resulting-balance guard for effect-row edits. signedCents: + = credit to the
// account, - = debit. Both the old and new account must end non-negative.
function loanEditBalanceError_(walletId, oldAccount, oldSignedCents, newAccount, newSignedCents) {
  var oldBal = centsOf_(getAccountBalance_(walletId, oldAccount, null));
  if (String(oldAccount) === String(newAccount)) {
    if (oldBal - oldSignedCents + newSignedCents < 0) return loanErr_("INSUFFICIENT_BALANCE", "এই পরিবর্তনে অ্যাকাউন্টের ব্যালেন্স ঋণাত্মক হয়ে যাবে।");
    return null;
  }
  if (oldBal - oldSignedCents < 0) return loanErr_("INSUFFICIENT_BALANCE", "পুরনো অ্যাকাউন্ট থেকে অর্থ সরালে ব্যালেন্স ঋণাত্মক হয়ে যাবে।");
  var newBal = centsOf_(getAccountBalance_(walletId, newAccount, null));
  if (newBal + newSignedCents < 0) return loanErr_("INSUFFICIENT_BALANCE", "নতুন অ্যাকাউন্টে পর্যাপ্ত ব্যালেন্স নেই।");
  return null;
}

// ---------------- VALIDATION HELPERS ----------------

function isValidLoanPhone_(phone) {
  var s = String(phone || "").trim();
  if (!s) return false;
  var digits = s.replace(/[^\d]/g, "");
  return digits.length >= 6 && digits.length <= 15;
}

function validateOptionalLoanDate_(dateStr, loanDate, code) {
  if (!dateStr) return { value: "", error: null };
  if (!isValidTransactionDate_(dateStr)) return { value: "", error: loanErr_(code, "সঠিক তারিখ দিন।") };
  if (dateStr < normDateStr_(loanDate)) return { value: "", error: loanErr_(code, "তারিখ হাওলাতের তারিখের আগে হতে পারবে না।") };
  return { value: dateStr, error: null };
}

function loanEffectDescription_(effectType) {
  if (effectType === "Loan Out") return "হাওলাত দিলাম";
  if (effectType === "Loan In") return "হাওলাত নিলাম";
  if (effectType === "Loan Repaid") return "ফেরত পেয়েছি";
  if (effectType === "Loan Payment") return "ফেরত দিয়েছি";
  return effectType;
}

function computeLoanStatus_(amount, totalRepaid, dueDate) {
  // Remaining is compared in integer minor units: "is it paid off?" must never be
  // decided by a float tolerance, or a 1-cent residue can flip the status.
  var remaining = centsOf_(amount) - centsOf_(totalRepaid);
  if (remaining <= 0) return "PAID";
  var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
  if (dueDate && String(dueDate) < today) return "OVERDUE";
  if (centsOf_(totalRepaid) > 0) return "PARTIAL";
  return "ACTIVE";
}

// ---------------- AUTHORITATIVE FINANCIAL STATE ----------------
//
// The financial truth of a loan is ALWAYS derived from its ledger rows:
//     totalLoan = originalAmount + SUM(valid additions)
//     remaining = totalLoan - SUM(valid repayments)   (raw, NOT clamped)
// The stored TotalRepaid / RemainingAmount / Status columns are treated only as
// a cache for display and are NEVER the source of truth for decisions.
// Mutating paths enforce remaining >= -EPSILON (see the "never overpay" checks),
// so a healthy ledger never shows a negative remaining. Math.max(0,...) is
// deliberately NOT used: it would silently hide an over-repaid/corrupt state,
// and State override (§6) forbids clamping recorded state.

function readAllPayments_() {
  var cached = cacheGet_("loans", "payments_" + loansCacheKey_());
  if (cached !== undefined) return cached;
  var out = [];
  getAllWalletIds_().forEach(function (walletId) {
    var ctx = loanPaymentsSheetForWallet_(walletId);
    if (!ctx) return;
    var sheet = ctx.sheet;
    if (sheet.getLastRow() < 2) return;
    var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, LOAN_PAYMENT_HEADERS.length).getValues();
    for (var i = 0; i < data.length; i++) {
      if (!data[i][0]) continue;
      var p = paymentFromRow_(data[i], i + 2);
      if (!p.walletId) p.walletId = ctx.walletId;
      p._walletId = ctx.walletId;
      out.push(p);
    }
  });
  cachePut_("loans", "payments_" + loansCacheKey_(), out);
  return out;
}

function paymentCentsForLoan_(loanId) {
  var sumCents = 0;
  readAllPayments_().forEach(function (p) {
    if (String(p.loanId) === String(loanId)) sumCents += centsOf_(p.amount);
  });
  return sumCents;
}

// Single authoritative calculation for a loan's current financial state.
// addSum / repaySum may be supplied to avoid re-reading the sheets (list reads),
// otherwise they are computed from the ledger directly so mutating paths are
// always fresh. All arithmetic is done in integer minor units; the returned object
// carries normal decimal numbers so callers and the API are unchanged.
function getLoanFinancialState_(loan, addSum, repaySum) {
  var baseCents = centsOf_(loan.amount);
  var addCents = addSum !== undefined && addSum !== null ? centsOf_(addSum) : additionCentsForLoan_(loan.id);
  var repCents = repaySum !== undefined && repaySum !== null ? centsOf_(repaySum) : paymentCentsForLoan_(loan.id);
  var totalLoanCents = baseCents + addCents;
  var remainingCents = totalLoanCents - repCents;
  var totalLoan = amountOf_(totalLoanCents);
  var rep = amountOf_(repCents);
  var status;
  if (String(loan.status).toUpperCase() === "CANCELLED") status = "CANCELLED";
  else status = computeLoanStatus_(totalLoan, rep, loan.dueDate);
  return {
    originalAmount: amountOf_(baseCents), additionalAmount: amountOf_(addCents), totalLoanAmount: totalLoan,
    totalRepaid: rep, remainingAmount: amountOf_(remainingCents), status: status,
  };
}

// ---------------- PERSON IDENTITY ----------------
//
// Person identity is stable across loans of the same contact. Priority order:
//   1. an existing personId that already matches,
//   2. the caller-supplied personId,
//   3. a deterministic id derived from the normalized phone (stored on new
//      loans so personId self-populates without ever changing per submission).
// Phone always wins over name; name-only matching is limited to records where
// BOTH sides have no phone so two people who merely share a name never merge.

function normalizePersonName_(name) {
  return String(name || "").toLowerCase().replace(/\s+/g, " ").replace(/[^\w\s.-]/g, "").trim();
}

function normalizePhoneDigits_(phone) {
  return String(phone || "").replace(/[^\d]/g, "");
}

// Whether two phone numbers (already digit-only) represent the SAME subscriber.
// Google Sheets drops a leading "0" and a leading "+" when storing them, so the
// same number can appear as 0506556656, 506556656, 965506556656 or +965... —
// these must still match. Rules:
//   1. identical digits;
//   2. equal after stripping all leading zeros (0506556656 ~ 506556656);
//   3. one is a suffix of the other once leading zeros are stripped, meaning the
//      longer one is just "country-code" + the same number, e.g. 965506556656
//      ends with 506556656. A minimum length avoids merging on short coincidences.
function phonesMatch_(a, b) {
  a = String(a || "").replace(/[^\d]/g, "");
  b = String(b || "").replace(/[^\d]/g, "");
  if (!a || !b) return false;
  if (a === b) return true;
  var a0 = a.replace(/^0+/, "");
  var b0 = b.replace(/^0+/, "");
  if (a0 && a0 === b0) return true;
  var min = 7;
  if (a0.length >= min && b0.length >= min) {
    if (a0.length > b0.length && a0.slice(-b0.length) === b0) return true;
    if (b0.length > a0.length && b0.slice(-a0.length) === a0) return true;
  }
  return false;
}

function personContactKey_(name, phone) {
  var digits = normalizePhoneDigits_(phone);
  var n = normalizePersonName_(name);
  return digits ? "P" + digits : (n ? "N" + n : "");
}

function hashStr_(s) {
  var h = 5381;
  for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16).slice(0, 8);
}

function deterministicPersonId_(name, phone) {
  var key = personContactKey_(name, phone);
  if (!key) return "";
  return key.charAt(0) === "P" ? "P" + key.slice(1) : "N" + hashStr_(key) + "_" + key.slice(1);
}

var PERSON_ID_RE = /^[A-Za-z0-9_-]{1,48}$/;
function sanitizePersonId_(id) {
  var s = String(id || "").trim();
  return PERSON_ID_RE.test(s) ? s : "";
}

// Whether a caller-supplied identity belongs to the SAME person as a loan.
// Phone is authoritative; a personId (when both sides have one) must match
// exactly; name-only matching is limited to records where BOTH sides have no
// phone, so two people who merely share a name never merge.
function loanPersonIdentityMatches_(loan, personName, phone, personId) {
  var incomingKey = personContactKey_(personName, phone);
  var loanKey = personContactKey_(loan.personName, loan.phone);
  var incomingId = sanitizePersonId_(personId);
  if (incomingId && String(loan.personId || "") && String(incomingId) === String(loan.personId)) return true;
  var loanDigits = normalizePhoneDigits_(loan.phone);
  var inDigits = normalizePhoneDigits_(phone);
  if (loanDigits && inDigits && phonesMatch_(loanDigits, inDigits)) return true;
  if (!loanDigits && !inDigits && normalizePersonName_(loan.personName) === normalizePersonName_(personName)) return true;
  if (incomingKey && incomingKey === loanKey) return true;
  return false;
}

function resolvePersonForLoanInput_(allLoans, personName, phone, personId) {
  var inputKey = personContactKey_(personName, phone);
  var inputDigits = normalizePhoneDigits_(phone);
  var cleanId = sanitizePersonId_(personId);
  var matched = [];
  var seen = {};
  for (var i = 0; i < allLoans.length; i++) {
    var l = allLoans[i];
    if (!l || !l.id || seen[l.id]) continue;
    var lKey = personContactKey_(l.personName, l.phone);
    var lDigits = normalizePhoneDigits_(l.phone);
    var same = false;
    if (cleanId && l.personId && String(l.personId) === cleanId) same = true;
    else if (inputDigits && lDigits && phonesMatch_(inputDigits, lDigits)) same = true;
    else if (!inputDigits && !lDigits && inputKey && inputKey === lKey) same = true;
    if (same) { seen[l.id] = true; matched.push(l); }
  }
  // Reuse an existing personId (e.g. from a migrated record) before deriving one.
  var reused = "";
  for (var j = 0; j < matched.length; j++) {
    if (matched[j].personId) { reused = String(matched[j].personId); break; }
  }
  var resolvedId = reused || cleanId || deterministicPersonId_(personName, phone);
  return { personId: resolvedId, matched: matched, key: inputKey };
}

// Finds and returns the genuinely OUTSTANDING loans of one person, computed from
// authoritative ledger state, scoped to the user's wallet access. PAID, CANCELLED
// and zero-balance loans never appear. Supports multiple active loans.
function personOutstandingLoans_(username, allLoans, personId, personName, phone) {
  var person = resolvePersonForLoanInput_(allLoans, personName, phone, personId);
  if (!person.matched.length) return { status: "SUCCESS", loans: [], personId: person.personId };
  var accessible = getUserWalletAccess_(getUserRecord_(username));
  var repayMap = repaymentSumMap_();
  var addSumMap = additionSumMap_();
  var out = [];
  for (var j = 0; j < person.matched.length; j++) {
    var l = person.matched[j];
    if (accessible.indexOf(String(l.walletId)) === -1) continue;
    var st = getLoanFinancialState_(l, addSumMap[String(l.id)] || 0, repayMap[String(l.id)] || 0);
    if (st.status === "CANCELLED" || centsOf_(st.remainingAmount) <= 0) continue;
    out.push(loanToClient_(l, { financialState: st }));
  }
  out.sort(function (a, b) { return String(b.loanDate || "").localeCompare(String(a.loanDate || "")); });
  return { status: "SUCCESS", loans: out, personId: person.personId };
}

function getPersonActiveLoans(username, identity) {
  setupDatabase();
  var permErr = requirePermission_(username, "VIEW_LOANS");
  if (permErr) return permErrWithCode_(permErr);
  identity = identity || {};
  var name = String(identity.personName || "").trim();
  var phone = String(identity.phone || "").trim();
  if (!name && !isValidLoanPhone_(phone)) {
    return loanErr_("PERSON_NOT_FOUND", "ব্যক্তির নাম অথবা ফোন নম্বর দিন।");
  }
  var r = personOutstandingLoans_(username, readLoansRaw_(), identity.personId, name, phone);
  return { status: "SUCCESS", loans: r.loans, personId: r.personId || "" };
}

// Validates wallet + account + currency as one authoritative unit.
// expectedCurrency (optional) forces the wallet to share the loan currency.
// previousAccount (optional) is the loan/payment/addition's stored account: an
// edit that leaves the account untouched is allowed to keep an account that has
// since been deactivated, so retiring an account never freezes existing records.
function loanWalletCurrency_(username, walletId, account, expectedCurrency, previousAccount) {
  if (!walletId) return { error: loanErr_("WALLET_REQUIRED", "Wallet নির্বাচন করুন।") };
  var accessErr = requireWalletAccess_(username, walletId);
  if (accessErr) return { error: loanErr_("INVALID_WALLET", accessErr.message) };
  var activeErr = requireActiveWallet_(walletId);
  if (activeErr) return { error: loanErr_(activeErr.code || "INVALID_WALLET", activeErr.message) };
  var wallet = getWalletById_(walletId);
  var accountErr = requireActiveAccount_(walletId, account);
  if (accountErr) {
    var unchanged = previousAccount !== undefined && previousAccount !== null &&
      String(previousAccount) === String(account);
    if (!unchanged || !isValidAccountForWallet_(walletId, account)) {
      return { error: loanErr_("INVALID_ACCOUNT", accountErr.message) };
    }
  }
  if (!isLoanCurrency_(wallet.Currency)) {
    return { error: loanErr_("INVALID_CURRENCY", "এই Wallet এর কারেন্সি হাওলাতের জন্য সমর্থিত নয়।") };
  }
  if (expectedCurrency && wallet.Currency !== expectedCurrency) {
    return { error: loanErr_("CURRENCY_MISMATCH", "Wallet কারেন্সি লোনের কারেন্সির সাথে মেলে না।") };
  }
  return { wallet: wallet };
}

// A loan's wallet is LOCKED for good as soon as the loan has any financial
// history at all: its own "L_" wallet effect row, or any addition ("A_"), or
// any repayment ("P_"). Relocating the loan would mean deleting money already
// written into one wallet's ledger and re-appending it to another, which
// rewrites where the money was actually taken from / handed over and leaves
// both wallets' historical statements disagreeing with the loan record. The
// move is therefore refused outright rather than "fixed up" silently, and the
// caller is told to cancel the loan and create a new one.
// Returns a user-facing message when the wallet is locked, or null when the
// loan genuinely has no recorded money movement and may still be moved.
function loanWalletLockReason_(loan) {
  if (loadEffectRowSnapshot_(loan.walletId, "L_" + loan.id)) {
    return "লোনের Wallet বদলানো যাবে না — হাওলাতের টাকার হিসাব ইতিমধ্যে এই Wallet-এ লেখা হয়েছে। লোনটি বাতিল করে নতুন লোন তৈরি করুন।";
  }
  if (readAdditionsForLoan_(loan.id).length) {
    return "লোনের Wallet বদলানো যাবে না — এই লোনে আগে টাকা যোগ করা হয়েছে। লোনটি বাতিল করে নতুন লোন তৈরি করুন।";
  }
  if (readPaymentsForLoan_(loan.id).length) {
    return "লোনের Wallet বদলানো যাবে না — এই লোনের ফেরতের হিসাব ইতিমধ্যে Wallet-এ লেখা হয়েছে। লোনটি বাতিল করে নতুন লোন তৈরি করুন।";
  }
  return null;
}

// ---------------- V2 WALLET-SCOPED LOCATION HELPERS ----------------
// In V2, Loans / LoanPayments / LoanAdditions live inside the owning wallet's
// spreadsheet. All reads aggregate across wallet files; all writes resolve an
// explicit {walletId, wallet, sheet, rowIndex} location first.

function findRowByCol_(sheet, col1Based, value) {
  var last = sheet.getLastRow();
  if (last < 2) return -1;
  var vals = sheet.getRange(2, col1Based, last - 1, 1).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0] || '') === String(value || '')) return i + 2;
  }
  return -1;
}

function loanSheetForWallet_(walletId, sheetName, headers, dateCols) {
  var resolved = resolveWalletSheet_(walletId);
  if (!resolved) return null;
  var sheet = resolved.spreadsheet.getSheetByName(sheetName) || getWalletDataSheet_(walletId, sheetName, headers);
  ensureHeaderColumns_(sheet, headers);
  setDateColumnsAsText_(sheet, dateCols);
  return { walletId: String(walletId), wallet: resolved.wallet, sheet: sheet, spreadsheet: resolved.spreadsheet };
}
function loansSheetForWallet_(walletId) { return loanSheetForWallet_(walletId, "Loans", LOAN_HEADERS, [9, 12, 13]); }
function loanPaymentsSheetForWallet_(walletId) { return loanSheetForWallet_(walletId, "LoanPayments", LOAN_PAYMENT_HEADERS, [9]); }
function loanAdditionsSheetForWallet_(walletId) { return loanSheetForWallet_(walletId, "LoanAdditions", LOAN_ADDITION_HEADERS, [6]); }

function findLoanLocByCol_(col1Based, value, preferredWalletId) {
  var order = [];
  if (preferredWalletId) order.push(String(preferredWalletId));
  getAllWalletIds_().forEach(function (w) { w = String(w); if (order.indexOf(w) === -1) order.push(w); });
  for (var i = 0; i < order.length; i++) {
    var ctx = loansSheetForWallet_(order[i]);
    if (!ctx) continue;
    var rn = findRowByCol_(ctx.sheet, col1Based, value);
    if (rn !== -1) return { walletId: ctx.walletId, wallet: ctx.wallet, sheet: ctx.sheet, rowIndex: rn };
  }
  return null;
}
function findLoanLoc_(loanId, preferredWalletId) { return findLoanLocByCol_(1, loanId, preferredWalletId); }
function findLoanRequestLoc_(requestId, preferredWalletId) { return requestId ? findLoanLocByCol_(21, requestId, preferredWalletId) : null; }
function findPaymentLocByCol_(col1Based, value, preferredWalletId) {
  var order = [];
  if (preferredWalletId) order.push(String(preferredWalletId));
  getAllWalletIds_().forEach(function (w) { w = String(w); if (order.indexOf(w) === -1) order.push(w); });
  for (var i = 0; i < order.length; i++) {
    var ctx = loanPaymentsSheetForWallet_(order[i]);
    if (!ctx) continue;
    var rn = findRowByCol_(ctx.sheet, col1Based, value);
    if (rn !== -1) return { walletId: ctx.walletId, wallet: ctx.wallet, sheet: ctx.sheet, rowIndex: rn };
  }
  return null;
}
function findPaymentLoc_(paymentId, preferredWalletId) { return findPaymentLocByCol_(1, paymentId, preferredWalletId); }
function findPaymentRequestLoc_(requestId, preferredWalletId) { return requestId ? findPaymentLocByCol_(13, requestId, preferredWalletId) : null; }
function findAdditionLocByCol_(col1Based, value, preferredWalletId) {
  var order = [];
  if (preferredWalletId) order.push(String(preferredWalletId));
  getAllWalletIds_().forEach(function (w) { w = String(w); if (order.indexOf(w) === -1) order.push(w); });
  for (var i = 0; i < order.length; i++) {
    var ctx = loanAdditionsSheetForWallet_(order[i]);
    if (!ctx) continue;
    var rn = findRowByCol_(ctx.sheet, col1Based, value);
    if (rn !== -1) return { walletId: ctx.walletId, wallet: ctx.wallet, sheet: ctx.sheet, rowIndex: rn };
  }
  return null;
}
function findAdditionLoc_(additionId, preferredWalletId) { return findAdditionLocByCol_(1, additionId, preferredWalletId); }
function findAdditionRequestLoc_(requestId, preferredWalletId) { return requestId ? findAdditionLocByCol_(13, requestId, preferredWalletId) : null; }

// ---------------- SHEET READ / WRITE HELPERS ----------------

function loanFromRow_(row, rowIndex, walletId) {
  return {
    _row: rowIndex || -1,
    id: String(row[0] || ""), user: row[1] || "", typeStr: String(row[2] || "").toUpperCase(),
    personId: row[3] || "", personName: row[4] || "", phone: row[5] || "",
    amount: safeAmountNumber_(row[6]), currency: row[7] || "", loanDate: normDateStr_(row[8]),
    walletId: row[9] || walletId || "", account: row[10] || "",
    dueDate: normDateStr_(row[11]), reminderDate: normDateStr_(row[12]), note: row[13] || "",
    totalRepaid: safeAmountNumber_(row[14]), remainingAmount: safeAmountNumber_(row[15]),
    status: String(row[16] || "").toUpperCase(), createdBy: row[17] || "",
    createdAt: row[18] || "", updatedAt: row[19] || "", requestId: row[20] || "",
  };
}

function loansCacheKey_() { return "all_" + dataEpoch_("loans"); }
function bumpLoanCaches_() { bumpDataEpoch_("loans"); }

function readLoansRaw_() {
  var cached = cacheGet_("loans", loansCacheKey_());
  if (cached !== undefined) return cached;
  var out = [];
  getAllWalletIds_().forEach(function (walletId) {
    var ctx = loansSheetForWallet_(walletId);
    if (!ctx) return;
    var sheet = ctx.sheet;
    if (sheet.getLastRow() < 2) return;
    var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, LOAN_HEADERS.length).getValues();
    for (var i = 0; i < data.length; i++) {
      if (!data[i][0]) continue;
      var l = loanFromRow_(data[i], i + 2);
      if (!l.walletId) l.walletId = ctx.walletId;
      l._walletId = ctx.walletId;
      out.push(l);
    }
  });
  cachePut_("loans", loansCacheKey_(), out);
  return out;
}

function getLoanById_(loanId) {
  var raw = readLoansRaw_();
  for (var i = 0; i < raw.length; i++) {
    if (String(raw[i].id) === String(loanId)) return raw[i];
  }
  return null;
}

function readPaymentsForLoan_(loanId) {
  var out = [];
  getAllWalletIds_().forEach(function (walletId) {
    var ctx = loanPaymentsSheetForWallet_(walletId);
    if (!ctx) return;
    var sheet = ctx.sheet;
    if (sheet.getLastRow() < 2) return;
    var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, LOAN_PAYMENT_HEADERS.length).getValues();
    for (var i = 0; i < data.length; i++) {
      if (String(data[i][1] || "") !== String(loanId)) continue;
      out.push({
        _row: i + 2, _walletId: ctx.walletId,
        id: String(data[i][0] || ""), loanId: String(data[i][1] || ""), user: data[i][2] || "",
        type: String(data[i][3] || "").toUpperCase(), amount: safeAmountNumber_(data[i][4]),
        currency: data[i][5] || "", walletId: data[i][6] || ctx.walletId, account: data[i][7] || "",
        paymentDate: data[i][8] || "", note: data[i][9] || "",
        createdBy: data[i][10] || "", createdAt: data[i][11] || "", requestId: data[i][12] || "",
      });
    }
  });
  out.sort(function (a, b) { return String(a.paymentDate).localeCompare(String(b.paymentDate)); });
  return out;
}

// ---------------- ADDITIONS (extra money on an EXISTING loan) ----------------
//
// Every addition keeps its own ledger row so the original amount, every extra
// amount and every repayment can be shown and audited separately. Money
// movement mirrors the ORIGINAL loan: GIVEN -> "Loan Out", TAKEN -> "Loan In".
// Derived columns (RemainingAmount / Status) are recomputed as:
//     totalLoan    = originalAmount + SUM(valid additions)
//     remaining    = totalLoan - SUM(repayments)   (raw, not clamped)

function additionFromRow_(row, rowIndex) {
  return {
    _row: rowIndex || -1,
    id: String(row[0] || ""), loanId: String(row[1] || ""), user: row[2] || "",
    amount: safeAmountNumber_(row[3]), currency: row[4] || "", date: normDateStr_(row[5]),
    walletId: row[6] || "", account: row[7] || "", note: row[8] || "",
    createdBy: row[9] || "", createdAt: row[10] || "", updatedAt: row[11] || "", requestId: row[12] || "",
    personId: row[13] || "",
  };
}

function readAllAdditions_() {
  var cached = cacheGet_("loans", "additions_" + loansCacheKey_());
  if (cached !== undefined) return cached;
  var out = [];
  getAllWalletIds_().forEach(function (walletId) {
    var ctx = loanAdditionsSheetForWallet_(walletId);
    if (!ctx) return;
    var sheet = ctx.sheet;
    if (sheet.getLastRow() < 2) return;
    var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, LOAN_ADDITION_HEADERS.length).getValues();
    for (var i = 0; i < data.length; i++) {
      if (!data[i][0]) continue;
      var a = additionFromRow_(data[i], i + 2);
      if (!a.walletId) a.walletId = ctx.walletId;
      a._walletId = ctx.walletId;
      out.push(a);
    }
  });
  cachePut_("loans", "additions_" + loansCacheKey_(), out);
  return out;
}

function readAdditionsForLoan_(loanId) {
  var all = readAllAdditions_();
  return all
    .filter(function (a) { return String(a.loanId) === String(loanId); })
    .sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); });
}

function additionCentsForLoan_(loanId) {
  var sumCents = 0;
  readAdditionsForLoan_(loanId).forEach(function (a) { sumCents += centsOf_(a.amount); });
  return sumCents;
}

function additionSumForLoan_(loanId) {
  return amountOf_(additionCentsForLoan_(loanId));
}

function additionSumMap_() {
  // Cents internally so the per-loan totals stay exact; exposed as decimals.
  var map = {};
  readAllAdditions_().forEach(function (a) {
    var key = String(a.loanId);
    map[key] = (map[key] || 0) + centsOf_(a.amount);
  });
  var out = {};
  for (var k in map) {
    if (Object.prototype.hasOwnProperty.call(map, k)) out[k] = amountOf_(map[k]);
  }
  return out;
}

// Same cent-exact shape as additionSumMap_(): accumulate in cents, expose as
// decimals. Summing raw .amount values in floating point made a long ledger's
// total depend on summation order.
function repaymentSumMap_() {
  var map = {};
  readAllPayments_().forEach(function (p) {
    var key = String(p.loanId);
    map[key] = (map[key] || 0) + centsOf_(p.amount);
  });
  var out = {};
  for (var k in map) {
    if (Object.prototype.hasOwnProperty.call(map, k)) out[k] = amountOf_(map[k]);
  }
  return out;
}

function additionToClient_(a) {
  var wallet = a.walletId ? getWalletById_(a.walletId) : null;
  return {
    id: a.id, loanId: a.loanId, amount: a.amount, currency: a.currency,
    date: a.date, walletId: a.walletId, walletName: wallet ? wallet.WalletName : "",
    account: a.account, note: a.note || "", createdAt: a.createdAt, updatedAt: a.updatedAt,
    personId: a.personId || "",
  };
}

function recalcLoan_(loanId, locOrSheet, walletId) {
  var loc = (locOrSheet && locOrSheet.sheet && locOrSheet.rowIndex && locOrSheet.walletId)
    ? locOrSheet : findLoanLoc_(loanId, walletId);
  if (!loc) return null;
  var sheet = loc.sheet, rowIdx = loc.rowIndex;
  var row = sheet.getRange(rowIdx, 1, 1, LOAN_HEADERS.length).getValues()[0];
  var loan = loanFromRow_(row, rowIdx);
  if (loan.status === "CANCELLED") return loan;

  var st = getLoanFinancialState_(loan);
  sheet.getRange(rowIdx, 15, 1, 3).setValues([[st.totalRepaid, st.remainingAmount, st.status]]);
  sheet.getRange(rowIdx, 20, 1, 1).setValue(nowStr());
  bumpLoanCaches_();
  return loanFromRow_(sheet.getRange(rowIdx, 1, 1, LOAN_HEADERS.length).getValues()[0], rowIdx);
}

// ---------------- CLIENT SHAPES ----------------

function loanToClient_(loan, opts) {
  var wallet = loan.walletId ? getWalletById_(loan.walletId) : null;
  opts = opts || {};
  var st = opts.financialState;
  if (!st) {
    var addVal = opts.additionalAmount !== undefined && opts.additionalAmount !== null
      ? opts.additionalAmount : additionSumForLoan_(loan.id);
    st = getLoanFinancialState_(loan, addVal, opts.repaidAmount);
  }
  return {
    id: loan.id, personId: loan.personId || "", personName: loan.personName, phone: loan.phone,
    type: String(loan.typeStr).toLowerCase(), amount: loan.amount,
    originalAmount: st.originalAmount, additionalAmount: st.additionalAmount,
    totalAmount: st.totalLoanAmount,
    repaid: st.totalRepaid, totalRepaid: st.totalRepaid,
    remaining: st.remainingAmount, remainingAmount: st.remainingAmount,
    currency: loan.currency, walletId: loan.walletId, walletName: wallet ? wallet.WalletName : "",
    account: loan.account, loanDate: loan.loanDate, dueDate: loan.dueDate || "",
    reminderDate: loan.reminderDate || "", note: loan.note || "",
    status: String(st.status).toLowerCase(),
    createdBy: loan.createdBy, createdAt: loan.createdAt, updatedAt: loan.updatedAt,
  };
}

function paymentToClient_(p) {
  var wallet = p.walletId ? getWalletById_(p.walletId) : null;
  return {
    id: p.id, loanId: p.loanId, type: String(p.type).toLowerCase(),
    amount: p.amount, currency: p.currency, walletId: p.walletId,
    walletName: wallet ? wallet.WalletName : "", account: p.account,
    paymentDate: p.paymentDate, date: p.paymentDate, note: p.note || "", createdAt: p.createdAt,
  };
}

// ---------------- WALLET EFFECT ROWS ----------------

function effectTxnObj_(wallet, effectType, amount, date, account, personName, rowId, user) {
  return {
    ID: rowId, Date: date, Type: effectType, Currency: wallet.Currency, Account: account,
    SourceCategory: "Loan", WhereVendor: personName,
    Description: loanEffectDescription_(effectType), Amount: amount, Note: "", User: user,
    WalletID: wallet.WalletID, WalletName: wallet.WalletName,
  };
}

function writeLoanEffectRow_(wallet, effectType, amount, date, account, personName, rowId, user) {
  var resolved = resolveWalletSheet_(wallet.WalletID);
  if (!resolved) throw new Error("wallet sheet not found");
  resolved.sheet.appendRow([rowId, date, effectType, wallet.Currency, account, "Loan",
    loanSafeText_(personName), loanEffectDescription_(effectType), amount, "", user, new Date()]);
  cacheRemove_("txns", "txns_" + wallet.WalletID);
}

function deleteEffectRow_(walletId, effectRowId) {
  var resolved = resolveWalletSheet_(walletId);
  if (!resolved) return false;
  var rn = findTxnRow_(resolved.sheet, effectRowId);
  if (rn === -1) return false;
  resolved.sheet.deleteRow(rn);
  cacheRemove_("txns", "txns_" + walletId);
  return true;
}

function loadEffectRowSnapshot_(walletId, effectRowId) {
  var resolved = resolveWalletSheet_(walletId);
  if (!resolved) return null;
  var rn = findTxnRow_(resolved.sheet, effectRowId);
  if (rn === -1) return null;
  return { resolved: resolved, rowNum: rn, row: resolved.sheet.getRange(rn, 1, 1, TRANSACTION_HEADERS.length).getValues()[0] };
}

function restoreEffectRowSnapshot_(snap) {
  if (!snap) return;
  var sheet = snap.resolved.sheet;
  // The wallet sheet always has the header block at the top, so reuse the
  // original row index whenever possible, else re-append at the end.
  var targetRow = snap.rowNum;
  var lastRow = sheet.getLastRow();
  if (targetRow <= lastRow && sheet.getRange(targetRow, 1).getValue() === "") {
    sheet.getRange(targetRow, 1, 1, TRANSACTION_HEADERS.length).setValues([snap.row]);
  } else {
    sheet.appendRow(snap.row);
  }
}

// ---------------- API: GET ----------------

function getLoans(username, type, opts) {
  setupDatabase();
  var permErr = requirePermission_(username, "VIEW_LOANS");
  if (permErr) return permErrWithCode_(permErr);

  opts = opts || {};
  var accessible = getUserWalletAccess_(getUserRecord_(username));
  // Loans are wallet-scoped: only loans whose wallet the user can access.
  var loans = readLoansRaw_().filter(function (l) { return accessible.indexOf(String(l.walletId)) !== -1; });

  if (type && type !== "all") {
    var wanted = String(type).toLowerCase();
    loans = loans.filter(function (l) { return String(l.typeStr).toLowerCase() === wanted; });
  }
  loans = loans.filter(function (l) { return l.status !== "CANCELLED" || opts.includeCancelled === true; });

  // One authoritative pass over the ledger: fresh repayment + addition sums so
  // every row is shown with its true financial state, never a stale column.
  var repayMap = repaymentSumMap_();
  var addMap = additionSumMap_();
  var stateMap = {};
  for (var k = 0; k < loans.length; k++) {
    stateMap[String(loans[k].id)] = getLoanFinancialState_(loans[k], addMap[String(loans[k].id)] || 0, repayMap[String(loans[k].id)] || 0);
  }

  var f = opts.filters || {};
  if (f.search) {
    var q = String(f.search).toLowerCase();
    loans = loans.filter(function (l) {
      return String(l.personName || "").toLowerCase().indexOf(q) !== -1 ||
        String(l.phone || "").toLowerCase().indexOf(q) !== -1;
    });
  }
  if (f.status && f.status !== "all") {
    loans = loans.filter(function (l) { return String(stateMap[String(l.id)].status).toLowerCase() === String(f.status).toLowerCase(); });
  }
  if (f.currency && f.currency !== "all") {
    loans = loans.filter(function (l) { return l.currency === f.currency; });
  }
  if (f.remaining === "due") loans = loans.filter(function (l) { return centsOf_(stateMap[String(l.id)].remainingAmount) > 0; });
  else if (f.remaining === "done") loans = loans.filter(function (l) { return centsOf_(stateMap[String(l.id)].remainingAmount) <= 0; });
  if (f.dateFrom) loans = loans.filter(function (l) { return String(l.loanDate || "") >= f.dateFrom; });
  if (f.dateTo) loans = loans.filter(function (l) { return String(l.loanDate || "") <= f.dateTo; });

  // Most-recently-updated first. updatedAt is a "dd-MMM-yyyy HH:mm" string, so
  // it must be parsed before comparing (lexicographic order breaks across
  // months/years). Loans with no usable timestamp fall back to loanDate order
  // and sort after dated rows so nothing ordered by recency is pushed down.
  loans.sort(function (a, b) {
    var at = parseServerTimestamp_(a.updatedAt);
    var bt = parseServerTimestamp_(b.updatedAt);
    var aOk = !isNaN(at);
    var bOk = !isNaN(bt);
    if (aOk && bOk && at !== bt) return bt - at;
    if (aOk !== bOk) return aOk ? -1 : 1;
    return String(b.loanDate || "").localeCompare(String(a.loanDate || ""));
  });

  return { status: "SUCCESS", loans: loans.map(function (l) {
    return loanToClient_(l, { financialState: stateMap[String(l.id)] });
  }) };
}

function getLoanDetails(username, loanId) {
  setupDatabase();
  var permErr = requirePermission_(username, "VIEW_LOANS");
  if (permErr) return permErrWithCode_(permErr);

  var loan = getLoanById_(loanId);
  if (!loan) return loanErr_("LOAN_NOT_FOUND", "লোন পাওয়া যায়নি!");
  if (!hasWalletAccess_(username, loan.walletId)) return loanErr_("UNAUTHORIZED_LOAN", "এই লোনে আপনার অ্যাক্সেস নেই।");

  var addRows = readAdditionsForLoan_(loanId);
  var payRows = readPaymentsForLoan_(loanId);
  // The financial state is derived from the FULL authoritative ledger, so the
  // totals here always match the list view.
  // sumAmounts_ returns CENTS, so the totals cannot depend on float order.
  var st = getLoanFinancialState_(loan,
    amountOf_(sumAmounts_(addRows.map(function (a) { return a.amount; }))),
    amountOf_(sumAmounts_(payRows.map(function (p) { return p.amount; }))));

  var client = loanToClient_(loan, { financialState: st });
  // The rows actually returned to the client are restricted to the loan's own
  // wallet — the one wallet this call authorized. Creation and editing now pin
  // an addition/repayment to it, so this is normally every row; it still keeps
  // a legacy cross-wallet row from leaking a financial record the caller may
  // have no access to the wallet of.
  client.payments = payRows.filter(function (p) { return String(p.walletId) === String(loan.walletId); }).map(paymentToClient_);
  client.additions = addRows.filter(function (a) { return String(a.walletId) === String(loan.walletId); }).map(additionToClient_);
  return { status: "SUCCESS", loan: client };
}

// ---------------- API: CREATE LOAN ----------------

function createLoan(data) {
  setupDatabase();
  if (!data || !data.user) return err_("লোনের প্রয়োজনীয় তথ্য অসম্পূর্ণ!");
  var mode = String(data.mode || data.createMode || "").toUpperCase();
  if (mode && mode !== "NEW_SEPARATE_LOAN" && mode !== "ADD_TO_EXISTING_LOAN") {
    return loanErr_("INVALID_MODE", "অজানা লোন মোড। শুধুমাত্র NEW_SEPARATE_LOAN বা ADD_TO_EXISTING_LOAN সমর্থিত।");
  }
  if (!mode) mode = "NEW_SEPARATE_LOAN"; // legacy callers that never send a mode
  var type = String(data.type || "").toUpperCase();
  if (type !== "GIVEN" && type !== "TAKEN") return loanErr_("INVALID_LOAN_TYPE", "হাওলাতের ধরন GIVEN বা TAKEN হতে হবে.");
  var permErr = authorize_(data.user, type === "GIVEN" ? "LOAN_GIVE" : "LOAN_TAKE", [data.walletId]);
  if (permErr) return permErrWithCode_(permErr);

  var personName = String(data.personName || "").trim();
  if (!personName) return loanErr_("INVALID_PERSON", "ব্যক্তির নাম লিখুন।");
  var phone = String(data.phone || "").trim();
  if (!phone) return loanErr_("PHONE_REQUIRED", "ফোন নম্বর আবশ্যক।");
  if (!isValidLoanPhone_(phone)) return loanErr_("INVALID_PHONE", "সঠিক ফোন নম্বর দিন।");

  if (!isValidAmount_(data.amount, walletCurrencyDecimals_(data.walletId))) return loanErr_("INVALID_AMOUNT", amountError_(data.amount, { decimals: walletCurrencyDecimals_(data.walletId) }));
  var amount = amountOf_(toCents_(data.amount));
  if (!isValidTransactionDate_(data.loanDate)) return loanErr_("INVALID_DATE", "সঠিক তারিখ দিন।");
  if (loanIsFutureDate_(data.loanDate)) return loanErr_("INVALID_DATE", "ভবিষ্যতের তারিখে হাওলাত রেকর্ড করা যাবে না।");

  // Stabilize the person's identity FIRST: the same name+phone always resolves
  // to the same personId (existing ids are reused), so the active-loan warning
  // and future additions share one identity.
  var allLoans = readLoansRaw_();
  var person = resolvePersonForLoanInput_(allLoans, personName, phone, data.personId);
  var personId = person.personId;

  // ---------------- MODE: ADD TO AN EXISTING LOAN ----------------
  // Creates a LoanAddition on an existing compatible loan, never another Loan.
  if (mode === "ADD_TO_EXISTING_LOAN") {
    if (!data.targetLoanId) return loanErr_("INVALID_TARGET_LOAN", "কোনো লোন নির্বাচন করা হয়নি।");
    var target = getLoanById_(data.targetLoanId);
    if (!target) return loanErr_("INVALID_TARGET_LOAN", "লোন পাওয়া যায়নি!");
    if (!hasWalletAccess_(data.user, target.walletId)) return loanErr_("UNAUTHORIZED_LOAN", "এই লোনে আপনার অ্যাক্সেস নেই.");
    if (String(target.typeStr).toUpperCase() !== type) {
      return loanErr_("INVALID_TARGET_LOAN", type === "GIVEN" ? "GIVEN লোনে শুধু GIVEN যোগ করা যাবে।" : "TAKEN লোনে শুধু TAKEN যোগ করা যাবে।");
    }
    // The money must go to the SAME person the caller is acting for — never
    // merge a different caller's identity onto an existing loan.
    if (String(personName).trim() || String(phone).trim() || String(data.personId || "").trim()) {
      if (!loanPersonIdentityMatches_(target, personName, phone, data.personId)) {
        return loanErr_("PERSON_MISMATCH", "এই লোনটি ভিন্ন ব্যক্তির — আপনার নাম/ফোন এই লোনের সাথে মেলে না।");
      }
    }
    // The addition must be authorized for BOTH the addition wallet and the
    // target loan's wallet.
    var addPerm = authorize_(data.user, type === "GIVEN" ? "LOAN_GIVE" : "LOAN_TAKE", [data.walletId, target.walletId]);
    if (addPerm) return permErrWithCode_(addPerm);
    var additionData = {
      loanId: target.id, user: data.user, amount: String(amount), date: data.loanDate,
      walletId: data.walletId, account: data.account, currency: data.currency,
      note: data.note, requestId: data.requestId || data.clientId,
      personId: personId, personName: personName, phone: phone, type: type,
    };
    return addLoanAdditionCore_(target, additionData, null);
  }

  // ---------------- MODE: NEW SEPARATE LOAN (default) ----------------

  // Optional dates are validated BEFORE the idempotency fingerprint is compared:
  // the fingerprint reads the validated dueDate/reminderDate values, so reading
  // them earlier would compare undefined and throw on every retry of a loan that
  // simply has no due date.
  var dueDate = validateOptionalLoanDate_(data.dueDate, data.loanDate, "INVALID_DUE_DATE");
  if (dueDate.error) return dueDate.error;
  var reminderDate = validateOptionalLoanDate_(data.reminderDate, data.loanDate, "INVALID_REMINDER_DATE");
  if (reminderDate.error) return reminderDate.error;

  // Idempotency FIRST: an identical retry of an already-created loan (same
  // requestId) returns the same loan before any active-loan decision.
  var requestId = String(data.requestId || data.clientId || "");
  if (requestId) {
    var dupLoc = findLoanRequestLoc_(requestId, data.walletId);
    if (dupLoc) {
      var dup = loanFromRow_(dupLoc.sheet.getRange(dupLoc.rowIndex, 1, 1, LOAN_HEADERS.length).getValues()[0], dupLoc.rowIndex);
      var same = String(dup.user) === String(data.user) && dup.typeStr === type &&
        dup.personName === loanSafeText_(personName) && sameAmount_(dup.amount, amount) &&
        String(dup.walletId) === String(data.walletId) && dup.account === data.account &&
        normDateStr_(dup.loanDate) === normDateStr_(data.loanDate) &&
        String(dup.note || "") === loanSafeText_(String(data.note || "").trim()) &&
        normDateStr_(dup.dueDate) === normDateStr_(dueDate.value) &&
        normDateStr_(dup.reminderDate) === normDateStr_(reminderDate.value);
      if (!same) return loanErr_("DUPLICATE_REQUEST", "এই request ID আগে ভিন্ন তথ্য দিয়ে ব্যবহার করা হয়েছে।");
      return {
        status: "SUCCESS", message: "হাওলাত সফলভাবে যোগ হয়েছে!",
        loan: loanToClient_(dup), duplicated: true,
        transactions: effectRowsForLoan_(data.walletId, dup.id),
      };
    }
  }

  // Backend-authoritative active-loan check. Only GENUINELY outstanding loans
  // (ledger-derived; PAID / CANCELLED / DELETED / fully-repaid loans never
  // appear) require a decision. If the person has such a loan and this request
  // does NOT carry the user's explicit "separate loan" confirmation, the
  // creation is refused so the client cannot silently bypass the warning. The
  // frontend sets separateLoanConfirmed only after the warning was shown and
  // "নতুন আলাদা লোন তৈরি করুন" was chosen — that confirmed path is allowed.
  var outstandingCheck = personOutstandingLoans_(data.user, allLoans, personId, personName, phone);
  if (outstandingCheck && outstandingCheck.status === "ERROR") return outstandingCheck;
  if (outstandingCheck.loans.length > 0 && !data.separateLoanConfirmed) {
    return {
      status: "ERROR",
      code: "ACTIVE_LOAN_DECISION_REQUIRED",
      message: "সক্রিয় হাওলাত পাওয়া গেছে — আলাদা নাকি সক্রিয় লোনে যোগ করবেন, সিদ্ধান্ত নিন।",
      loans: outstandingCheck.loans,
      personId: personId,
    };
  }

  var wc = loanWalletCurrency_(data.user, data.walletId, data.account, null);
  if (wc.error) return wc.error;
  // Currency is NEVER client-supplied: derive from the wallet, reject disagreement.
  if (data.currency && data.currency !== wc.wallet.Currency) {
    return loanErr_("CURRENCY_MISMATCH", "কারেন্সি স্বয়ংক্রিয়ভাবে Wallet থেকে নেওয়া হয় — পাঠানো কারেন্সি Wallet কারেন্সির সাথে মেলে না।");
  }

  if (type === "GIVEN") {
    var balErr = requireSufficientBalance_(data.walletId, data.account, amount, null);
    if (balErr) return loanErr_("INSUFFICIENT_BALANCE", balErr.message);
  }

  var loanId = Utilities.getUuid();
  var effectRowId = "L_" + loanId;
  var ts = nowStr();
  var note = String(data.note || "").trim();
  var effectType = type === "GIVEN" ? "Loan Out" : "Loan In";

  // 1) Wallet money moves first.
  try {
    writeLoanEffectRow_(wc.wallet, effectType, amount, normDateStr_(data.loanDate), data.account, personName, effectRowId, data.user);
  } catch (e) {
    logAudit(data.user, "Loan create FAILED (wallet effect)", loanId, String(e));
    return loanErr_("DATA_CONFLICT", "হাওলাত তৈরি ব্যর্থ হয়েছে। কোনো পরিবর্তন হয়নি।");
  }
  // 2) Loan ledger row (stores the resolved stable personId) in the owning wallet spreadsheet.
  try {
    var loansCtx = loansSheetForWallet_(data.walletId);
    if (!loansCtx) throw new Error('loan wallet sheet missing');
    loansCtx.sheet.appendRow([loanId, data.user, type, personId, loanSafeText_(personName), loanSafeText_(phone), amount,
      wc.wallet.Currency, normDateStr_(data.loanDate), data.walletId, data.account,
      dueDate.value || "", reminderDate.value || "", loanSafeText_(note), 0, amount, "ACTIVE", data.user, ts, ts, requestId]);
  } catch (e2) {
    // 3) Compensation: remove the wallet effect so nothing half-applies.
    var rollbackEff = true;
    var rollbackEffMsg = null;
    try { deleteEffectRow_(data.walletId, effectRowId); } catch (e3) { rollbackEff = false; rollbackEffMsg = String(e3); }
    logAudit(data.user, "Loan create FAILED" + (rollbackEff ? " — rolled back" : " — ROLLBACK ALSO FAILED — wallet effect left in place"), loanId, String(e2) + (rollbackEff ? "" : " (rollback failed: " + rollbackEffMsg + ")"));
    if (!rollbackEff) {
      invalidateLedgersAfterPartialWrite_([data.walletId]);
      return loanErr_("INCONSISTENT_STATE", "হওলাত তৈরি ব্যর্থ হয়েছে এবং পূর্বাবস্থায় ফেরত নেওয়াও যায়নি — Wallet ব্যালেন্সে অসম্পূর্ণতা থাকতে পারে। আবার চেষ্টা করবেন না; অনুগ্রহ করে Admin দিয়ে যাচাই করান। (কারণ: " + rollbackEffMsg + ")");
    }
    return loanErr_("DATA_CONFLICT", "হওলাত তৈরি ব্যর্থ হয়েছে এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে। আবার চেষ্টা করুন।");
  }
  bumpLoanCaches_();

  logAudit(data.user, "Loan created", loanId, type + " " + amount + " " + wc.wallet.Currency + " (" + effectType + ")");
  var created = recalcLoan_(loanId, null, data.walletId);
  return {
    status: "SUCCESS", message: "হাওলাত সফলভাবে যোগ হয়েছে!",
    loan: loanToClient_(created),
    transactions: [effectTxnObj_(wc.wallet, effectType, amount, normDateStr_(data.loanDate), data.account, personName, effectRowId, data.user)],
  };
}

function effectRowsForLoan_(walletId, loanId) {
  var resolved = resolveWalletSheet_(walletId);
  if (!resolved) return [];
  var rn = findTxnRow_(resolved.sheet, "L_" + loanId);
  if (rn === -1) return [];
  var vals = resolved.sheet.getRange(rn, 1, 1, TRANSACTION_HEADERS.length).getValues()[0];
  var row = rowValsToObj_(vals);
  return [txnResultObj_(row.ID, row.Date, row.Type, row.Currency, row.Account, row.SourceCategory,
    row.WhereVendor, row.Description, row.Amount, row.Note, row.User, walletId, resolved.wallet.WalletName)];
}

// ---------------- API: UPDATE LOAN ----------------

function updateLoan(data, adminUsername) {
  setupDatabase();
  var permErr = requirePermission_(adminUsername, "MANAGE_LOANS");
  if (permErr) return permErrWithCode_(permErr);

  if (!data || !data.id) return loanErr_("LOAN_NOT_FOUND", "লোন পাওয়া যায়নি!");
  var loanLoc = findLoanLoc_(data.id, data.walletId);
  if (!loanLoc) return loanErr_("LOAN_NOT_FOUND", "লোন পাওয়া যায়নি!");
  var sheet = loanLoc.sheet;
  var rowIdx = loanLoc.rowIndex;
  var loan = loanFromRow_(sheet.getRange(rowIdx, 1, 1, LOAN_HEADERS.length).getValues()[0], rowIdx);
  if (!hasWalletAccess_(adminUsername, loan.walletId)) return loanErr_("UNAUTHORIZED_LOAN", "এই লোনে আপনার অ্যাক্সেস নেই.");
  // A5: Archived wallet = read-only, including moving the loan OUT of it
  // (loanWalletCurrency_ below only guards the destination wallet).
  var loanActiveErr = requireActiveWallet_(loan.walletId);
  if (loanActiveErr) return loanErr_(loanActiveErr.code, loanActiveErr.message);
  if (loan.status === "CANCELLED") return loanErr_("DATA_CONFLICT", "বাতিল (CANCELLED) লোন এডিট করা যাবে না।");

  var updated = {
    personId: data.personId || loan.personId,
    personName: data.personName !== undefined && data.personName !== null && String(data.personName).trim() ? String(data.personName).trim() : loan.personName,
    phone: data.phone !== undefined && data.phone !== null && String(data.phone).trim() ? String(data.phone).trim() : loan.phone,
    // Canonical cents when the submitted amount is valid; an invalid value is
    // passed through untouched so the check below can report exactly what was
    // wrong with it instead of "0".
    amount: data.amount !== undefined && data.amount !== null && data.amount !== ""
      ? (isValidAmount_(data.amount, walletCurrencyDecimals_(data.walletId ? String(data.walletId) : loan.walletId)) ? amountOf_(toCents_(data.amount)) : data.amount)
      : loan.amount,
    loanDate: data.loanDate ? data.loanDate : loan.loanDate,
    walletId: data.walletId ? String(data.walletId) : loan.walletId,
    account: data.account ? String(data.account) : loan.account,
    dueDate: data.dueDate !== undefined ? data.dueDate : loan.dueDate,
    reminderDate: data.reminderDate !== undefined ? data.reminderDate : loan.reminderDate,
    note: data.note !== undefined ? String(data.note).trim() : loan.note,
  };

  if (!String(updated.personName).trim()) return loanErr_("INVALID_PERSON", "ব্যক্তির নাম লিখুন।");
  if (!String(updated.phone).trim()) return loanErr_("PHONE_REQUIRED", "ফোন নম্বর আবশ্যক।");
  if (!isValidLoanPhone_(updated.phone)) return loanErr_("INVALID_PHONE", "সঠিক ফোন নম্বর দিন।");
  var stUp = getLoanFinancialState_(loan);
  var addSum = stUp.additionalAmount;
  if (!isValidAmount_(updated.amount, walletCurrencyDecimals_(updated.walletId))) return loanErr_("INVALID_AMOUNT", amountError_(updated.amount, { decimals: walletCurrencyDecimals_(updated.walletId) }));
  // Compared in exact minor units (not with a 0.005 float tolerance) so a new total
  // that is even one cent below what was already repaid is always refused.
  if (toCents_(updated.amount) + centsOf_(addSum) < centsOf_(stUp.totalRepaid)) {
    return loanErr_("CANNOT_REDUCE_LOAN_BELOW_REPAID_AMOUNT", "নতুন পরিমাণ ইতিমধ্যে ফেরত হওয়া টাকার কম হতে পারবে না।");
  }
  if (!isValidTransactionDate_(updated.loanDate)) return loanErr_("INVALID_DATE", "সঠিক তারিখ দিন।");
  if (loanIsFutureDate_(updated.loanDate)) return loanErr_("INVALID_DATE", "ভবিষ্যতের তারিখে হাওলাত রেকর্ড করা যাবে না।");
  // Moving the loan date must not strand existing repayments/additions
  // before it.
  var newLoanDate = normDateStr_(updated.loanDate);
  var strandedPay = readPaymentsForLoan_(loan.id).some(function (x) { return normDateStr_(x.paymentDate) < newLoanDate; });
  var strandedAdd = readAdditionsForLoan_(loan.id).some(function (x) { return normDateStr_(x.date) < newLoanDate; });
  if (strandedPay || strandedAdd) return loanErr_("INVALID_DATE", "হাওলাতের তারিখ বিদ্যমান ফেরত/যোগের তারিখের পরে নেওয়া যাবে না।");
  var dueDate = validateOptionalLoanDate_(updated.dueDate, updated.loanDate, "INVALID_DUE_DATE");
  if (dueDate.error) return dueDate.error;
  var reminderDate = validateOptionalLoanDate_(updated.reminderDate, updated.loanDate, "INVALID_REMINDER_DATE");
  if (reminderDate.error) return reminderDate.error;

  // A loan's established currency NEVER changes, regardless of how much has
  // been repaid (repayment status alone must not unlock a currency swap).
  // Any wallet/account change must still match the loan's original currency.
  var wc = loanWalletCurrency_(adminUsername, updated.walletId, updated.account, loan.currency, loan.account);
  if (wc.error) return wc.error;

  var effectRowId = "L_" + loan.id;
  var snap = loadEffectRowSnapshot_(loan.walletId, effectRowId);
  var walletsChanged = String(updated.walletId) !== String(loan.walletId);

  // Refuse a wallet move the moment the loan has any financial history, BEFORE
  // any balance check or sheet write, so a rejected request can never leave the
  // old and new wallet disagreeing about the loan.
  if (walletsChanged) {
    var walletLockedMsg = loanWalletLockReason_(loan);
    if (walletLockedMsg) return loanErr_("LOAN_WALLET_CHANGE_NOT_ALLOWED", walletLockedMsg);
  }

  // A missing wallet-effect row means ledger and wallet already disagree;
  // editing on top of that would cement the divergence. Refuse loudly.
  if (!snap) return loanErr_("EFFECT_ROW_MISSING", "Wallet লেনদেনের রেকর্ড পাওয়া যায়নি — Admin দিয়ে যাচাই করান।");
  // Resulting balances on BOTH accounts must stay non-negative. This covers
  // account-change edits at the same amount (previously unchecked), amount
  // increases (GIVEN) and amount decreases (TAKEN credit removal).
  if (walletsChanged) {
    var destSigned = loan.typeStr === "GIVEN" ? -toCents_(updated.amount) : toCents_(updated.amount);
    var destBal = centsOf_(getAccountBalance_(updated.walletId, updated.account, null));
    if (destBal + destSigned < 0) return loanErr_("INSUFFICIENT_BALANCE", "নতুন Wallet অ্যাকাউন্টে পর্যাপ্ত ব্যালেন্স নেই।");
    var srcSigned = loan.typeStr === "GIVEN" ? -centsOf_(loan.amount) : centsOf_(loan.amount);
    if (centsOf_(getAccountBalance_(loan.walletId, loan.account, null)) - srcSigned < 0) {
      return loanErr_("INSUFFICIENT_BALANCE", "পুরনো Wallet অ্যাকাউন্ট থেকে অর্থ সরালে ব্যালেন্স ঋণাত্মক হয়ে যাবে।");
    }
  } else if (String(updated.account) !== String(loan.account) || toCents_(updated.amount) !== centsOf_(loan.amount)) {
    var oldSigned = loan.typeStr === "GIVEN" ? -centsOf_(loan.amount) : centsOf_(loan.amount);
    var newSigned = loan.typeStr === "GIVEN" ? -toCents_(updated.amount) : toCents_(updated.amount);
    var editBalErr = loanEditBalanceError_(loan.walletId, loan.account, oldSigned, updated.account, newSigned);
    if (editBalErr) return editBalErr;
  }

  // ---- apply wallet effect change first ----
  try {
    if (walletsChanged) {
      var resolvedNew = resolveWalletSheet_(updated.walletId);
      if (!resolvedNew) throw new Error("target wallet sheet missing");
      deleteEffectRow_(loan.walletId, effectRowId);
      writeLoanEffectRow_(resolvedNew.wallet, loan.typeStr === "GIVEN" ? "Loan Out" : "Loan In",
        updated.amount, updated.loanDate, updated.account, updated.personName, effectRowId, adminUsername);
      cacheRemove_("txns", "txns_" + loan.walletId);
    } else if (snap) {
      // in-place update of date/account/amount
      var effectType = loan.typeStr === "GIVEN" ? "Loan Out" : "Loan In";
      snap.resolved.sheet.getRange(snap.rowNum, 2, 1, 9).setValues([[
        updated.loanDate, effectType, snap.resolved.wallet.Currency, updated.account,
        "Loan", loanSafeText_(updated.personName), loanEffectDescription_(effectType), updated.amount, loanSafeText_(updated.note),
      ]]);
      cacheRemove_("txns", "txns_" + loan.walletId);
    }
  } catch (e) {
    try {
      if (walletsChanged) {
        // delete of the old row happened; re-append the snapshot to the OLD wallet
        restoreEffectRowAfterMove_(loan.walletId, snap);
      } else if (snap) {
        // in-place write failed; the row is still intact, overwrite it with the snapshot
        snap.resolved.sheet.getRange(snap.rowNum, 1, 1, TRANSACTION_HEADERS.length).setValues([snap.row]);
      }
    } catch (e2) {
      invalidateLedgersAfterPartialWrite_([loan.walletId, data.walletId]);
      return loanErr_("INCONSISTENT_STATE",
        "লোন আপডেট ব্যর্থ হয়েছে এবং Wallet ব্যালেন্স পূর্বাবস্থায় ফেরত নেওয়াও যায়নি — হিসাবে অসম্পূর্ণতা থাকতে পারে। অনুগ্রহ করে Admin দিয়ে যাচাই করান। (কারণ: " + String(e2) + ")");
    }
    logAudit(adminUsername, "Loan update FAILED - rolled back", loan.id, String(e));
    return loanErr_("DATA_CONFLICT", "লোন আপডেট ব্যর্থ হয়েছে এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে।");
  }

  // ---- then apply ledger changes ----
  var newTotal = amountOf_(toCents_(updated.amount) + centsOf_(addSum));
  var newRemaining = amountOf_(toCents_(newTotal) - centsOf_(stUp.totalRepaid));
  var newStatus = computeLoanStatus_(newTotal, stUp.totalRepaid, dueDate.value || loan.dueDate);
  var loanRowSnapshot = sheet.getRange(rowIdx, 1, 1, LOAN_HEADERS.length).getValues()[0];
  try {
    sheet.getRange(rowIdx, 5, 1, 13).setValues([[
      loanSafeText_(updated.personName), loanSafeText_(updated.phone), updated.amount, wc.wallet.Currency, normDateStr_(updated.loanDate),
      updated.walletId, updated.account, dueDate.value || "", reminderDate.value || "", loanSafeText_(updated.note),
      stUp.totalRepaid, newRemaining, newStatus,
    ]]);
    sheet.getRange(rowIdx, 20, 1, 1).setValue(nowStr());
  } catch (e) {
    try {
      sheet.getRange(rowIdx, 1, 1, LOAN_HEADERS.length).setValues([loanRowSnapshot]);
      if (walletsChanged) {
        // undo the move: drop the new wallet's row, restore the old snapshot
        deleteEffectRow_(updated.walletId, effectRowId);
        restoreEffectRowAfterMove_(loan.walletId, snap);
      } else if (snap) {
        // undo the in-place effect edit by overwriting the original row
        snap.resolved.sheet.getRange(snap.rowNum, 1, 1, TRANSACTION_HEADERS.length).setValues([snap.row]);
      }
    } catch (e2) {
      invalidateLedgersAfterPartialWrite_([loan.walletId, data.walletId]);
      return loanErr_("INCONSISTENT_STATE",
        "লোন আপডেট ব্যর্থ হয়েছে এবং Wallet ব্যালেন্স পূর্বাবস্থায় ফেরত নেওয়াও যায়নি — হিসাবে অসম্পূর্ণতা থাকতে পারে। অনুগ্রহ করে Admin দিয়ে যাচাই করান। (কারণ: " + String(e2) + ")");
    }
    logAudit(adminUsername, "Loan update FAILED - ledger rollback", loan.id, String(e));
    return loanErr_("DATA_CONFLICT", "লোন আপডেট ব্যর্থ হয়েছে এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে।");
  }
  bumpLoanCaches_();

  logAudit(adminUsername, "Loan updated", loan.id, "amount=" + updated.amount + " " + wc.wallet.Currency);
  var refreshed = recalcLoan_(loan.id, {walletId: loanLoc.walletId, sheet: sheet, rowIndex: rowIdx}, loanLoc.walletId);
  return { status: "SUCCESS", message: "হাওলাত আপডেট হয়েছে!", loan: loanToClient_(refreshed) };
}

// eslint-style defensive: image of intent for delete helpers used above
function restoreEffectRowAfterMove_(oldWalletId, snap) {
  // If the snapshot still exists in the OLD sheet it must be restored in place;
  // otherwise re-append the captured row to the old wallet sheet. The row id is
  // read verbatim from the snapshot so L_/P_/A_ effect rows all work.
  if (!snap) return;
  var resolved = resolveWalletSheet_(oldWalletId);
  if (!resolved) return;
  var rn = findTxnRow_(resolved.sheet, String(snap.row ? snap.row[0] : ""));
  if (rn === -1) resolved.sheet.appendRow(snap.row);
  cacheRemove_("txns", "txns_" + oldWalletId);
}

// ---------------- API: DELETE LOAN (SOFT / CANCELLED) ----------------

function deleteLoan(loanId, adminUsername) {
  setupDatabase();
  var permErr = requirePermission_(adminUsername, "MANAGE_LOANS");
  if (permErr) return permErrWithCode_(permErr);

  var loanLoc = findLoanLoc_(loanId);
  if (!loanLoc) return loanErr_("LOAN_NOT_FOUND", "লোন পাওয়া যায়নি!");
  var sheet = loanLoc.sheet;
  var rowIdx = loanLoc.rowIndex;
  var loan = loanFromRow_(sheet.getRange(rowIdx, 1, 1, LOAN_HEADERS.length).getValues()[0], rowIdx);
  if (!hasWalletAccess_(adminUsername, loan.walletId)) return loanErr_("UNAUTHORIZED_LOAN", "এই লোনে আপনার অ্যাক্সেস নেই।");
  // A5: cancelling writes to the loan wallet (and any payment/addition
  // effect wallets, checked below); Archived = read-only. An already-
  // CANCELLED loan stays an idempotent no-write success.
  if (loan.status !== "CANCELLED") {
    var cancelActiveErr = requireActiveWallet_(loan.walletId);
    if (cancelActiveErr) return loanErr_(cancelActiveErr.code, cancelActiveErr.message);
  }

  if (loan.status !== "CANCELLED") {
    // Reverse EVERY wallet effect this loan created — the initial Loan Out /
    // Loan In row, each repayment's Loan Repaid / Loan Payment row, and each
    // addition's effect row — so a cancelled loan never leaves cash moved in a
    // wallet with no ledger behind it. This is NOT best-effort: if any reversal
    // genuinely fails we restore what was already undone and refuse to CANCELLED
    // the loan, keeping the financial state consistent.
    var effects = [{ walletId: loan.walletId, effectRowId: "L_" + loanId }];
    var pays = readPaymentsForLoan_(loanId);
    for (var i = 0; i < pays.length; i++) {
      effects.push({ walletId: pays[i].walletId, effectRowId: "P_" + pays[i].id });
    }
    var adds = readAdditionsForLoan_(loanId);
    for (var j = 0; j < adds.length; j++) {
      effects.push({ walletId: adds[j].walletId, effectRowId: "A_" + adds[j].id });
    }

    // Snapshot EVERY effect row first and validate the whole reversal
    // before deleting anything, so a refused cancel writes nothing.
    var snapshots = [];
    for (var s = 0; s < effects.length; s++) {
      // Legacy loans may predate wallet-effect rows — no snapshot means there
      // is nothing to reverse, which is fine.
      var snap0 = loadEffectRowSnapshot_(effects[s].walletId, effects[s].effectRowId);
      if (snap0) snapshots.push({ walletId: effects[s].walletId, effectRowId: effects[s].effectRowId, snap: snap0 });
    }
    // A5: payment/addition effects may sit in a different (Archived) wallet
    // than the loan itself; every wallet the reversal writes to must be Active.
    var effectActiveErr = requireActiveWallets_(snapshots.map(function (x) { return x.walletId; }));
    if (effectActiveErr) return loanErr_(effectActiveErr.code, effectActiveErr.message);
    // A6: cancelling a TAKEN loan removes the Loan In credit (and addition
    // credits, net of repayment debits). If that money was already spent the
    // account would go negative, so validate the resulting balance of every
    // touched account exactly like the other reversals
    // (requireNonNegativeAfter_: refuse when the result is negative and
    // worse than today) BEFORE any row is deleted — no partial writes.
    var cancelDeltas = snapshots.map(function (x) {
      return {
        walletId: x.walletId,
        account: x.snap.row[4],
        deltaCents: -txnEffectCents_(x.snap.row[2], x.snap.row[8]),
      };
    });
    var cancelBalErr = requireNonNegativeAfter_(cancelDeltas);
    if (cancelBalErr) {
      return loanErr_("INSUFFICIENT_BALANCE",
        "এই হাওলাত বাতিল করলে অ্যাকাউন্টের ব্যালেন্স ঋণাত্মক হয়ে যাবে — নেওয়া টাকা ইতিমধ্যে খরচ হয়ে গেছে। আগে অ্যাকাউন্টে পর্যাপ্ত ব্যালেন্স রাখুন, তারপর বাতিল করুন। কোনো পরিবর্তন হয়নি।");
    }

    var removed = [];
    var reversalFailed = "";
    var reversalErrorMsg = "";
    for (var k = 0; k < snapshots.length; k++) {
      var ef = snapshots[k];
      try {
        deleteEffectRow_(ef.walletId, ef.effectRowId);
        removed.push(ef.snap);
      } catch (e) {
        reversalFailed = ef.effectRowId;
        reversalErrorMsg = String(e);
        break;
      }
    }
    if (reversalFailed) {
      // Rollback: put back every wallet row we already removed. A restore that
      // also fails leaves the sheet half-reversed, so we must NOT claim that
      // nothing changed — the caller is told to have an admin verify.
      var restoreFailures = [];
      for (var r = removed.length - 1; r >= 0; r--) {
        try { restoreEffectRowSnapshot_(removed[r]); } catch (e2) { restoreFailures.push(String(e2)); }
      }
      logAudit(adminUsername, "Loan cancel FAILED — wallet reversal error", loanId, reversalFailed + " :: " + reversalErrorMsg + (restoreFailures.length ? " :: restore failed: " + restoreFailures.join(" | ") : ""));
      if (restoreFailures.length) {
        invalidateLedgersAfterPartialWrite_([loan.walletId]);
        return loanErr_("INCONSISTENT_STATE",
          "হাওলাত বাতিল করা যায়নি এবং কিছু Wallet সম্পত্তি পূর্বাবস্থায় ফেরত নেওয়াও যায়নি — হিসাবে অসম্পূর্ণতা থাকতে পারে। অনুগ্রহ করে Admin দিয়ে যাচাই করান। (কারণ: " + restoreFailures.join(" | ") + ")");
      }
      return loanErr_("DATA_CONFLICT", "হাওলাত বাতিল করা যায়নি — Wallet সম্পত্তি মুছতে সমস্যা হয়েছে। কোনো পরিবর্তন হয়নি।");
    }

    sheet.getRange(rowIdx, 17, 1, 1).setValue("CANCELLED");
    sheet.getRange(rowIdx, 20, 1, 1).setValue(nowStr());
    bumpLoanCaches_();
    logAudit(adminUsername, "Loan cancelled (soft delete)", loanId, loan.amount + " " + loan.currency + " + " + pays.length + " effect rows reversed");
  }
  var cancelled = loanFromRow_(sheet.getRange(rowIdx, 1, 1, LOAN_HEADERS.length).getValues()[0], rowIdx);
  return { status: "SUCCESS", message: "হাওলাত বাতিল (CANCELLED) করা হয়েছে।", loan: loanToClient_(cancelled) };
}

// ---------------- API: ADD PAYMENT ----------------

function addLoanPayment(data) {
  setupDatabase();
  if (!data || !data.user) return err_("ফেরতের প্রয়োজনীয় তথ্য অসম্পূর্ণ!");

  if (!data.loanId) return loanErr_("LOAN_NOT_FOUND", "লোন পাওয়া যায়নি!");
  var loanLoc = findLoanLoc_(data.loanId, data.walletId);
  if (!loanLoc) return loanErr_("LOAN_NOT_FOUND", "লোন পাওয়া যায়নি!");
  var loansSheet = loanLoc.sheet;
  var loanRowIdx = loanLoc.rowIndex;
  var loan = loanFromRow_(loansSheet.getRange(loanRowIdx, 1, 1, LOAN_HEADERS.length).getValues()[0], loanRowIdx);
  // Wallet scope first, then action: repayment must be scoped to BOTH the
  // payment wallet and the loan's own wallet.
  var permErr = authorize_(data.user, "LOAN_PAYMENT", [data.walletId, loan.walletId]);
  if (permErr) return permErrWithCode_(permErr);
  // A repayment always moves money through the LOAN'S OWN wallet — never a
  // different wallet, even one with the same currency (§8/§9). The account must
  // be an active account belonging to that wallet's registry.
  if (String(data.walletId) !== String(loan.walletId)) {
    return loanErr_("REPAYMENT_WALLET_CHANGE_NOT_ALLOWED", "ফেরতের Wallet লোনের Wallet-ই হতে হবে — লোনের নিজস্ব Wallet ব্যবহার করুন।");
  }

  // ---- 1. request shape / field validation ----
  if (!isValidAmount_(data.amount, walletCurrencyDecimals_(loan.walletId))) return loanErr_("INVALID_AMOUNT", amountError_(data.amount, { decimals: walletCurrencyDecimals_(loan.walletId) }));
  var amount = amountOf_(toCents_(data.amount));
  if (amount <= 0) return loanErr_("INVALID_AMOUNT", "টাকার পরিমাণ ০-এর বেশি হতে হবে।");
  if (!isValidTransactionDate_(data.paymentDate)) return loanErr_("INVALID_DATE", "সঠিক তারিখ দিন।");
  var paymentDate = normDateStr_(data.paymentDate);
  if (paymentDate < normDateStr_(loan.loanDate)) {
    return loanErr_("INVALID_DATE", "ফেরতের তারিখ হাওলাতের তারিখের আগে হতে পারবে না।");
  }
  if (loanIsFutureDate_(paymentDate)) return loanErr_("INVALID_DATE", "ভবিষ্যতের তারিখে ফেরত রেকর্ড করা যাবে না।");

  var wc = loanWalletCurrency_(data.user, data.walletId, data.account, loan.currency);
  if (wc.error) return wc.error;
  if (data.currency && data.currency !== wc.wallet.Currency) {
    return loanErr_("CURRENCY_MISMATCH", "কারেন্সি স্বয়ংক্রিয়ভাবে Wallet থেকে নেওয়া হয় — পাঠানো কারেন্সি Wallet কারেন্সির সাথে মেলে না।");
  }

  // ---- 2. requestId duplicate / conflict handling ----
  var note = String(data.note || "").trim();
  var requestId = String(data.requestId || data.clientId || "");
  if (requestId) {
    var dupLoc = findPaymentRequestLoc_(requestId, loan.walletId);
    if (dupLoc) {
      var dupRow = dupLoc.sheet.getRange(dupLoc.rowIndex, 1, 1, LOAN_PAYMENT_HEADERS.length).getValues()[0];
      var dupPayment = paymentFromRow_(dupRow, dupLoc.rowIndex);
      var match = String(dupPayment.loanId) === String(data.loanId) && sameAmount_(dupPayment.amount, amount) &&
        String(dupPayment.walletId) === String(data.walletId) && dupPayment.account === data.account &&
        dupPayment.paymentDate === paymentDate && String(dupPayment.note || "").trim() === loanSafeText_(note);
      if (!match) return loanErr_("DUPLICATE_REQUEST", "এই request ID আগে ভিন্ন তথ্য দিয়ে ব্যবহার করা হয়েছে।");
      return { status: "SUCCESS", message: "ফেরত সফলভাবে যোগ হয়েছে!", payment: paymentToClient_(dupPayment), loan: loanToClient_(recalcLoan_(loan.id, loanLoc, loanLoc.walletId)), duplicated: true };
    }
  }

  if (loan.status === "CANCELLED") return loanErr_("DATA_CONFLICT", "বাতিল (CANCELLED) লোনে ফেরত যোগ করা যাবে না।");
  // ---- 3. authoritative financial-state decisions (after idempotency) ----
  var stPay = getLoanFinancialState_(loan);
  var remaining = stPay.remainingAmount;
  if (centsOf_(remaining) <= 0) return loanErr_("LOAN_ALREADY_PAID", "এই হাওলাত সম্পূর্ণ ফেরত হয়েছে।");
  // Both sides are cent-exact (amount comes from toCents_, remaining from
  // amountOf_ of an integer), so an epsilon is unnecessary — a real
  // overpayment is at least a full cent and is REJECTED, never silently
  // clamped down (§11: do not silently clamp the remaining).
  if (toCents_(amount) > centsOf_(remaining)) return loanErr_("REPAYMENT_EXCEEDS_LOAN", "ফেরতের পরিমাণ বাকি টাকার চেয়ে বেশি হতে পারবে না।");

  // Payment type is derived from the LOAN type — never trusted from the client.
  var payType = loan.typeStr === "GIVEN" ? "RECEIVED" : "PAID";
  var effectType = loan.typeStr === "GIVEN" ? "Loan Repaid" : "Loan Payment";
  if (loan.typeStr === "TAKEN") {
    var balErr = requireSufficientBalance_(data.walletId, data.account, amount, null);
    if (balErr) return loanErr_("INSUFFICIENT_BALANCE", balErr.message);
  }

  // ---- 4. writes ----
  var paymentId = Utilities.getUuid();
  var effectRowId = "P_" + paymentId;
  var ts = nowStr();

  try {
    var payCtx = loanPaymentsSheetForWallet_(loan.walletId);
    if (!payCtx) throw new Error('loan wallet missing');
    payCtx.sheet.appendRow([paymentId, loan.id, data.user, payType, amount, loan.currency,
      data.walletId, data.account, paymentDate, loanSafeText_(note), data.user, ts, requestId]);
  } catch (e) {
    return loanErr_("DATA_CONFLICT", "ফেরত যোগ করতে ব্যর্থ হয়েছে। কোনো পরিবর্তন হয়নি।");
  }
  try {
    writeLoanEffectRow_(wc.wallet, effectType, amount, paymentDate, data.account, loan.personName, effectRowId, data.user);
  } catch (e2) {
    // Compensation: remove the just-written payment record.
    var payRollbackErr = null;
    try {
      var pLoc = findPaymentLoc_(paymentId, loan.walletId);
      if (pLoc) pLoc.sheet.deleteRow(pLoc.rowIndex);
    } catch (e3) { payRollbackErr = String(e3); }
    bumpLoanCaches_();
    logAudit(data.user, "Loan payment FAILED - rolled back", loan.id, String(e2) + (payRollbackErr ? " (rollback failed: " + payRollbackErr + ")" : ""));
    if (payRollbackErr) {
      invalidateLedgersAfterPartialWrite_([data.walletId, loan.walletId]);
      return loanErr_("INCONSISTENT_STATE",
        "ফেরত যোগ করতে ব্যর্থ হয়েছে এবং রেকর্ড পূর্বাবস্থায় ফেরত নেওয়াও যায়নি — হিসাবে অসম্পূর্ণতা থাকতে পারে। অনুগ্রহ করে Admin দিয়ে যাচাই করান। (কারণ: " + payRollbackErr + ")");
    }
    return loanErr_("DATA_CONFLICT", "ফেরত যোগ করতে ব্যর্থ হয়েছে এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে। (কারণ: " + String(e2) + ")");
  }

  logAudit(data.user, "Loan payment", loan.id, payType + " " + amount + " " + loan.currency);
  var refreshed = recalcLoan_(loan.id, loanLoc, loan.walletId);
  var npLoc = findPaymentLoc_(paymentId, loan.walletId);
  var newPayment = paymentFromRow_(npLoc.sheet.getRange(npLoc.rowIndex, 1, 1, LOAN_PAYMENT_HEADERS.length).getValues()[0], npLoc.rowIndex);
  return {
    status: "SUCCESS", message: "ফেরত সফলভাবে যোগ হয়েছে!",
    transaction: paymentToClient_(newPayment), loan: loanToClient_(refreshed),
    transactions: [effectTxnObj_(wc.wallet, effectType, amount, paymentDate, data.account, loan.personName, effectRowId, data.user)],
  };
}

function paymentFromRow_(row, rowIndex) {
  return {
    _row: rowIndex || -1,
    id: String(row[0] || ""), loanId: String(row[1] || ""), user: row[2] || "",
    type: String(row[3] || "").toUpperCase(), amount: safeAmountNumber_(row[4]),
    currency: row[5] || "", walletId: row[6] || "", account: row[7] || "",
    paymentDate: normDateStr_(row[8]), note: row[9] || "", createdBy: row[10] || "",
    createdAt: row[11] || "", requestId: row[12] || "",
  };
}

// ---------------- API: UPDATE PAYMENT ----------------

function updateLoanPayment(data, adminUsername) {
  setupDatabase();
  var permErr = requirePermission_(adminUsername, "MANAGE_LOAN_TRANSACTIONS");
  if (permErr) return permErrWithCode_(permErr);

  if (!data || !data.id) return loanErr_("LOAN_NOT_FOUND", "পেমেন্ট পাওয়া যায়নি!");
  var payLoc = findPaymentLoc_(data.id, data.walletId);
  if (!payLoc) return loanErr_("LOAN_NOT_FOUND", "পেমেন্ট পাওয়া যায়নি!");
  var paySheet = payLoc.sheet;
  var payRowIdx = payLoc.rowIndex;
  var payment = paymentFromRow_(paySheet.getRange(payRowIdx, 1, 1, LOAN_PAYMENT_HEADERS.length).getValues()[0], payRowIdx);
  if (!hasWalletAccess_(adminUsername, payment.walletId)) return loanErr_("UNAUTHORIZED_LOAN", "এই পেমেন্টে আপনার অ্যাক্সেস নেই।");

  var loanLoc = findLoanLoc_(payment.loanId, payment.walletId);
  if (!loanLoc) return loanErr_("LOAN_NOT_FOUND", "লোন পাওয়া যায়নি!");
  var loansSheet = loanLoc.sheet;
  var loanRowIdx = loanLoc.rowIndex;
  var loan = loanFromRow_(loansSheet.getRange(loanRowIdx, 1, 1, LOAN_HEADERS.length).getValues()[0], loanRowIdx);
  if (!hasWalletAccess_(adminUsername, loan.walletId)) return loanErr_("UNAUTHORIZED_LOAN", "এই লোনে আপনার অ্যাক্সেস নেই.");
  // A5: Archived wallet (payment's or loan's) = read-only.
  var payEditActiveErr = requireActiveWallets_([payment.walletId, loan.walletId]);
  if (payEditActiveErr) return loanErr_(payEditActiveErr.code, payEditActiveErr.message);
  if (loan.status === "CANCELLED") return loanErr_("DATA_CONFLICT", "বাতিল (CANCELLED) লোনের পেমেন্ট এডিট করা যাবে না।");

  if (!isValidAmount_(data.amount, walletCurrencyDecimals_(loan.walletId))) return loanErr_("INVALID_AMOUNT", amountError_(data.amount, { decimals: walletCurrencyDecimals_(loan.walletId) }));
  var newAmount = amountOf_(toCents_(data.amount));
  var stUpPay = getLoanFinancialState_(loan);
  var otherPayments = readPaymentsForLoan_(loan.id).filter(function (p) { return p.id !== payment.id; });
  // Exact-cent sum: the other payments plus the new one must not exceed the
  // authoritative loan total.
  var otherTotalCents = sumAmounts_(otherPayments.map(function (p) { return p.amount; }));
  if (otherTotalCents + toCents_(newAmount) > centsOf_(stUpPay.totalLoanAmount)) {
    return loanErr_("REPAYMENT_EXCEEDS_LOAN", "সকল পেমেন্ট মিলিয়ে মূল লোনের পরিমাণের বেশি হতে পারবে না।");
  }

  var paymentDate = data.paymentDate ? data.paymentDate : payment.paymentDate;
  if (!isValidTransactionDate_(paymentDate)) return loanErr_("INVALID_DATE", "সঠিক তারিখ দিন।");
  if (normDateStr_(paymentDate) < normDateStr_(loan.loanDate)) {
    return loanErr_("INVALID_DATE", "ফেরতের তারিখ হাওলাতের তারিখের আগে হতে পারবে না।");
  }
  if (loanIsFutureDate_(paymentDate)) return loanErr_("INVALID_DATE", "ভবিষ্যতের তারিখে ফেরত রেকর্ড করা যাবে না।");
  var walletId = data.walletId ? String(data.walletId) : payment.walletId;
  var account = data.account ? String(data.account) : payment.account;
  // The repayment wallet is LOCKED to the wallet it was recorded in (which new
  // repayments always set to the loan's own wallet). Moving a repayment onto a
  // different wallet is forbidden (§10) — only the Account may change.
  if (String(walletId) !== String(payment.walletId)) {
    return loanErr_("REPAYMENT_WALLET_CHANGE_NOT_ALLOWED", "ফেরতের Wallet পরিবর্তন করা যাবে না — অর্থ লোনের Wallet-এ লক করা আছে।");
  }
  walletId = payment.walletId;
  var wc = loanWalletCurrency_(adminUsername, walletId, account, loan.currency, payment.account);
  if (wc.error) return wc.error;
  if (data.currency && data.currency !== wc.wallet.Currency) {
    return loanErr_("CURRENCY_MISMATCH", "কারেন্সি স্বয়ংক্রিয়ভাবে Wallet থেকে নেওয়া হয় — পাঠানো কারেন্সি Wallet কারেন্সির সাথে মেলে না।");
  }

  var effectType = loan.typeStr === "GIVEN" ? "Loan Repaid" : "Loan Payment";
  var effectRowId = "P_" + payment.id;
  // The repayment wallet is locked to payment.walletId above, so a wallet move
  // is currently impossible and every `walletsChanged` branch below is
  // unreachable. They are kept deliberately: if that lock is ever relaxed, the
  // move + restore-on-failure logic is already written and reviewed.
  var walletsChanged = false;

  var snap = loadEffectRowSnapshot_(payment.walletId, effectRowId);
  if (!snap) return loanErr_("EFFECT_ROW_MISSING", "Wallet লেনদেনের রেকর্ড পাওয়া যায়নি — Admin দিয়ে যাচাই করান।");
  // Resulting balances must stay non-negative: TAKEN repayment debits the
  // destination account; GIVEN repayment credits it, so moving/shrinking it
  // must not overdraw the old account. Account-change at same amount included.
  if (String(account) !== String(payment.account) || toCents_(newAmount) !== centsOf_(payment.amount)) {
    var oldSignedP = loan.typeStr === "TAKEN" ? -centsOf_(payment.amount) : centsOf_(payment.amount);
    var newSignedP = loan.typeStr === "TAKEN" ? -toCents_(newAmount) : toCents_(newAmount);
    var editBalErrP = loanEditBalanceError_(walletId, payment.account, oldSignedP, account, newSignedP);
    if (editBalErrP) return editBalErrP;
  }
  try {
    if (walletsChanged) {
      deleteEffectRow_(payment.walletId, effectRowId);
      var resolvedNew = resolveWalletSheet_(walletId);
      if (!resolvedNew) throw new Error("target wallet sheet missing");
      writeLoanEffectRow_(resolvedNew.wallet, effectType, newAmount, paymentDate, account, loan.personName, effectRowId, adminUsername);
    } else if (snap) {
      snap.resolved.sheet.getRange(snap.rowNum, 2, 1, 9).setValues([[
        paymentDate, effectType, snap.resolved.wallet.Currency, account, "Loan",
        loanSafeText_(loan.personName), loanEffectDescription_(effectType), newAmount, loanSafeText_(data.note !== undefined ? String(data.note).trim() : payment.note),
      ]]);
    }
  } catch (e) {
    try {
      if (walletsChanged) {
        // delete of the old row happened; re-append the snapshot to the OLD wallet
        restoreEffectRowAfterMove_(payment.walletId, snap);
      } else if (snap) {
        // in-place write failed; the row is still intact, overwrite it with the snapshot
        snap.resolved.sheet.getRange(snap.rowNum, 1, 1, TRANSACTION_HEADERS.length).setValues([snap.row]);
      }
    } catch (e2) {
      invalidateLedgersAfterPartialWrite_([payment.walletId, loan.walletId]);
      return loanErr_("INCONSISTENT_STATE",
        "পেমেন্ট আপডেট ব্যর্থ হয়েছে এবং Wallet ব্যালেন্স পূর্বাবস্থায় ফেরত নেওয়াও যায়নি — হিসাবে অসম্পূর্ণতা থাকতে পারে। অনুগ্রহ করে Admin দিয়ে যাচাই করান। (কারণ: " + String(e2) + ")");
    }
    logAudit(adminUsername, "Loan payment update FAILED — rolled back", payment.id, String(e));
    return loanErr_("DATA_CONFLICT", "পেমেন্ট আপডেট ব্যর্থ হয়েছে এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে।");
  }

  var payRowSnapshot = paySheet.getRange(payRowIdx, 1, 1, LOAN_PAYMENT_HEADERS.length).getValues()[0];
  try {
    paySheet.getRange(payRowIdx, 5, 1, 4).setValues([[newAmount, loan.currency, walletId, account]]);
    paySheet.getRange(payRowIdx, 9, 1, 1).setValue(normDateStr_(paymentDate));
    paySheet.getRange(payRowIdx, 10, 1, 1).setValue(loanSafeText_(data.note !== undefined ? String(data.note).trim() : payment.note));
  } catch (e2) {
    var payLedgRollbackErr = null;
    try {
      paySheet.getRange(payRowIdx, 1, 1, LOAN_PAYMENT_HEADERS.length).setValues([payRowSnapshot]);
      if (snap) {
        if (walletsChanged) {
          // undo the move: drop the new wallet's row, restore the old snapshot
          deleteEffectRow_(walletId, effectRowId);
          restoreEffectRowAfterMove_(payment.walletId, snap);
        } else {
          // undo the in-place effect edit by overwriting the original row
          snap.resolved.sheet.getRange(snap.rowNum, 1, 1, TRANSACTION_HEADERS.length).setValues([snap.row]);
        }
      }
    } catch (e3) { payLedgRollbackErr = String(e3); }
    if (payLedgRollbackErr) {
      invalidateLedgersAfterPartialWrite_([payment.walletId, loan.walletId]);
      return loanErr_("INCONSISTENT_STATE",
        "পেমেন্ট আপডেট ব্যর্থ হয়েছে এবং পূর্বাবস্থায় ফেরত নেওয়াও যায়নি — হিসাবে অসম্পূর্ণতা থাকতে পারে। অনুগ্রহ করে Admin দিয়ে যাচাই করান। (কারণ: " + payLedgRollbackErr + ")");
    }
    return loanErr_("DATA_CONFLICT", "পেমেন্ট আপডেট ব্যর্থ হয়েছে এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে।");
  }
  bumpLoanCaches_();

  logAudit(adminUsername, "Loan payment updated", payment.loanId, payment.id + " amount=" + newAmount);
  var refreshed = recalcLoan_(loan.id, loanLoc, loan.walletId);
  var updatedPayment = paymentFromRow_(paySheet.getRange(payRowIdx, 1, 1, LOAN_PAYMENT_HEADERS.length).getValues()[0], payRowIdx);
  return { status: "SUCCESS", message: "ফেরত আপডেট হয়েছে!", payment: paymentToClient_(updatedPayment), loan: loanToClient_(refreshed) };
}

// ---------------- API: DELETE PAYMENT ----------------

function deleteLoanPayment(paymentId, adminUsername) {
  setupDatabase();
  var permErr = requirePermission_(adminUsername, "MANAGE_LOAN_TRANSACTIONS");
  if (permErr) return permErrWithCode_(permErr);

  var payLoc = findPaymentLoc_(paymentId);
  if (!payLoc) return loanErr_("LOAN_NOT_FOUND", "পেমেন্ট পাওয়া যায়নি!");
  var paySheet = payLoc.sheet;
  var payRowIdx = payLoc.rowIndex;
  var payment = paymentFromRow_(paySheet.getRange(payRowIdx, 1, 1, LOAN_PAYMENT_HEADERS.length).getValues()[0], payRowIdx);
  if (!hasWalletAccess_(adminUsername, payment.walletId)) return loanErr_("UNAUTHORIZED_LOAN", "এই পেমেন্টে আপনার অ্যাক্সেস নেই।");

  var loanLoc = findLoanLoc_(payment.loanId, payment.walletId);
  if (!loanLoc) return loanErr_("LOAN_NOT_FOUND", "লোন পাওয়া যায়নি!");
  var loansSheet = loanLoc.sheet;
  var loanRowIdx = loanLoc.rowIndex;
  var loan = loanFromRow_(loansSheet.getRange(loanRowIdx, 1, 1, LOAN_HEADERS.length).getValues()[0], loanRowIdx);
  if (!hasWalletAccess_(adminUsername, loan.walletId)) return loanErr_("UNAUTHORIZED_LOAN", "এই লোনে আপনার অ্যাক্সেস নেই.");
  // A5: Archived wallet (payment's or loan's) = read-only.
  var payDelActiveErr = requireActiveWallets_([payment.walletId, loan.walletId]);
  if (payDelActiveErr) return loanErr_(payDelActiveErr.code, payDelActiveErr.message);
  if (loan.status === "CANCELLED") return loanErr_("DATA_CONFLICT", "বাতিল (CANCELLED) লোনের পেমেন্ট মুছে ফেলা যাবে না।");

  if (loan.typeStr === "GIVEN" && centsOf_(getAccountBalance_(payment.walletId, payment.account, null)) - centsOf_(payment.amount) < 0) {
    return loanErr_("INSUFFICIENT_BALANCE", "এই ফেরত মুছলে Wallet অ্যাকাউন্টের ব্যালেন্স ঋণাত্মক হয়ে যাবে।");
  }
  // Reverse the wallet effect FIRST (deleting money movement back out).
  var effectRowId = "P_" + payment.id;
  var snap = loadEffectRowSnapshot_(payment.walletId, effectRowId);
  try {
    deleteEffectRow_(payment.walletId, effectRowId);
  } catch (e) {
    return loanErr_("DATA_CONFLICT", "পেমেন্ট মুছতে ব্যর্থ হয়েছে। কোনো পরিবর্তন হয়নি।");
  }
  try {
    paySheet.deleteRow(payRowIdx);
  } catch (e2) {
    var restoreErr = null;
    try { restoreEffectRowSnapshot_(snap); } catch (e3) { restoreErr = String(e3); }
    logAudit(adminUsername, "Loan payment delete FAILED - rolled back", payment.id, String(e2) + (restoreErr ? " (restore failed: " + restoreErr + ")" : ""));
    if (restoreErr) {
      invalidateLedgersAfterPartialWrite_([payment.walletId, loan.walletId]);
      return loanErr_("INCONSISTENT_STATE",
        "পেমেন্ট মোছা যায়নি এবং Wallet ব্যালেন্স পূর্বাবস্থায় ফেরত নেওয়াও যায়নি — হিসাবে অসম্পূর্ণতা থাকতে পারে। অনুগ্রহ করে Admin দিয়ে যাচাই করান। (কারণ: " + restoreErr + ")");
    }
    return loanErr_("DATA_CONFLICT", "পেমেন্ট মোছা যায়নি এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে।");
  }
  bumpLoanCaches_();

  logAudit(adminUsername, "Loan payment deleted", payment.loanId, payment.id);
  var refreshed = recalcLoan_(loan.id, loanLoc, loan.walletId);
  return { status: "SUCCESS", message: "ফেরত মুছে ফেলা হয়েছে!", loan: loanToClient_(refreshed) };
}

// ---------------- API: ADD ADDITION (extra money on a loan) ----------------

function addLoanAddition(data) {
  setupDatabase();
  if (!data || !data.user) return err_("হাওলাত যোগ করার জন্য প্রয়োজনীয় তথ্য অসম্পূর্ণ!");

  if (!data.loanId) return loanErr_("LOAN_NOT_FOUND", "লোন পাওয়া যায়নি!");
  var loanLoc = findLoanLoc_(data.loanId, data.walletId);
  if (!loanLoc) return loanErr_("LOAN_NOT_FOUND", "লোন পাওয়া যায়নি!");
  var loansSheet = loanLoc.sheet;
  var loanRowIdx = loanLoc.rowIndex;
  var loan = loanFromRow_(loansSheet.getRange(loanRowIdx, 1, 1, LOAN_HEADERS.length).getValues()[0], loanRowIdx);
  // Wallet scope first, then action: the addition must be scoped to BOTH the
  // addition wallet and the loan's own wallet.
  var permErr = authorize_(data.user, loan.typeStr === "GIVEN" ? "LOAN_GIVE" : "LOAN_TAKE", [data.walletId, loan.walletId]);
  if (permErr) return permErrWithCode_(permErr);

  // The addition must belong to the SAME person as the loan. When the caller
  // supplies an identity it must match the loan's stored identity; otherwise a
  // per-entry personId would silently split one person's records.
  if (String(data.personName || "").trim() || String(data.phone || "").trim() || String(data.personId || "").trim()) {
    if (!loanPersonIdentityMatches_(loan, data.personName, data.phone, data.personId)) {
      return loanErr_("PERSON_MISMATCH", "এই লোনটি ভিন্ন ব্যক্তির — আপনার নাম/ফোন এই লোনের সাথে মেলে না।");
    }
  }

  // The addition must have the SAME direction (type) as the target loan.
  if (data.type && String(data.type).toUpperCase() !== String(loan.typeStr).toUpperCase()) {
    return loanErr_("TYPE_MISMATCH", loan.typeStr === "GIVEN"
      ? "GIVEN লোনে শুধু GIVEN টাকা যোগ করা যাবে।"
      : "TAKEN লোনে শুধু TAKEN টাকা যোগ করা যাবে।");
  }

  return addLoanAdditionCore_(loan, data, loansSheet);
}

// Shared core used by addLoanAddition AND createLoan (mode=ADD_TO_EXISTING_LOAN).
// All authoritative-state checks (cancelled / fully-paid / balance) live here so
// both entry points behave identically.
function addLoanAdditionCore_(loan, data, loansSheet) {
  // Wallet pin is reported before shape errors, but after idempotency and
  // the cancelled/PAID state checks below (so retries replay and paid loans
  // report PAID_LOAN even for a wrong-wallet request).
  if (String(data.walletId) !== String(loan.walletId) && !isValidAmount_(data.amount, walletCurrencyDecimals_(loan.walletId))) {
    return loanErr_("ADDITION_WALLET_CHANGE_NOT_ALLOWED", "টাকা যোগ করার Wallet লোনের Wallet-ই হতে হবে — লোনের নিজস্ব Wallet ব্যবহার করুন।");
  }
  if (!isValidAmount_(data.amount, walletCurrencyDecimals_(loan.walletId))) return loanErr_("INVALID_AMOUNT", amountError_(data.amount, { decimals: walletCurrencyDecimals_(loan.walletId) }));
  var amount = amountOf_(toCents_(data.amount));
  if (!isValidTransactionDate_(data.date)) return loanErr_("INVALID_DATE", "সঠিক তারিখ দিন।");
  if (normDateStr_(data.date) < normDateStr_(loan.loanDate)) {
    return loanErr_("INVALID_DATE", "তারিখ হাওলাতের তারিখের আগে হতে পারবে না।");
  }
  if (loanIsFutureDate_(data.date)) return loanErr_("INVALID_DATE", "ভবিষ্যতের তারিখে টাকা যোগ রেকর্ড করা যাবে না।");

  // Idempotency BEFORE cancelled/PAID/balance checks: an identical retry of
  // a landed addition replays as duplicated even if it drained the account
  // or the loan has since been fully repaid/cancelled.
  var requestId = String(data.requestId || data.clientId || "");
  if (requestId) {
    var dupLoc = findAdditionRequestLoc_(requestId, loan.walletId);
    if (dupLoc) {
      var dup = additionFromRow_(dupLoc.sheet.getRange(dupLoc.rowIndex, 1, 1, LOAN_ADDITION_HEADERS.length).getValues()[0], dupLoc.rowIndex);
      var same = String(dup.loanId) === String(loan.id) && sameAmount_(dup.amount, amount) &&
        String(dup.walletId) === String(data.walletId) && dup.account === data.account &&
        normDateStr_(dup.date) === normDateStr_(data.date) &&
        String(dup.note || "") === loanSafeText_(String(data.note || "").trim());
      if (!same) return loanErr_("DUPLICATE_REQUEST", "এই request ID আগে ভিন্ন তথ্য দিয়ে ব্যবহার করা হয়েছে।");
      return {
        status: "SUCCESS", message: "হাওলাতে টাকা যোগ হয়েছে!",
        addition: additionToClient_(dup), loan: loanToClient_(recalcLoan_(loan.id, null, loan.walletId)), duplicated: true,
      };
    }
  }

  var stCore = getLoanFinancialState_(loan);
  if (stCore.status === "CANCELLED") return loanErr_("DATA_CONFLICT", "বাতিল (CANCELLED) লোনে আরও টাকা যোগ করা যাবে না।");
  if (centsOf_(stCore.remainingAmount) <= 0) {
    return loanErr_("PAID_LOAN", "এই লোনটি সম্পূর্ণ ফেরত হয়েছে — এতে আর টাকা যোগ করা যায় না। আগে একটি নতুন লোন তৈরি করুন।");
  }

  // An addition is part of the SAME loan ledger, so its money must move through
  // the loan's own wallet — exactly like a repayment (§8/§9). Accepting a
  // caller-chosen wallet let a request debit one account while the addition
  // row, its effect row and every later report attributed the money to
  // another, so the loan's history and the wallet ledger disagreed. The value
  // is pinned to the loan's wallet rather than silently redirected, and a
  // mismatch is refused so the caller is never told the wrong thing.
  if (String(data.walletId) !== String(loan.walletId)) {
    return loanErr_("ADDITION_WALLET_CHANGE_NOT_ALLOWED", "টাকা যোগ করার Wallet লোনের Wallet-ই হতে হবে — লোনের নিজস্ব Wallet ব্যবহার করুন।");
  }

  var wc = loanWalletCurrency_(data.user, data.walletId, data.account, loan.currency);
  if (wc.error) return wc.error;
  if (data.currency && data.currency !== wc.wallet.Currency) {
    return loanErr_("CURRENCY_MISMATCH", "কারেন্সি স্বয়ংক্রিয়ভাবে Wallet থেকে নেওয়া হয় — পাঠানো কারেন্সি Wallet কারেন্সির সাথে মেলে না।");
  }
  if (loan.typeStr === "GIVEN") {
    var balErr = requireSufficientBalance_(data.walletId, data.account, amount, null);
    if (balErr) return loanErr_("INSUFFICIENT_BALANCE", balErr.message);
  }

  var additionId = Utilities.getUuid();
  var effectRowId = "A_" + additionId;
  var ts = nowStr();
  var note = String(data.note || "").trim();
  var effectType = loan.typeStr === "GIVEN" ? "Loan Out" : "Loan In";
  var additionDate = normDateStr_(data.date);

  // 1) Wallet money moves first.
  try {
    writeLoanEffectRow_(wc.wallet, effectType, amount, additionDate, data.account, loan.personName, effectRowId, data.user);
  } catch (e) {
    logAudit(data.user, "Loan addition FAILED (wallet effect)", additionId, String(e));
    return loanErr_("DATA_CONFLICT", "টাকা যোগ করতে ব্যর্থ হয়েছে। কোনো পরিবর্তন হয়নি।");
  }
  // 2) Addition ledger row.
  try {
    var addCtx = loanAdditionsSheetForWallet_(loan.walletId);
    if (!addCtx) throw new Error('loan wallet missing');
    addCtx.sheet.appendRow([additionId, loan.id, data.user, amount, wc.wallet.Currency,
      additionDate, data.walletId, data.account, loanSafeText_(note), data.user, ts, ts, requestId, String(data.personId || loan.personId || "")]);
  } catch (e2) {
    // 3) Compensation: remove the wallet effect so nothing half-applies.
    var addRollbackErr = null;
    try { deleteEffectRow_(data.walletId, effectRowId); } catch (e3) { addRollbackErr = String(e3); }
    logAudit(data.user, "Loan addition FAILED - rolled back", additionId, String(e2) + (addRollbackErr ? " (rollback failed: " + addRollbackErr + ")" : ""));
    if (addRollbackErr) {
      invalidateLedgersAfterPartialWrite_([data.walletId, loan.walletId]);
      return loanErr_("INCONSISTENT_STATE",
        "টাকা যোগ করতে ব্যর্থ হয়েছে এবং Wallet ব্যালেন্স পূর্বাবস্থায় ফেরত নেওয়াও যায়নি — হিসাবে অসম্পূর্ণতা থাকতে পারে। অনুগ্রহ করে Admin দিয়ে যাচাই করান। (কারণ: " + addRollbackErr + ")");
    }
    return loanErr_("DATA_CONFLICT", "টাকা যোগ করতে ব্যর্থ হয়েছে এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে।");
  }
  bumpLoanCaches_();

  logAudit(data.user, "Loan addition", loan.id, "+" + amount + " " + wc.wallet.Currency + " (" + effectType + ")");
  var refreshed = recalcLoan_(loan.id, null, loan.walletId);
  var aLoc = findAdditionLoc_(additionId, loan.walletId);
  var added = additionFromRow_(aLoc.sheet.getRange(aLoc.rowIndex, 1, 1, LOAN_ADDITION_HEADERS.length).getValues()[0], aLoc.rowIndex);
  return {
    status: "SUCCESS", message: "হাওলাতে টাকা যোগ হয়েছে!",
    addition: additionToClient_(added), loan: loanToClient_(refreshed),
    transactions: [effectTxnObj_(wc.wallet, effectType, amount, additionDate, data.account, loan.personName, effectRowId, data.user)],
  };
}

// ---------------- API: UPDATE ADDITION ----------------

function editLoanAddition(data, adminUsername) {
  setupDatabase();
  var permErr = requirePermission_(adminUsername, "MANAGE_LOANS");
  if (permErr) return permErrWithCode_(permErr);

  if (!data || !data.id) return loanErr_("LOAN_NOT_FOUND", "অ্যাডিশন পাওয়া যায়নি!");
  var addLoc = findAdditionLoc_(data.id, data.walletId);
  if (!addLoc) return loanErr_("LOAN_NOT_FOUND", "অ্যাডিশন পাওয়া যায়নি!");
  var sheet = addLoc.sheet;
  var rowIdx = addLoc.rowIndex;
  var addition = additionFromRow_(sheet.getRange(rowIdx, 1, 1, LOAN_ADDITION_HEADERS.length).getValues()[0], rowIdx);
  if (!hasWalletAccess_(adminUsername, addition.walletId)) return loanErr_("UNAUTHORIZED_LOAN", "এই অ্যাডিশনে আপনার অ্যাক্সেস নেই।");

  var loanLoc = findLoanLoc_(addition.loanId, addition.walletId);
  if (!loanLoc) return loanErr_("LOAN_NOT_FOUND", "লোন পাওয়া যায়নি!");
  var loansSheet = loanLoc.sheet;
  var loanRowIdx = loanLoc.rowIndex;
  var loan = loanFromRow_(loansSheet.getRange(loanRowIdx, 1, 1, LOAN_HEADERS.length).getValues()[0], loanRowIdx);
  if (!hasWalletAccess_(adminUsername, loan.walletId)) return loanErr_("UNAUTHORIZED_LOAN", "এই লোনে আপনার অ্যাক্সেস নেই.");
  // A5: Archived wallet (addition's or loan's) = read-only, incl. the
  // legacy self-heal move out of an Archived addition wallet.
  var addEditActiveErr = requireActiveWallets_([addition.walletId, loan.walletId]);
  if (addEditActiveErr) return loanErr_(addEditActiveErr.code, addEditActiveErr.message);
  if (loan.status === "CANCELLED") return loanErr_("DATA_CONFLICT", "বাতিল (CANCELLED) লোনের অ্যাডিশন এডিট করা যাবে না।");

  if (!isValidAmount_(data.amount, walletCurrencyDecimals_(loan.walletId))) return loanErr_("INVALID_AMOUNT", amountError_(data.amount, { decimals: walletCurrencyDecimals_(loan.walletId) }));
  var newAmount = amountOf_(toCents_(data.amount));
  // Validate the COMPLETE resulting loan BEFORE touching wallet balances or the
  // ledger (§15): the new total may never drop below what has already been
  // repaid, otherwise the loan would become over-repaid.
  var stEdit = getLoanFinancialState_(loan);
  // Integer cents only: float totals at large magnitudes produced NaN in
  // toCents_ and silently bypassed this guard.
  var newTotalCentsEdit = centsOf_(loan.amount) + (centsOf_(stEdit.additionalAmount) - centsOf_(addition.amount)) + toCents_(newAmount);
  if (newTotalCentsEdit < centsOf_(stEdit.totalRepaid)) {
    return loanErr_("CANNOT_REDUCE_LOAN_BELOW_REPAID_AMOUNT",
      "অ্যাডিশন কমানো যাবে না — ফলে মোট হাওলাত ইতিমধ্যে ফেরত হওয়া টাকার কম হয়ে যাবে।");
  }
  var date = data.date ? data.date : addition.date;
  if (!isValidTransactionDate_(date)) return loanErr_("INVALID_DATE", "সঠিক তারিখ দিন।");
  if (normDateStr_(date) < normDateStr_(loan.loanDate)) {
    return loanErr_("INVALID_DATE", "তারিখ হাওলাতের তারিখের আগে হতে পারবে না।");
  }
  if (loanIsFutureDate_(date)) return loanErr_("INVALID_DATE", "ভবিষ্যতের তারিখে টাকা যোগ রেকর্ড করা যাবে না।");
  var walletId = data.walletId ? String(data.walletId) : addition.walletId;
  var account = data.account ? String(data.account) : addition.account;
  // An addition is locked to the loan's own wallet, exactly like a repayment
  // and like the creation rule in addLoanAdditionCore_ — so a stored addition
  // can never sit in a wallet that disagrees with the loan it belongs to.
  if (String(walletId) !== String(loan.walletId)) {
    return loanErr_("ADDITION_WALLET_CHANGE_NOT_ALLOWED", "অ্যাডিশনের Wallet পরিবর্তন করা যাবে না — অর্থ লোনের Wallet-এ লক করা আছে।");
  }
  walletId = loan.walletId;
  var wc = loanWalletCurrency_(adminUsername, walletId, account, loan.currency, addition.account);
  if (wc.error) return wc.error;
  if (data.currency && data.currency !== wc.wallet.Currency) {
    return loanErr_("CURRENCY_MISMATCH", "কারেন্সি স্বয়ংক্রিয়ভাবে Wallet থেকে নেওয়া হয় — পাঠানো কারেন্সি Wallet কারেন্সির সাথে মেলে না।");
  }

  var effectType = loan.typeStr === "GIVEN" ? "Loan Out" : "Loan In";
  var effectRowId = "A_" + addition.id;
  // Normally false: the wallet is pinned to the loan's own wallet above. It is
  // only true for a LEGACY addition stored under a different wallet, where the
  // move branch relocates the row (and its effect row) into the loan's wallet
  // so the ledger self-heals instead of staying inconsistent.
  var walletsChanged = String(walletId) !== String(addition.walletId);

  var snap = loadEffectRowSnapshot_(addition.walletId, effectRowId);
  if (!snap) return loanErr_("EFFECT_ROW_MISSING", "Wallet লেনদেনের রেকর্ড পাওয়া যায়নি — Admin দিয়ে যাচাই করান।");
  if (walletsChanged || String(account) !== String(addition.account) || toCents_(newAmount) !== centsOf_(addition.amount)) {
    var oldSignedA = loan.typeStr === "GIVEN" ? -centsOf_(addition.amount) : centsOf_(addition.amount);
    var newSignedA = loan.typeStr === "GIVEN" ? -toCents_(newAmount) : toCents_(newAmount);
    if (walletsChanged) {
      if (centsOf_(getAccountBalance_(walletId, account, null)) + newSignedA < 0) return loanErr_("INSUFFICIENT_BALANCE", "নতুন Wallet অ্যাকাউন্টে পর্যাপ্ত ব্যালেন্স নেই।");
      if (centsOf_(getAccountBalance_(addition.walletId, addition.account, null)) - oldSignedA < 0) return loanErr_("INSUFFICIENT_BALANCE", "পুরনো Wallet অ্যাকাউন্ট থেকে অর্থ সরালে ব্যালেন্স ঋণাত্মক হয়ে যাবে।");
    } else {
      var editBalErrA = loanEditBalanceError_(walletId, addition.account, oldSignedA, account, newSignedA);
      if (editBalErrA) return editBalErrA;
    }
  }
  try {
    if (walletsChanged) {
      deleteEffectRow_(addition.walletId, effectRowId);
      var resolvedNew = resolveWalletSheet_(walletId);
      if (!resolvedNew) throw new Error("target wallet sheet missing");
      writeLoanEffectRow_(resolvedNew.wallet, effectType, newAmount, date, account, loan.personName, effectRowId, adminUsername);
    } else if (snap) {
      snap.resolved.sheet.getRange(snap.rowNum, 2, 1, 9).setValues([[
        date, effectType, snap.resolved.wallet.Currency, account, "Loan",
        loanSafeText_(loan.personName), loanEffectDescription_(effectType), newAmount,
        loanSafeText_(data.note !== undefined ? String(data.note).trim() : addition.note),
      ]]);
      cacheRemove_("txns", "txns_" + addition.walletId);
    }
  } catch (e) {
    try {
      if (walletsChanged) {
        restoreEffectRowAfterMove_(addition.walletId, snap);
      } else if (snap) {
        snap.resolved.sheet.getRange(snap.rowNum, 1, 1, TRANSACTION_HEADERS.length).setValues([snap.row]);
      }
    } catch (e2) {
      invalidateLedgersAfterPartialWrite_([addition.walletId, loan.walletId]);
      return loanErr_("INCONSISTENT_STATE",
        "অ্যাডিশন আপডেট ব্যর্থ হয়েছে এবং Wallet ব্যালেন্স পূর্বাবস্থায় ফেরত নেওয়াও যায়নি — হিসাবে অসম্পূর্ণতা থাকতে পারে। অনুগ্রহ করে Admin দিয়ে যাচাই করান। (কারণ: " + String(e2) + ")");
    }
    logAudit(adminUsername, "Loan addition update FAILED — rolled back", addition.id, String(e));
    return loanErr_("DATA_CONFLICT", "অ্যাডিশন আপডেট ব্যর্থ হয়েছে এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে।");
  }

  var rowSnapshot = sheet.getRange(rowIdx, 1, 1, LOAN_ADDITION_HEADERS.length).getValues()[0];
  try {
    sheet.getRange(rowIdx, 4, 1, 3).setValues([[newAmount, wc.wallet.Currency, date]]);
    sheet.getRange(rowIdx, 7, 1, 2).setValues([[walletId, account]]);
    sheet.getRange(rowIdx, 9, 1, 1).setValue(loanSafeText_(data.note !== undefined ? String(data.note).trim() : addition.note));
    sheet.getRange(rowIdx, 12, 1, 1).setValue(nowStr());
  } catch (e2) {
    var addLedgRollbackErr = null;
    try {
      sheet.getRange(rowIdx, 1, 1, LOAN_ADDITION_HEADERS.length).setValues([rowSnapshot]);
      if (snap) {
        if (walletsChanged) {
          deleteEffectRow_(walletId, effectRowId);
          restoreEffectRowAfterMove_(addition.walletId, snap);
        } else {
          snap.resolved.sheet.getRange(snap.rowNum, 1, 1, TRANSACTION_HEADERS.length).setValues([snap.row]);
        }
      }
    } catch (e3) { addLedgRollbackErr = String(e3); }
    if (addLedgRollbackErr) {
      invalidateLedgersAfterPartialWrite_([addition.walletId, loan.walletId]);
      return loanErr_("INCONSISTENT_STATE",
        "অ্যাডিশন আপডেট ব্যর্থ হয়েছে এবং পূর্বাবস্থায় ফেরত নেওয়াও যায়নি — হিসাবে অসম্পূর্ণতা থাকতে পারে। অনুগ্রহ করে Admin দিয়ে যাচাই করান। (কারণ: " + addLedgRollbackErr + ")");
    }
    return loanErr_("DATA_CONFLICT", "অ্যাডিশন আপডেট ব্যর্থ হয়েছে এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে।");
  }
  bumpLoanCaches_();

  logAudit(adminUsername, "Loan addition updated", addition.loanId, addition.id + " amount=" + newAmount);
  var refreshed = recalcLoan_(loan.id, loanLoc, loan.walletId);
  var updated = additionFromRow_(sheet.getRange(rowIdx, 1, 1, LOAN_ADDITION_HEADERS.length).getValues()[0], rowIdx);
  return { status: "SUCCESS", message: "অ্যাডিশন আপডেট হয়েছে!", addition: additionToClient_(updated), loan: loanToClient_(refreshed) };
}

// ---------------- API: DELETE ADDITION ----------------

function deleteLoanAddition(additionId, adminUsername) {
  setupDatabase();
  var permErr = requirePermission_(adminUsername, "MANAGE_LOANS");
  if (permErr) return permErrWithCode_(permErr);

  var addLoc = findAdditionLoc_(additionId);
  if (!addLoc) return loanErr_("LOAN_NOT_FOUND", "অ্যাডিশন পাওয়া যায়নি!");
  var sheet = addLoc.sheet;
  var rowIdx = addLoc.rowIndex;
  var addition = additionFromRow_(sheet.getRange(rowIdx, 1, 1, LOAN_ADDITION_HEADERS.length).getValues()[0], rowIdx);
  if (!hasWalletAccess_(adminUsername, addition.walletId)) return loanErr_("UNAUTHORIZED_LOAN", "এই অ্যাডিশনে আপনার অ্যাক্সেস নেই।");

  var loanLoc = findLoanLoc_(addition.loanId, addition.walletId);
  if (!loanLoc) return loanErr_("LOAN_NOT_FOUND", "লোন পাওয়া যায়নি!");
  var loansSheet = loanLoc.sheet;
  var loanRowIdx = loanLoc.rowIndex;
  var loan = loanFromRow_(loansSheet.getRange(loanRowIdx, 1, 1, LOAN_HEADERS.length).getValues()[0], loanRowIdx);
  if (!hasWalletAccess_(adminUsername, loan.walletId)) return loanErr_("UNAUTHORIZED_LOAN", "এই লোনে আপনার অ্যাক্সেস নেই.");
  // A5: Archived wallet (addition's or loan's) = read-only.
  var addDelActiveErr = requireActiveWallets_([addition.walletId, loan.walletId]);
  if (addDelActiveErr) return loanErr_(addDelActiveErr.code, addDelActiveErr.message);
  if (loan.status === "CANCELLED") return loanErr_("DATA_CONFLICT", "বাতিল (CANCELLED) লোনের অ্যাডিশন মুছে ফেলা যাবে না।");
  // Deleting an addition shrinks the total loan; it is rejected when the
  // remaining total would fall below what has already been repaid (§7).
  var stDel = getLoanFinancialState_(loan);
  var totalsWithoutCents = centsOf_(loan.amount) + (centsOf_(stDel.additionalAmount) - centsOf_(addition.amount));
  if (totalsWithoutCents < centsOf_(stDel.totalRepaid)) {
    return loanErr_("CANNOT_REDUCE_LOAN_BELOW_REPAID_AMOUNT",
      "অ্যাডিশন মুছে ফেলা যাবে না — ফলে মোট হাওলাত ইতিমধ্যে ফেরত হওয়া টাকার কম হয়ে যাবে।");
  }

  if (loan.typeStr === "TAKEN" && centsOf_(getAccountBalance_(addition.walletId, addition.account, null)) - centsOf_(addition.amount) < 0) {
    return loanErr_("INSUFFICIENT_BALANCE", "এই অ্যাডিশন মুছলে Wallet অ্যাকাউন্টের ব্যালেন্স ঋণাত্মক হয়ে যাবে।");
  }
  // Reverse the wallet effect FIRST (undo the money movement).
  var effectRowId = "A_" + addition.id;
  var snap = loadEffectRowSnapshot_(addition.walletId, effectRowId);
  try {
    deleteEffectRow_(addition.walletId, effectRowId);
  } catch (e) {
    return loanErr_("DATA_CONFLICT", "অ্যাডিশন মুছতে ব্যর্থ হয়েছে। কোনো পরিবর্তন হয়নি।");
  }
  try {
    sheet.deleteRow(rowIdx);
  } catch (e2) {
    var delRestoreErr = null;
    try { restoreEffectRowSnapshot_(snap); } catch (e3) { delRestoreErr = String(e3); }
    logAudit(adminUsername, "Loan addition delete FAILED - rolled back", addition.id, String(e2) + (delRestoreErr ? " (restore failed: " + delRestoreErr + ")" : ""));
    if (delRestoreErr) {
      invalidateLedgersAfterPartialWrite_([addition.walletId, loan.walletId]);
      return loanErr_("INCONSISTENT_STATE",
        "অ্যাডিশন মোছা যায়নি এবং Wallet ব্যালেন্স পূর্বাবস্থায় ফেরত নেওয়াও যায়নি — হিসাবে অসম্পূর্ণতা থাকতে পারে। অনুগ্রহ করে Admin দিয়ে যাচাই করান। (কারণ: " + delRestoreErr + ")");
    }
    return loanErr_("DATA_CONFLICT", "অ্যাডিশন মোছা যায়নি এবং পূর্বাবস্থায় ফেরত নেওয়া হয়েছে।");
  }
  bumpLoanCaches_();

  logAudit(adminUsername, "Loan addition deleted", addition.loanId, addition.id);
  var refreshed = recalcLoan_(loan.id, loanLoc, loan.walletId);
  return { status: "SUCCESS", message: "অ্যাডিশন মুছে ফেলা হয়েছে!", loan: loanToClient_(refreshed) };
}

// ---------------- FRONTEND ALIASES (keep contract stable) ----------------

function addLoan(data) { return createLoan(data); }
function addLoanRepayment(data) { return addLoanPayment(data); }