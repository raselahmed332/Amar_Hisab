"use strict";

// Seeded deterministic fuzz / property tests (mock Apps Script harness).
// An independent integer-milliunit model predicts every balance; after each
// batch the raw Transactions sheets are re-summed from opening balances and
// compared with both the model and getAccountBalance_().
// Repro: SEED below; every assertion message carries seed + operation index.

const test = require("node:test");
const assert = require("node:assert");
const {
  seedV2LegacyContext, addCurrency, registerWallet, addAccountRow, walletSheet,
} = require("./v2-fixture.js");

const SEED = 0xA11CE5;
const OPS = 3000;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CREDIT = new Set(["Income", "Transfer In", "Loan In", "Loan Repaid",
  "Savings Withdrawal", "Savings Payout", "Shop Credit Payment Reversal"]);
const DEBIT = new Set(["Expense", "Transfer Out", "Loan Out", "Loan Payment",
  "Savings Deposit", "Savings Contribution", "Savings Payment", "Shop Credit Payment"]);

function fmtMinor(minor, decimals) {
  if (decimals === 0) return String(minor);
  const s = String(minor).padStart(decimals + 1, "0");
  return s.slice(0, -decimals) + "." + s.slice(-decimals);
}

test(`FUZZ property: ${OPS} seeded random ops, invariants hold (seed=${SEED})`, () => {
  const rnd = mulberry32(SEED);
  const ri = (n) => Math.floor(rnd() * n);
  const pick = (arr) => arr[ri(arr.length)];

  const ctx = seedV2LegacyContext({
    openings: { W001: { Cash: 100000, Bank: 100000 }, W002: { Cash: 50000, Bank: 50000 } },
  });
  addCurrency(ctx, "KWD", { symbol: "KD", decimals: 3 });
  addCurrency(ctx, "JPY", { symbol: "¥", decimals: 0 });
  registerWallet(ctx, { walletId: "WKWD", name: "Kuwait", currency: "KWD", status: "Active" });
  addAccountRow(ctx, "WKWD", ["Cash", "WKWD", "AT-CASH", "Cash", "KWD", 1000, "Active", "t", "t"]);
  addAccountRow(ctx, "WKWD", ["Bank", "WKWD", "AT-BANK", "Bank", "KWD", 500, "Active", "t", "t"]);
  registerWallet(ctx, { walletId: "WJPY", name: "Japan", currency: "JPY", status: "Active" });
  addAccountRow(ctx, "WJPY", ["Cash", "WJPY", "AT-CASH", "Cash", "JPY", 100000, "Active", "t", "t"]);
  addAccountRow(ctx, "WJPY", ["Bank", "WJPY", "AT-BANK", "Bank", "JPY", 50000, "Active", "t", "t"]);
  ctx.cacheClear_("wallets"); ctx.cacheClear_("walletAccess");

  // Independent model in integer milliunits (amount * 1000).
  const accounts = [];
  const addAcct = (wallet, account, currency, decimals, opening) => accounts.push({
    wallet, account, currency, decimals,
    openingMilli: Math.round(opening * 1000), balanceMilli: Math.round(opening * 1000),
  });
  addAcct("W001", "Cash", "BDT", 2, 100000); addAcct("W001", "Bank", "BDT", 2, 100000);
  addAcct("W002", "Cash", "BDT", 2, 50000); addAcct("W002", "Bank", "BDT", 2, 50000);
  addAcct("WKWD", "Cash", "KWD", 3, 1000); addAcct("WKWD", "Bank", "KWD", 3, 500);
  addAcct("WJPY", "Cash", "JPY", 0, 100000); addAcct("WJPY", "Bank", "JPY", 0, 50000);
  const wallets = [...new Set(accounts.map((a) => a.wallet))];

  const minorRange = { 0: 5000, 2: 50000, 3: 500000 };
  const randAmountMilli = (decimals, scale = 1) => {
    const minor = 1 + ri(Math.floor(minorRange[decimals] * scale));
    return { minor, milli: minor * 10 ** (3 - decimals), text: fmtMinor(minor, decimals) };
  };
  const randDate = () => {
    const y = 2024 + ri(3); // 2024..2026, all safely past
    const m = 1 + ri(12);
    const d = 1 + ri(28);
    return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  };
  const rowCount = (w) => walletSheet(ctx, w, "Transactions")._rows().slice(1).filter((r) => r[0]).length;
  const snapshot = () => accounts.map((a) => a.balanceMilli).join(",") + "|" + wallets.map(rowCount).join(",");
  const backendMilli = (a) => Math.round(ctx.getAccountBalance_(a.wallet, a.account) * 1000);

  function assertInvariants(opIdx) {
    for (const a of accounts) {
      assert.ok(a.balanceMilli >= 0, `seed=${SEED} op=${opIdx} negative model ${a.wallet}/${a.account}`);
      assert.equal(backendMilli(a), a.balanceMilli,
        `seed=${SEED} op=${opIdx} backend!=model ${a.wallet}/${a.account}`);
    }
    // Raw ledger recomputation: opening + signed effects == balance.
    for (const w of wallets) {
      const rows = walletSheet(ctx, w, "Transactions")._rows().slice(1).filter((r) => r[0]);
      const ids = new Set();
      const sums = {};
      for (const r of rows) {
        const [id, , type, , account, , , , amount] = r;
        assert.ok(!ids.has(String(id)), `seed=${SEED} op=${opIdx} duplicate row id ${id} in ${w}`);
        ids.add(String(id));
        const milli = Math.round(Number(amount) * 1000);
        assert.ok(Number.isFinite(milli) && milli > 0,
          `seed=${SEED} op=${opIdx} bad ledger amount ${amount} id=${id}`);
        const acct = accounts.find((a) => a.wallet === w && a.account === account);
        assert.ok(acct, `seed=${SEED} op=${opIdx} ledger row unknown account ${w}/${account}`);
        assert.equal(milli % 10 ** (3 - acct.decimals), 0,
          `seed=${SEED} op=${opIdx} excess precision in ledger ${w} amount=${amount}`);
        if (CREDIT.has(type)) sums[account] = (sums[account] || 0) + milli;
        else if (DEBIT.has(type)) sums[account] = (sums[account] || 0) - milli;
        else assert.fail(`seed=${SEED} op=${opIdx} unknown ledger type ${type}`);
      }
      for (const a of accounts.filter((x) => x.wallet === w)) {
        assert.equal(a.openingMilli + (sums[a.account] || 0), a.balanceMilli,
          `seed=${SEED} op=${opIdx} ledger!=model ${w}/${a.account}`);
      }
    }
  }

  const simpleTxns = []; // editable/deletable Income/Expense
  const replayable = []; // successful add payloads for duplicate replay
  const counts = { income: 0, expense: 0, transfer: 0, crossTransfer: 0, edit: 0, del: 0, refused: 0, replay: 0 };

  for (let i = 0; i < OPS; i++) {
    const roll = rnd();
    if (roll < 0.30 || simpleTxns.length === 0) {
      // Income
      const a = pick(accounts);
      const amt = randAmountMilli(a.decimals);
      const payload = { user: "admin", type: "Income", walletId: a.wallet, account: a.account,
        amount: amt.text, date: randDate(), clientId: `fz-${i}` };
      const res = ctx.addTransaction(payload);
      assert.equal(res.status, "SUCCESS", `seed=${SEED} op=${i} income ${JSON.stringify(res)}`);
      a.balanceMilli += amt.milli;
      simpleTxns.push({ id: payload.clientId, acct: a, type: "Income", milli: amt.milli, date: payload.date });
      replayable.push(payload); counts.income++;
    } else if (roll < 0.60) {
      // Expense (occasionally deliberately unaffordable)
      const a = pick(accounts);
      let amt = randAmountMilli(a.decimals);
      if (rnd() < 0.08) { const step = 10 ** (3 - a.decimals); const minor = Math.floor(a.balanceMilli / step) + 1 + ri(1000); amt = { minor, milli: minor * step, text: fmtMinor(minor, a.decimals) }; }
      const payload = { user: "admin", type: "Expense", walletId: a.wallet, account: a.account,
        amount: amt.text, date: randDate(), clientId: `fz-${i}` };
      const before = snapshot();
      const res = ctx.addTransaction(payload);
      if (amt.milli > a.balanceMilli) {
        assert.equal(res.status, "ERROR", `seed=${SEED} op=${i} overdraw expense accepted`);
        assert.equal(snapshot(), before, `seed=${SEED} op=${i} refused expense wrote data`);
        counts.refused++;
      } else {
        assert.equal(res.status, "SUCCESS", `seed=${SEED} op=${i} expense ${JSON.stringify(res)}`);
        a.balanceMilli -= amt.milli;
        simpleTxns.push({ id: payload.clientId, acct: a, type: "Expense", milli: amt.milli, date: payload.date });
        replayable.push(payload); counts.expense++;
      }
    } else if (roll < 0.75) {
      // Transfer: mostly same-currency BDT (conservation), sometimes KWD<->JPY
      if (rnd() < 0.25) {
        const from = pick(accounts.filter((a) => a.currency === "KWD" || a.currency === "JPY"));
        const to = pick(accounts.filter((a) => a.currency !== from.currency &&
          (a.currency === "KWD" || a.currency === "JPY")));
        const fAmt = randAmountMilli(from.decimals);
        const tAmt = randAmountMilli(to.decimals);
        const before = snapshot();
        const payload = { user: "admin", type: "Transfer", fromWalletId: from.wallet, toWalletId: to.wallet,
          fromAccount: from.account, toAccount: to.account, fromAmount: fAmt.text, toAmount: tAmt.text,
          date: randDate(), clientId: `fz-${i}` };
        const res = ctx.addTransaction(payload);
        if (fAmt.milli > from.balanceMilli) {
          assert.equal(res.status, "ERROR", `seed=${SEED} op=${i} overdraw cross transfer accepted`);
          assert.equal(snapshot(), before, `seed=${SEED} op=${i} refused cross transfer wrote data`);
          counts.refused++;
        } else {
          assert.equal(res.status, "SUCCESS", `seed=${SEED} op=${i} cross transfer ${JSON.stringify(res)}`);
          from.balanceMilli -= fAmt.milli; to.balanceMilli += tAmt.milli;
          replayable.push(payload); counts.crossTransfer++;
        }
      } else {
        const bdt = accounts.filter((a) => a.currency === "BDT");
        const from = pick(bdt);
        let to = pick(bdt);
        if (to === from) to = bdt[(bdt.indexOf(from) + 1) % bdt.length];
        let amt = randAmountMilli(2);
        if (rnd() < 0.08) { const minor = Math.floor(from.balanceMilli / 10) + 1 + ri(1000); amt = { minor, milli: minor * 10, text: fmtMinor(minor, 2) }; }
        const totalBefore = bdt.reduce((s, a) => s + a.balanceMilli, 0);
        const before = snapshot();
        const payload = { user: "admin", type: "Transfer", fromWalletId: from.wallet, toWalletId: to.wallet,
          fromAccount: from.account, toAccount: to.account, fromAmount: amt.text, toAmount: amt.text,
          date: randDate(), clientId: `fz-${i}` };
        const res = ctx.addTransaction(payload);
        if (amt.milli > from.balanceMilli) {
          assert.equal(res.status, "ERROR", `seed=${SEED} op=${i} overdraw transfer accepted`);
          assert.equal(snapshot(), before, `seed=${SEED} op=${i} refused transfer wrote data`);
          counts.refused++;
        } else {
          assert.equal(res.status, "SUCCESS", `seed=${SEED} op=${i} transfer ${JSON.stringify(res)}`);
          from.balanceMilli -= amt.milli; to.balanceMilli += amt.milli;
          assert.equal(bdt.reduce((s, a) => s + a.balanceMilli, 0), totalBefore,
            `seed=${SEED} op=${i} same-currency transfer not conserved`);
          replayable.push(payload); counts.transfer++;
        }
      }
    } else if (roll < 0.90) {
      // Edit a random simple txn amount
      const t = pick(simpleTxns);
      let amt = randAmountMilli(t.acct.decimals);
      if (rnd() < 0.1) { const step = 10 ** (3 - t.acct.decimals); const minor = Math.floor((t.acct.balanceMilli + t.milli) / step) + 1 + ri(1000); amt = { minor, milli: minor * step, text: fmtMinor(minor, t.acct.decimals) }; }
      const delta = t.type === "Income" ? amt.milli - t.milli : t.milli - amt.milli;
      const before = snapshot();
      const res = ctx.updateTransaction({ id: t.id, walletId: t.acct.wallet, type: t.type,
        amount: amt.text, date: t.date, account: t.acct.account }, "admin");
      if (t.acct.balanceMilli + delta < 0) {
        assert.equal(res.status, "ERROR",
          `seed=${SEED} op=${i} edit to negative accepted (${t.type} ${t.milli}->${amt.milli})`);
        assert.equal(snapshot(), before, `seed=${SEED} op=${i} refused edit wrote data`);
        counts.refused++;
      } else {
        assert.equal(res.status, "SUCCESS", `seed=${SEED} op=${i} edit ${JSON.stringify(res)}`);
        t.acct.balanceMilli += delta; t.milli = amt.milli; counts.edit++;
      }
    } else {
      // Delete a random simple txn
      const idx = ri(simpleTxns.length);
      const t = simpleTxns[idx];
      const delta = t.type === "Income" ? -t.milli : t.milli;
      const before = snapshot();
      const res = ctx.deleteTransaction(t.id, t.acct.wallet, "admin", `fz-del-${i}`);
      if (t.acct.balanceMilli + delta < 0) {
        assert.equal(res.status, "ERROR",
          `seed=${SEED} op=${i} delete-income to negative accepted`);
        assert.equal(snapshot(), before, `seed=${SEED} op=${i} refused delete wrote data`);
        counts.refused++;
      } else {
        assert.equal(res.status, "SUCCESS", `seed=${SEED} op=${i} delete ${JSON.stringify(res)}`);
        t.acct.balanceMilli += delta;
        simpleTxns.splice(idx, 1); counts.del++;
      }
    }

    // Random duplicate replay: exact payload, and mutated-amount same clientId.
    if (i % 7 === 3 && replayable.length) {
      const p = pick(replayable);
      const before = snapshot();
      ctx.addTransaction(JSON.parse(JSON.stringify(p)));
      assert.equal(snapshot(), before, `seed=${SEED} op=${i} duplicate replay double-applied ${p.clientId}`);
      const mutated = JSON.parse(JSON.stringify(p));
      if (mutated.amount !== undefined) mutated.amount = "999999";
      else { mutated.fromAmount = "999999"; mutated.toAmount = "999999"; }
      ctx.addTransaction(mutated);
      assert.equal(snapshot(), before, `seed=${SEED} op=${i} mutated duplicate replay wrote data ${p.clientId}`);
      counts.replay += 2;
    }

    if ((i + 1) % 100 === 0) assertInvariants(i);
  }
  assertInvariants(OPS);
  console.log(`FUZZ seed=${SEED} ops=${OPS} counts=${JSON.stringify(counts)} ` +
    `finalMilli=${accounts.map((a) => `${a.wallet}/${a.account}=${a.balanceMilli}`).join(" ")}`);
});

test("FUZZ invalid amounts never write (all precisions)", () => {
  const ctx = seedV2LegacyContext();
  addCurrency(ctx, "KWD", { symbol: "KD", decimals: 3 });
  addCurrency(ctx, "JPY", { symbol: "¥", decimals: 0 });
  registerWallet(ctx, { walletId: "WKWD", name: "Kuwait", currency: "KWD", status: "Active" });
  addAccountRow(ctx, "WKWD", ["Cash", "WKWD", "AT-CASH", "Cash", "KWD", 10, "Active", "t", "t"]);
  registerWallet(ctx, { walletId: "WJPY", name: "Japan", currency: "JPY", status: "Active" });
  addAccountRow(ctx, "WJPY", ["Cash", "WJPY", "AT-CASH", "Cash", "JPY", 1000, "Active", "t", "t"]);
  ctx.cacheClear_("wallets"); ctx.cacheClear_("walletAccess");

  const targets = [
    { wallet: "W001", excess: "1.234" },   // BDT 2dp
    { wallet: "WKWD", excess: "1.2345" },  // KWD 3dp
    { wallet: "WJPY", excess: "100.5" },   // JPY 0dp
  ];
  const badAmounts = [-1, "-5", 0, "0.00", NaN, Infinity, -Infinity, 1e20,
    "999999999999", "abc", "1e3", "1,000", "  ", "", null, undefined, true, {}, [], "0x10", "+5", ".5", "5."];
  let n = 0;
  for (const t of targets) {
    for (const amount of [...badAmounts, t.excess]) {
      for (const type of ["Income", "Expense"]) {
        const balBefore = ctx.getAccountBalance_(t.wallet, "Cash");
        const rowsBefore = walletSheet(ctx, t.wallet, "Transactions")._rows().length;
        const res = ctx.addTransaction({ user: "admin", type, walletId: t.wallet, account: "Cash",
          amount, date: "2026-01-10", clientId: `fz-bad-${n++}` });
        assert.equal(res.status, "ERROR",
          `seed=${SEED} invalid amount accepted wallet=${t.wallet} type=${type} amount=${String(amount)}`);
        assert.equal(ctx.getAccountBalance_(t.wallet, "Cash"), balBefore,
          `seed=${SEED} invalid amount changed balance wallet=${t.wallet} amount=${String(amount)}`);
        assert.equal(walletSheet(ctx, t.wallet, "Transactions")._rows().length, rowsBefore,
          `seed=${SEED} invalid amount wrote row wallet=${t.wallet} amount=${String(amount)}`);
      }
    }
  }
  console.log(`FUZZ invalid-amount cases=${n} all refused, no writes`);
});

test("FUZZ random/invalid/future/leap dates", () => {
  const ctx = seedV2LegacyContext();
  const rnd = mulberry32(SEED ^ 0xDA7E);
  const bal = () => ctx.getAccountBalance_("W001", "Cash");
  const rows = () => walletSheet(ctx, "W001", "Transactions")._rows().length;

  // Valid leap day succeeds exactly once.
  const leap = ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Cash",
    amount: "10.00", date: "2024-02-29", clientId: "fz-leap-ok" });
  assert.equal(leap.status, "SUCCESS", JSON.stringify(leap));
  assert.equal(bal(), 1010);

  const tomorrow = new Date(Date.now() + 2*86400000).toISOString().slice(0, 10);
  const badDates = ["2023-02-29", "2026-02-30", "2026-04-31", "2026-13-01", "2026-00-10",
    "2026-01-32", "2026-01-00", "not-a-date", "2026/01/01", "01-01-2026", "", "  ",
    null, undefined, 20260101, {}, [], tomorrow, "2099-01-01", "2999-12-31"];
  let n = 0;
  for (const date of badDates) {
    const b = bal(), r = rows();
    const res = ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Cash",
      amount: "10.00", date, clientId: `fz-date-${n++}` });
    assert.equal(res.status, "ERROR", `seed=${SEED} bad date accepted: ${String(date)}`);
    assert.equal(bal(), b); assert.equal(rows(), r);
  }
  // 300 random dates: validity decided independently via Date round-trip + not future.
  const today = new Date(); today.setHours(23, 59, 59, 999);
  let accepted = 0, refused = 0;
  for (let i = 0; i < 300; i++) {
    const y = 2020 + Math.floor(rnd() * 10);       // 2020..2029 (some future)
    const m = Math.floor(rnd() * 15);              // 0..14 (some invalid)
    const d = Math.floor(rnd() * 35);              // 0..34 (some invalid)
    const date = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const dt = new Date(y, m - 1, d);
    const valid = m >= 1 && m <= 12 && d >= 1 &&
      dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d && dt <= today;
    const b = bal(), r = rows();
    const res = ctx.addTransaction({ user: "admin", type: "Income", walletId: "W001", account: "Cash",
      amount: "1.00", date, clientId: `fz-rdate-${i}` });
    if (valid) {
      assert.equal(res.status, "SUCCESS", `seed=${SEED} valid date refused ${date}: ${JSON.stringify(res)}`);
      assert.equal(Math.round(bal() * 1000), Math.round(b * 1000) + 1000);
      accepted++;
    } else {
      assert.equal(res.status, "ERROR", `seed=${SEED} invalid/future date accepted ${date}`);
      assert.equal(bal(), b); assert.equal(rows(), r);
      refused++;
    }
  }
  console.log(`FUZZ dates: leap ok, ${badDates.length} fixed bad refused, random accepted=${accepted} refused=${refused}`);
});
