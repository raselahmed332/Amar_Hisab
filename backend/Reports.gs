// ---------------- REPORTS ----------------

function dateRangeForPeriod_(period, periodValue) {
  var VALID_PERIODS = ["daily", "weekly", "monthly", "yearly", "custom"];
  if (VALID_PERIODS.indexOf(period) === -1) return { error: "Invalid report period: " + period };
  if (periodValue !== undefined && periodValue !== null && periodValue !== "") {
    var pv = String(periodValue);
    if (period === "monthly" && !/^\d{4}-(0[1-9]|1[0-2])$/.test(pv)) {
      return { error: "Invalid report month: " + pv + " (expected yyyy-MM)" };
    }
    if (period === "yearly" && !/^\d{4}$/.test(pv)) {
      return { error: "Invalid report year: " + pv + " (expected yyyy)" };
    }
    if ((period === "daily" || period === "weekly") && !isValidTransactionDate_(pv)) {
      return { error: "Invalid report date: " + pv + " (expected yyyy-MM-dd)" };
    }
    if (period === "custom") {
      var segCheck = pv.split(":");
      if (segCheck.length !== 2 || !isValidTransactionDate_(segCheck[0]) || !isValidTransactionDate_(segCheck[1])) {
        return { error: "Invalid custom report range: " + pv + " (expected yyyy-MM-dd:yyyy-MM-dd)" };
      }
      if (segCheck[0] > segCheck[1]) return { error: "Custom report range start is after its end: " + pv };
    }
  }
  function localDateFromParts_(str, fallback) {
    if (!str) return fallback || new Date();
    var parts = String(str).split("-").map(Number);
    if (parts.length === 3) return new Date(parts[0], parts[1] - 1, parts[2]);
    if (parts.length === 2) return new Date(parts[0], parts[1] - 1, 1);
    return fallback || new Date();
  }

  var start, end;
  if (period === "daily") {
    var dd = localDateFromParts_(periodValue);
    start = periodValue || Utilities.formatDate(dd, Session.getScriptTimeZone(), "yyyy-MM-dd");
    end = start;
  } else if (period === "weekly") {
    var d = localDateFromParts_(periodValue);
    var day = d.getDay();
    var monday = new Date(d); monday.setDate(d.getDate() - ((day + 6) % 7));
    var sunday = new Date(monday); sunday.setDate(monday.getDate() + 6);
    start = Utilities.formatDate(monday, Session.getScriptTimeZone(), "yyyy-MM-dd");
    end = Utilities.formatDate(sunday, Session.getScriptTimeZone(), "yyyy-MM-dd");
  } else if (period === "yearly") {
    var y = periodValue || String(new Date().getFullYear());
    start = y + "-01-01"; end = y + "-12-31";
  } else if (period === "custom") {
    // periodValue carries the range as "yyyy-MM-dd:yyyy-MM-dd". A single date or
    // a malformed half falls back to a one-day window so the report never runs
    // against an unbounded range.
    var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
    var seg = String(periodValue || "").split(":");
    start = isValidTransactionDate_(seg[0] || "") ? seg[0] : today;
    end = isValidTransactionDate_(seg[1] || "") ? seg[1] : start;
  } else {
    var m = periodValue || Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM");
    start = m + "-01";
    var lastDay = new Date(Number(m.split("-")[0]), Number(m.split("-")[1]), 0).getDate();
    end = m + "-" + ("0" + lastDay).slice(-2);
  }
  return { start: start, end: end };
}

// Shop market purchases are recorded in ShopMarkets, not as wallet transactions,
// so a normal expense report would silently omit them. Project the active markets
// of every shop linked to this wallet into report-only Expense rows. They carry
// no Account, so they never touch account balances or account-filtered totals;
// they are counted once as an expense when the report covers "All" accounts.
function shopLedgerReportExpenseRows_(walletId, range, currency) {
  var sheets = shopLedgerSheets_(walletId);
  var walletKey = String(walletId);
  var shops = {};
  shopLedgerRows_(sheets.shops, SHOP_LEDGER_HEADERS).forEach(function (shop) {
    if (String(shop.WalletID) !== walletKey) return;
    shops[String(shop.ShopID)] = shop;
  });
  if (!Object.keys(shops).length) return [];
  var rows = [];
  shopLedgerRows_(sheets.markets, SHOP_MARKET_HEADERS).forEach(function (market) {
    if (market.Status !== SHOP_LEDGER_ACTIVE) return;
    var shop = shops[String(market.ShopID)];
    if (!shop) return;
    var date = String(market.Date || "");
    if (date < range.start || date > range.end) return;
    rows.push({
      ID: market.MarketID,
      Date: date,
      Type: "Expense",
      Currency: currency,
      Account: "",
      SourceCategory: "Shop Credit",
      WhereVendor: shop.Name,
      Description: "Shop credit purchase: " + shop.Name,
      Amount: amountOf_(centsOf_(market.Total)),
      Note: "",
      User: market.CreatedBy,
      ShopID: shop.ShopID,
      MarketID: market.MarketID,
      ShopMarket: true,
    });
  });
  return rows;
}

function getReport(username, walletId, period, periodValue) {
  setupDatabase();
  var permErr = authorize_(username, "VIEW_REPORTS", [walletId]);
  if (permErr) return permErr;

  var resolved = resolveWalletSheet_(walletId);
  if (!resolved) return err_("Wallet পাওয়া যায়নি!");
  var range = dateRangeForPeriod_(period || "monthly", periodValue);
  if (range.error) return err_(range.error, "INVALID_PERIOD");
  var walletCurrency = resolved.wallet.Currency;
  var foreignCurrencyCount = 0;
  var all = readWalletTransactions_(resolved.sheet, resolved.wallet)
    .filter(function (t) { return t.Date >= range.start && t.Date <= range.end; })
    .filter(function (t) {
      if (t.Currency && String(t.Currency) !== String(walletCurrency)) { foreignCurrencyCount++; return false; }
      return true;
    });
  all = all.concat(shopLedgerReportExpenseRows_(walletId, range, resolved.wallet.Currency));

  // Every total, breakdown and net figure is accumulated in integer minor units and
  // converted back once at the end: summing raw floats makes a period report
  // drift by fractions of a taka (0.1 + 0.2 !== 0.3), which is exactly the kind
  // of number a user must never be shown for their money.
  var incomeCents = 0, expenseCents = 0;
  var categoryCents = Object.create(null);
  // The wallet's own accounts seed the breakdown so every account it uses shows
  // a figure (even 0), while the accumulation below still picks up any account
  // id found on a historical row that predates the registry.
  var walletAccounts = financialAccountsForWallet_(walletId, { includeInactive: true });
  var accountCents = {};
  walletAccounts.forEach(function (a) { accountCents[a.AccountID] = 0; });
  all.forEach(function (t) {
    var amt = centsOf_(t.Amount);
    if (t.Type === "Income") incomeCents += amt;
    if (t.Type === "Expense") {
      expenseCents += amt;
      var cat = t.SourceCategory || "Other";
      categoryCents[cat] = (categoryCents[cat] || 0) + amt;
    }
    // Report-only shop market rows have no wallet account: skip them so the
    // per-account movement breakdown never gains an empty "account" entry.
    if (t.ShopMarket) return;
    if (t.Type === "Income" || t.Type === "Transfer In" || t.Type === "Loan In" || t.Type === "Loan Repaid" || t.Type === "Savings Withdrawal" || t.Type === "Savings Payout" || t.Type === "Shop Credit Payment Reversal") {
      accountCents[t.Account] = (accountCents[t.Account] || 0) + amt;
    }
    if (t.Type === "Expense" || t.Type === "Transfer Out" || t.Type === "Loan Out" || t.Type === "Loan Payment" || t.Type === "Savings Deposit" || t.Type === "Savings Contribution" || t.Type === "Savings Payment" || t.Type === "Shop Credit Payment") {
      accountCents[t.Account] = (accountCents[t.Account] || 0) - amt;
    }
  });

  // accountBreakdown is the NET MOVEMENT per account over the selected period
  // (inflows - outflows, including transfers and loan effects). It is NOT the
  // account's current balance: that also depends on the opening balance and
  // every transaction outside this period. The UI labels it accordingly.
  var categoryBreakdown = Object.create(null);
  Object.keys(categoryCents).forEach(function (cat) { categoryBreakdown[cat] = amountOf_(categoryCents[cat]); });
  var accountBreakdown = {};
  Object.keys(accountCents).forEach(function (id) { accountBreakdown[id] = amountOf_(accountCents[id] || 0); });
  // netChange is Income - Expense ONLY. Transfers and loan movements are money
  // that moved without being earned or spent, so counting them here would make
  // a period with no income/expense look like it had changed the balance.
  var totalIncome = amountOf_(incomeCents);
  var totalExpense = amountOf_(expenseCents);

  // --- Savings / Credit Shop report cards ---------------------------------
  // These are deliberately computed OUTSIDE totalIncome/totalExpense. Shop
  // market purchases already appear in totalExpense through the report-only
  // rows above, and savings movements were never Income/Expense, so adding
  // either here would double count.
  var savingsSummary = null;
  if (hasPermission_(username, "VIEW_SAVINGS")) {
    var allTime = readWalletTransactions_(resolved.sheet, resolved.wallet);
    var depositCents = 0, withdrawalCents = 0;
    var periodDepositCents = 0, periodWithdrawalCents = 0;
    allTime.forEach(function (t) {
      if (t.Currency && String(t.Currency) !== String(walletCurrency)) return;
      var amt = centsOf_(t.Amount);
      var isDeposit = t.Type === "Savings Deposit" || t.Type === "Savings Contribution" || t.Type === "Savings Payment";
      var isWithdrawal = t.Type === "Savings Withdrawal" || t.Type === "Savings Payout";
      if (!isDeposit && !isWithdrawal) return;
      if (isDeposit) depositCents += amt; else withdrawalCents += amt;
      if (t.Date >= range.start && t.Date <= range.end) {
        if (isDeposit) periodDepositCents += amt; else periodWithdrawalCents += amt;
      }
    });
    savingsSummary = {
      deposit: amountOf_(periodDepositCents),
      withdrawal: amountOf_(periodWithdrawalCents),
      // Current balance is all-time and ignores the selected range. Only Self
      // group memberships write wallet rows, so other members never inflate it.
      balance: amountOf_(depositCents - withdrawalCents),
    };
  }

  var shopSummary = null;
  if (hasPermission_(username, "VIEW_SHOP_LEDGER")) {
    var shopSheets = shopLedgerSheets_(walletId);
    var walletShops = {};
    shopLedgerRows_(shopSheets.shops, SHOP_LEDGER_HEADERS).forEach(function (shop) {
      if (String(shop.WalletID) === String(walletId)) walletShops[String(shop.ShopID)] = shop;
    });
    var purchaseCents = 0, paymentCents = 0, dueCents = 0;
    Object.keys(walletShops).forEach(function (id) {
      dueCents += centsOf_(walletShops[id].OpeningBalance);
    });
    shopLedgerRows_(shopSheets.markets, SHOP_MARKET_HEADERS).forEach(function (market) {
      if (market.Status !== SHOP_LEDGER_ACTIVE) return;
      if (!walletShops[String(market.ShopID)]) return;
      var amt = centsOf_(market.Total);
      dueCents += amt;
      var date = String(market.Date || "");
      if (date >= range.start && date <= range.end) purchaseCents += amt;
    });
    shopLedgerRows_(shopSheets.payments, SHOP_PAYMENT_HEADERS).forEach(function (payment) {
      if (payment.Status !== SHOP_LEDGER_ACTIVE) return;
      if (!walletShops[String(payment.ShopID)]) return;
      var amt = centsOf_(payment.Total);
      dueCents -= amt;
      var date = String(payment.Date || "");
      if (date >= range.start && date <= range.end) paymentCents += amt;
    });
    shopSummary = {
      purchase: amountOf_(purchaseCents),
      payment: amountOf_(paymentCents),
      // Current due is all-time: opening + markets - payments across the
      // wallet's shops, independent of the selected period.
      due: amountOf_(dueCents),
    };
  }

  return {
    status: "SUCCESS", walletId: walletId, walletName: resolved.wallet.WalletName, currency: resolved.wallet.Currency,
    period: period || "monthly", range: range, totalIncome: totalIncome, totalExpense: totalExpense,
    netChange: amountOf_(incomeCents - expenseCents), transactionCount: all.length,
    categoryBreakdown: categoryBreakdown, accountBreakdown: accountBreakdown,
    savings: savingsSummary, shop: shopSummary,
    foreignCurrencyExcluded: foreignCurrencyCount,
    accounts: walletAccounts.map(function (a) {
      return { accountId: a.AccountID, name: a.Name, accountTypeId: a.AccountTypeID, icon: a.Icon, status: a.Status };
    }),
    transactions: all,
  };
}
