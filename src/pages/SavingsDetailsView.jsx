import { Icon } from "../ui/Icon.jsx";
import { useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import Popup from "../components/Popup.jsx";
import Select from "../components/Select.jsx";
import AccountSelect from "../components/AccountSelect.jsx";
import { useConfirm } from "../components/ConfirmDialog.jsx";
import { fmtDate, todayStr } from "../utils/dates.js";
import { createClientId } from "../utils/ids.js";
import { formatMoney, amountInputProps } from "../utils/currency.js";
import { accountName } from "../utils/accounts.js";
import { compareSavingsTransactionsNewestFirst } from "../utils/savingsTransactions.js";
import { groupCycle, groupRoundRows } from "../utils/savingsGroup.js";
import { runOrQueueOffline } from "../utils/offlineWrites.js";
import {
  AmountField,
  AppDateField,
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Field,
  IconButton,
  LoadingState,
  PageHeader,
} from "../ui/index.jsx";

const TYPE_META = {
  GROUP: { label: "গ্রুপ সঞ্চয় (কমিটি)", icon: "users-round" },
  FIXED: { label: "মেয়াদি সঞ্চয়", icon: "calendar-check" },
  FLEXIBLE: { label: "নমনীয় সঞ্চয়", icon: "wallet" },
};

const STATUS_TONE = {
  PAID: "success",
  PARTIAL: "info",
  DUE: "warning",
  MISSED: "danger",
  UNPAID: "neutral",
  OPEN: "neutral",
  UPCOMING: "neutral",
};

const STATUS_LABEL = {
  PAID: "পরিশোধিত",
  PARTIAL: "আংশিক",
  DUE: "বাকি (আজ)",
  MISSED: "বকেয়া",
  UNPAID: "অপরিশোধিত",
  OPEN: "চলমান",
  UPCOMING: "আসন্ন",
};

function StatusBadge({ status }) {
  const key = String(status || "").toUpperCase();
  return (
    <Badge tone={STATUS_TONE[key] || "neutral"}>
      {STATUS_LABEL[key] || key}
    </Badge>
  );
}

function Tile({ label, value, tone }) {
  return (
    <div className="card card-inset p-2.5">
      <div className="text-[11px] uppercase tracking-wide text-ink-3">{label}</div>
      <div className={`text-[15px] font-bold mt-0.5 tnum ${tone || "text-ink"}`}>{value}</div>
    </div>
  );
}

export default function SavingsDetailsView({ planId, currentUser, wallets, can, showAlert, onRefresh, onBack, online }) {
  const confirm = useConfirm();
  const [details, setDetails] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState(null);
  const [form, setForm] = useState({});
  const [orderIds, setOrderIds] = useState([]);

  const plan = details?.plan;
  const type = plan ? String(plan.Type).toUpperCase() : "";
  const currency = plan?.Currency || "";
  const closed = plan ? String(plan.Status).toUpperCase() === "CLOSED" : false;

  const canManage = can ? can("MANAGE_SAVINGS") : false;
  const canManageTxn = can ? can("MANAGE_SAVINGS_TRANSACTIONS") : false;
  const typePerm = type === "GROUP" ? "SAVINGS_GROUP" : type === "FIXED" ? "SAVINGS_FIXED" : "SAVINGS_FLEXIBLE";
  const canType = can ? can(typePerm) : false;
  const canTxn = !closed && (canManage || canManageTxn || canType);
  const canAddMember = !closed && (canManage || (type === "GROUP" && canType));

  const load = () => {
    if (!planId || !currentUser) return Promise.resolve();
    setLoading(true);
    setError("");
    return api
      .getSavingsPlanDetails(planId, currentUser.username)
      .then((res) => {
        if (res.status === "ERROR") {
          setError(res.message || "Failed to load savings details");
          setDetails(null);
        } else {
          setDetails(res);
        }
      })
      .catch((err) => {
        setError(String(err));
        setDetails(null);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planId, currentUser?.username]);

  useEffect(() => {
    if (details?.members) {
      const sorted = [...details.members].sort((a, b) => (Number(a.OrderIndex) || 0) - (Number(b.OrderIndex) || 0));
      setOrderIds(sorted.map((m) => m.MemberID));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [details]);

  const refresh = () => load().then(() => { if (onRefresh) onRefresh(); });

  // Every savings write goes through the shared offline policy:
  //   * requestId-idempotent writes are queued when offline;
  //   * payouts/members/closures/installment generation are refused offline
  //     with a clear message so a form is never closed on fake success.
  const runMutation = async ({ operation, payload, execute, offlineMessage }) => {
    if (busy) return null;
    setBusy(true);
    try {
      const res = await runOrQueueOffline({
        operation,
        payload,
        metadata: { username: currentUser.username },
        online,
        execute,
        offlineMessage,
      });
      if (res && res.status === "ERROR") {
        if (showAlert) showAlert(res.message || "Failed", "error");
        return res;
      }
      if (res && res.status === "QUEUED") {
        if (showAlert) showAlert(res.message || "অফলাইনে Queue-এ রাখা হয়েছে।", "success");
        setModal(null);
        return res;
      }
      if (showAlert) showAlert((res && res.message) || "সম্পন্ন হয়েছে", "success");
      setModal(null);
      return await refresh();
    } catch (err) {
      if (showAlert) showAlert(err?.message || String(err), "error");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const membersById = useMemo(() => {
    const map = {};
    (details?.members || []).forEach((m) => { map[String(m.MemberID)] = m; });
    return map;
  }, [details]);

  const alreadyReceived = useMemo(() => {
    const set = {};
    (details?.rounds || []).forEach((r) => {
      if (String(r.Status).toUpperCase() === "PAID" && r.RecipientMemberID) set[String(r.RecipientMemberID)] = true;
    });
    return set;
  }, [details]);

  const openRounds = useMemo(
    () =>
      (details?.rounds || [])
        .filter((r) => String(r.Status).toUpperCase() !== "PAID")
        .slice()
        .sort((a, b) => (Number(a.Round) || 0) - (Number(b.Round) || 0)),
    [details],
  );

  const openModal = (kind, extra = {}) => {
    const base = { kind, date: todayStr(), account: kind === "close-fixed" ? plan?.Account || "" : "", ...extra };
    if (kind === "contribution") {
      base.memberId = extra.memberId || (details?.members || [])[0]?.MemberID || "";
      base.round = extra.round !== undefined ? String(extra.round) : String(nextRoundNumber());
      base.amount = extra.amount !== undefined
        ? String(extra.amount)
        : (plan?.Group?.Contribution ? String(plan.Group.Contribution) : "");
      base.note = "";
    } else if (kind === "payout") {
      const first = openRounds[0];
      base.round = first ? String(first.Round) : "";
      base.recipientMemberId = "";
      base.amount = first ? String(first.CollectedAmount) : "";
    } else if (kind === "pay-installment") {
      const inst = (details?.installments || []).find((i) => i.InstallmentID === extra.installmentId);
      const remaining = inst ? Math.max(0, (Number(inst.RequiredAmount) || 0) - (Number(inst.ActualAmount) || 0)) : 0;
      base.amount = String(remaining);
    } else if (kind === "close-fixed") {
      base.closureDate = todayStr();
      base.closureAmount = "";
      base.closureNote = "";
    } else if (kind === "close-flex") {
      base.closureDate = todayStr();
      base.closureAmount = plan?.Summary?.Balance ? String(plan.Summary.Balance) : "";
      base.closureNote = "";
    } else if (kind === "add-member" || kind === "edit-member") {
      base.memberName = extra.memberName || "";
    } else if (kind === "edit-plan") {
      base.planName = plan?.Name || "";
      base.planNote = plan?.Group?.Note || plan?.Fixed?.Note || plan?.Flexible?.Note || "";
      base.contribution = plan?.Group?.Contribution != null ? String(plan.Group.Contribution) : "";
      base.frequency = plan?.Group?.Frequency || "MONTHLY";
      base.amount = plan?.Fixed?.Amount != null ? String(plan.Fixed.Amount) : "";
      base.durationMonths = plan?.Fixed?.DurationMonths != null ? String(plan.Fixed.DurationMonths) : "";
    } else if (kind === "deposit" || kind === "withdraw") {
      base.amount = "";
      base.description = "";
    }
    setForm(base);
    setModal(base);
  };

  const nextRoundNumber = () => {
    let max = 0;
    (details?.rounds || []).forEach((r) => { max = Math.max(max, Number(r.Round) || 0); });
    (details?.obligations || []).forEach((o) => { max = Math.max(max, Number(o.Round) || 0); });
    return max + 1;
  };

  const set = (patch) => setForm((prev) => ({ ...prev, ...patch }));

  const submitModal = () => {
    if (busy) return;
    const kind = form.kind;
    const user = currentUser.username;
    const contributionMember = kind === "contribution"
      ? (details?.members || []).find((m) => String(m.MemberID) === String(form.memberId))
      : null;
    const accountRequired = !(kind === "contribution" && contributionMember && !contributionMember.IsSelf);
    if (accountRequired && kind !== "add-member" && kind !== "edit-member" && kind !== "edit-plan" && kind !== "close-fixed" && !form.account) {
      showAlert("একটি Account নির্বাচন করুন।", "error");
      return;
    }
    if (kind === "edit-plan") {
      if (!String(form.planName || "").trim()) { showAlert("পরিকল্পনার নাম দিন।", "error"); return undefined; }
      const payload = { user, planId, name: String(form.planName).trim() };
      if (type === "GROUP") {
        payload.groupNote = form.planNote || "";
        if (form.contribution !== "") payload.contribution = form.contribution;
        if (form.frequency) payload.frequency = form.frequency;
      } else if (type === "FIXED") {
        payload.fixedNote = form.planNote || "";
        if (form.amount !== "") payload.amount = form.amount;
        if (form.durationMonths !== "") payload.durationMonths = form.durationMonths;
      } else {
        payload.flexNote = form.planNote || "";
      }
      return runMutation({
        operation: "updateSavingsPlan",
        payload,
        execute: () => api.updateSavingsPlan(payload, user),
        offlineMessage: "অফলাইনে পরিকল্পনা সম্পাদনা Queue-এ রাখা হয়েছে।",
      });
    }
    if (kind === "add-member") {
      const payload = { user, planId, memberName: form.memberName };
      return runMutation({
        operation: "addSavingsGroupMember",
        payload,
        execute: () => api.addSavingsGroupMember(payload),
        offlineMessage: "সদস্য যোগ করা শুধু ইন্টারনেট সংযোগ থাকলে করা যাবে।",
      });
    }
    if (kind === "edit-member") {
      const payload = { memberId: form.memberId, memberName: form.memberName, user };
      return runMutation({
        operation: "updateSavingsGroupMember",
        payload,
        execute: () => api.updateSavingsGroupMember({ memberId: form.memberId, memberName: form.memberName }, user),
        offlineMessage: "সদস্যের নাম সম্পাদনা শুধু ইন্টারনেট সংযোগ থাকলে করা যাবে।",
      });
    }
    if (kind === "contribution") {
      const payload = {
        user, planId, memberId: form.memberId, amount: form.amount, date: form.date,
        round: form.round, account: contributionMember?.IsSelf ? form.account : "", note: form.note, requestId: createClientId(),
      };
      return runMutation({
        operation: "recordSavingsGroupContribution",
        payload,
        execute: () => api.recordSavingsGroupContribution(payload),
        offlineMessage: "অফলাইনে কিস্তি জমা Queue-এ রাখা হয়েছে। ইন্টারনেট ফিরে এলে এটি সিঙ্ক হবে।",
      });
    }
    if (kind === "payout") {
      const round = openRounds.find((r) => String(r.Round) === String(form.round));
      if (!round) { showAlert("একটি খোলা রাউন্ড নির্বাচন করুন।", "error"); return undefined; }
      if (!form.recipientMemberId) { showAlert("গ্রহণকারী সদস্য নির্বাচন করুন।", "error"); return undefined; }
      const payload = {
        // Amount is locked to what the round actually collected; the form
        // field is read-only and the payload ignores any edited value.
        user, planId, amount: String(round.CollectedAmount), date: form.date, round: form.round,
        account: form.account, recipientMemberId: form.recipientMemberId,
        requestId: createClientId(),
      };
      return runMutation({
        operation: "recordSavingsGroupPayout",
        payload,
        execute: () => api.recordSavingsGroupPayout(payload),
        offlineMessage: "পেআউট শুধু ইন্টারনেট সংযোগ থাকলে রেকর্ড করা যাবে।",
      });
    }
    if (kind === "pay-installment") {
      const payload = {
        user, planId, installmentId: form.installmentId, amount: form.amount, date: form.date,
        account: form.account, requestId: createClientId(),
      };
      return runMutation({
        operation: "addSavingsFixedPayment",
        payload,
        execute: () => api.addSavingsFixedPayment(payload),
        offlineMessage: "অফলাইনে কিস্তি পরিশোধ Queue-এ রাখা হয়েছে। ইন্টারনেট ফিরে এলে এটি সিঙ্ক হবে।",
      });
    }
    if (kind === "close-fixed") {
      const payload = {
        user, planId, closureDate: form.closureDate, closureAmount: form.closureAmount,
        closureNote: form.closureNote, account: form.account,
      };
      return runMutation({
        operation: "closeSavingsFixedPlan",
        payload,
        execute: () => api.closeSavingsFixedPlan(payload),
        offlineMessage: "পরিকল্পনা বন্ধ করা শুধু ইন্টারনেট সংযোগ থাকলে করা যাবে।",
      });
    }
    if (kind === "close-flex") {
      const payload = {
        user, planId, closureDate: form.closureDate, closureAmount: form.closureAmount,
        closureNote: form.closureNote, account: form.account,
      };
      return runMutation({
        operation: "closeSavingsFlexPlan",
        payload,
        execute: () => api.closeSavingsFlexPlan(payload),
        offlineMessage: "সঞ্চয় বন্ধ করা শুধু ইন্টারনেট সংযোগ থাকলে করা যাবে।",
      });
    }
    if (kind === "deposit") {
      const payload = {
        user, planId, amount: form.amount, date: form.date, account: form.account,
        description: form.description, requestId: createClientId(),
      };
      return runMutation({
        operation: "addSavingsFlexDeposit",
        payload,
        execute: () => api.addSavingsFlexDeposit(payload),
        offlineMessage: "অফলাইনে জমা Queue-এ রাখা হয়েছে। ইন্টারনেট ফিরে এলে এটি সিঙ্ক হবে।",
      });
    }
    if (kind === "withdraw") {
      const payload = {
        user, planId, amount: form.amount, date: form.date, account: form.account,
        description: form.description, requestId: createClientId(),
      };
      return runMutation({
        operation: "addSavingsFlexWithdrawal",
        payload,
        execute: () => api.addSavingsFlexWithdrawal(payload),
        offlineMessage: "অফলাইনে উত্তোলন Queue-এ রাখা হয়েছে। ইন্টারনেট ফিরে এলে এটি সিঙ্ক হবে।",
      });
    }
    return undefined;
  };

  const generateInstallments = async () => {
    const ok = await confirm({
      title: "কিস্তি তৈরি",
      message: "এই পরিকল্পনার সব কিস্তি এখন তৈরি করা হবে?",
      confirmLabel: "তৈরি করুন",
      danger: false,
    });
    if (!ok) return;
    const payload = { user: currentUser.username, planId };
    runMutation({
      operation: "generateSavingsFixedInstallments",
      payload,
      execute: () => api.generateSavingsFixedInstallments(payload),
      offlineMessage: "কিস্তি তৈরি করা শুধু ইন্টারনেট সংযোগ থাকলে করা যাবে।",
    });
  };

  const removeMember = async (member) => {
    const ok = await confirm({
      title: "সদস্য মুছুন",
      message: `"${member.MemberName}" কে মুছে ফেলবেন?`,
    });
    if (!ok) return;
    const payload = { memberId: member.MemberID, user: currentUser.username };
    runMutation({
      operation: "removeSavingsGroupMember",
      payload,
      execute: () => api.removeSavingsGroupMember(member.MemberID, currentUser.username),
      offlineMessage: "সদস্য মুছে ফেলা শুধু ইন্টারনেট সংযোগ থাকলে করা যাবে।",
    });
  };

  const saveOrder = () => {
    const payload = { user: currentUser.username, planId, order: orderIds };
    runMutation({
      operation: "setSavingsGroupRecipientOrder",
      payload,
      execute: () => api.setSavingsGroupRecipientOrder(payload),
      offlineMessage: "সদস্যের ক্রম সংরক্ষণ শুধু ইন্টারনেট সংযোগ থাকলে করা যাবে।",
    });
  };

  const toggleSelf = (member) => {
    const payload = { memberId: member.MemberID, isSelf: !member.IsSelf, user: currentUser.username };
    runMutation({
      operation: "updateSavingsGroupMember",
      payload,
      execute: () => api.updateSavingsGroupMember({ memberId: member.MemberID, isSelf: !member.IsSelf }, currentUser.username),
      offlineMessage: "সদস্য পরিবর্তন শুধু ইন্টারনেট সংযোগ থাকলে করা যাবে।",
    });
  };

  const moveOrder = (idx, dir) => {
    setOrderIds((prev) => {
      const next = prev.slice();
      const target = idx + dir;
      if (target < 0 || target >= next.length) return prev;
      const tmp = next[idx];
      next[idx] = next[target];
      next[target] = tmp;
      return next;
    });
  };

  const deleteFlexTxn = async (txn, kind) => {
    const ok = await confirm({
      title: "লেনদেন মুছুন",
      message: "এই লেনদেন মুছে ফেললে ওয়ালেট ব্যালেন্সও সংশোধন হবে। নিশ্চিত?",
    });
    if (!ok) return;
    const payload = { txnId: txn, type: kind, user: currentUser.username };
    runMutation({
      operation: "deleteSavingsFlexTransaction",
      payload,
      execute: () => api.deleteSavingsFlexTransaction(txn, kind, currentUser.username),
      offlineMessage: "লেনদেন মুছে ফেলা শুধু ইন্টারনেট সংযোগ থাকলে করা যাবে।",
    });
  };

  const deletePlan = async () => {
    const ok = await confirm({
      title: "পরিকল্পনা মুছুন",
      message: `"${plan?.Name || ""}" পরিকল্পনাটি মুছে ফেলবেন? লেনদেন থাকলে সার্ভার মুছতে দেবে না — তখন পরিকল্পনাটি বন্ধ (CLOSE) করতে হবে।`,
      confirmLabel: "মুছে ফেলুন",
    });
    if (!ok) return;
    const payload = { planId, user: currentUser.username };
    const res = await runMutation({
      operation: "deleteSavingsPlan",
      payload,
      execute: () => api.deleteSavingsPlan(planId, currentUser.username),
      offlineMessage: "অফলাইনে পরিকল্পনা মোছা Queue-এ রাখা হয়েছে।",
    });
    // runMutation resolves undefined after a successful refresh, the
    // QUEUED envelope offline, and the ERROR envelope/null on failure.
    if ((res === undefined || res?.status === "QUEUED") && onBack) onBack();
  };

  const money = (n) => formatMoney(n || 0, currency);
  const meta = TYPE_META[type] || { label: type, icon: "piggy-bank" };

  return (
    <div className="space-y-4">
      <PageHeader
        title={plan ? plan.Name : "সঞ্চয়"}
        subtitle={
          plan
            ? `${meta.label} • ${plan.WalletName || plan.WalletID} • ${accountName(plan.WalletID, plan.Account)} • ${currency}`
            : "সঞ্চয়ের বিস্তারিত"
        }
        icon={meta.icon}
        onBack={onBack}
        right={(
          <div className="flex items-center gap-1.5">
            {closed ? <Badge tone="neutral" icon="lock">বন্ধ করা হয়েছে</Badge> : null}
            {canManage && !closed ? (
              <>
                <Button size="sm" variant="secondary" icon="pencil" onClick={() => openModal("edit-plan")} disabled={busy}>সম্পাদনা</Button>
                <Button size="sm" variant="danger" icon="trash-2" onClick={deletePlan} disabled={busy}>মুছুন</Button>
              </>
            ) : null}
          </div>
        )}
      />

      {loading && !details ? (
        <LoadingState label="সঞ্চয়ের বিস্তারিত লোড হচ্ছে..." />
      ) : error ? (
        <ErrorState text={error} onRetry={load} />
      ) : null}

      {plan && (
        <>
          {type === "GROUP" && (
            <GroupSection
              plan={plan} details={details} money={money}
              canManage={canManage} canTxn={canTxn} canAddMember={canAddMember} closed={closed}
              orderIds={orderIds} membersById={membersById} alreadyReceived={alreadyReceived} openRounds={openRounds}
              onMoveOrder={moveOrder} onSaveOrder={saveOrder} onOpenModal={openModal}
              onRemoveMember={removeMember} onToggleSelf={toggleSelf}
            />
          )}
          {type === "FIXED" && (
            <FixedSection
              plan={plan} details={details} currency={currency} money={money}
              canManage={canManage} canTxn={canTxn} closed={closed}
              onGenerate={generateInstallments} onOpenModal={openModal}
            />
          )}
          {type === "FLEXIBLE" && (
            <FlexSection
              plan={plan} details={details} currency={currency} money={money}
              canTxn={canTxn} canManage={canManage} canManageTxn={canManageTxn} closed={closed}
              onOpenModal={openModal} onDelete={deleteFlexTxn}
            />
          )}
        </>
      )}

      <ModalPopup
        modal={modal} form={form} set={set} busy={busy}
        currency={currency} account={plan?.Account} walletId={plan?.WalletID} plan={plan}
        members={details?.members || []} openRounds={openRounds} money={money}
        alreadyReceived={alreadyReceived}
        onClose={() => (busy ? null : setModal(null))} onSubmit={submitModal}
      />
    </div>
  );
}

/* ---------------- GROUP ---------------- */

function GroupSection({ plan, details, money, canManage, canTxn, canAddMember, closed, orderIds, membersById, alreadyReceived, openRounds, onMoveOrder, onSaveOrder, onOpenModal, onRemoveMember, onToggleSelf }) {
  const group = plan.Group || {};
  const obligations = details?.obligations || [];
  const rounds = details?.rounds || [];
  const [membersOpen, setMembersOpen] = useState(false);
  const [expandedRounds, setExpandedRounds] = useState({});

  const orderedMembers = orderIds.map((id) => membersById[id]).filter(Boolean);
  const displayMembers = orderedMembers.length ? orderedMembers : (details?.members || []);
  // Display-only cycle math (see utils/savingsGroup.js). Every money movement
  // and every gate stays with the backend.
  const cycle = groupCycle({ plan, members: displayMembers, rounds });
  const runningRows = groupRoundRows({
    members: displayMembers,
    obligations,
    round: cycle.runningRoundNumber,
    contribution: cycle.contribution,
  });

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2">
        <Tile label="প্রতি রাউন্ডের মোট" value={money(cycle.perRoundTotal)} />
        <Tile label="বাকি রাউন্ড" value={String(cycle.remainingRounds)} />
        <Tile label="চলমান রাউন্ডে জমা" value={money(cycle.runningCollected)} />
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-ink-3">
        <span>কিস্তি: <b className="text-ink">{money(group.Contribution)}</b></span>
        <span>রাউন্ড: <b className="text-ink">{group.Rounds}</b></span>
        <span>সদস্য: <b className="text-ink">{group.MemberCount}</b></span>
        <span>ফ্রিকোয়েন্সি: <b className="text-ink">{group.Frequency}</b></span>
      </div>

      {canTxn && (
        <Button
          block
          variant="info"
          icon="arrow-up"
          disabled={openRounds.length === 0}
          onClick={() => onOpenModal("payout")}
        >
          পেআউট গ্রহণ
        </Button>
      )}

      {/* Members — collapsed by default so the round list stays in view. */}
      <section className="card p-3">
        <div className="flex items-center justify-between gap-2 mb-2">
          <h3 className="section-title">সদস্য ({displayMembers.length})</h3>
          <div className="flex flex-wrap justify-end gap-1.5">
            {membersOpen && canManage && orderedMembers.length > 1 && (
              <Button variant="secondary" size="sm" onClick={onSaveOrder}>
                ক্রম সংরক্ষণ
              </Button>
            )}
            {canAddMember && (
              <Button variant="ghost" size="sm" icon="plus" onClick={() => onOpenModal("add-member")}>
                যোগ
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              icon={membersOpen ? "chevron-up" : "chevron-down"}
              onClick={() => setMembersOpen((open) => !open)}
            >
              {membersOpen ? "লুকান" : "সদস্য দেখুন"}
            </Button>
          </div>
        </div>
        {membersOpen && (
          <>
            {canManage && !closed && orderedMembers.length > 0 && !orderedMembers.some((m) => m.IsSelf) && (
              <div className="card card-warning p-2.5 mb-2 flex items-start gap-2">
                <Icon name="info" className="mt-0.5 text-warning" />
                <span className="text-[13px] text-ink-2">
                  তালিকা থেকে একজন সদস্যকে <b>আমি</b> হিসেবে চিহ্নিত করুন। শুধু চিহ্নিত সদস্যের কিস্তি
                  আপনার Wallet থেকে কাটবে এবং তার পেআউট Wallet-এ যোগ হবে।
                </span>
              </div>
            )}
            {orderedMembers.length === 0 ? (
              <EmptyState icon="users" title="কোনো সদস্য নেই" />
            ) : (
              <ul className="divide-y divide-[var(--ah-border)]">
                {orderedMembers.map((m, idx) => (
                  <li key={m.MemberID} className="py-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-6 h-6 rounded-full bg-[var(--ah-surface-3)] text-ink-2 text-[12px] font-bold flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
                      <span className="text-xs font-semibold text-ink truncate">
                        {m.MemberName}
                        {m.IsSelf && <Badge tone="info" className="ms-1.5">আমি</Badge>}
                        {alreadyReceived[String(m.MemberID)] && (
                          <Badge tone="success" icon="check" className="ms-1.5">
                            গ্রহণ করেছেন
                          </Badge>
                        )}
                      </span>
                    </div>
                    {canManage && !closed && (
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => onToggleSelf(m)}
                          title="আমার অ্যাকাউন্ট হিসেবে চিহ্নিত করুন"
                          className={`h-6 px-1.5 rounded border text-[11px] font-bold ${
                            m.IsSelf
                              ? "border-[var(--ah-info)] text-[var(--ah-info)] bg-[var(--ah-info-soft)]"
                              : "border-[var(--ah-border)] text-ink-3"
                          }`}
                        >
                          আমি
                        </button>
                        <IconButton
                          icon="chevron-up"
                          label="উপরে"
                          className="w-6 h-6"
                          onClick={() => onMoveOrder(idx, -1)}
                          disabled={idx === 0}
                        />
                        <IconButton
                          icon="chevron-down"
                          label="নিচে"
                          className="w-6 h-6"
                          onClick={() => onMoveOrder(idx, 1)}
                          disabled={idx === orderedMembers.length - 1}
                        />
                        <IconButton
                          icon="pencil"
                          label="সদস্যের নাম সম্পাদনা"
                          className="w-6 h-6"
                          onClick={() => onOpenModal("edit-member", { memberId: m.MemberID, memberName: m.MemberName })}
                        />
                        <IconButton
                          icon="trash-2"
                          label="সদস্য মুছুন"
                          variant="danger"
                          className="w-6 h-6"
                          onClick={() => onRemoveMember(m)}
                        />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      {/* Running round: one card, every member, fixed-savings style. */}
      {cycle.runningRoundNumber ? (
        <section className="card p-3">
          <div className="flex items-center justify-between gap-2 mb-2">
            <div className="min-w-0">
              <h3 className="section-title">রাউন্ড {cycle.runningRoundNumber}</h3>
              {cycle.runningRound?.CollectionDate ? (
                <div className="text-[12px] text-ink-3">
                  সংগ্রহ: {fmtDate(cycle.runningRound.CollectionDate)}
                </div>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-ink-3 tnum">
                {money(cycle.runningCollected)} / {money(cycle.runningExpected)}
              </span>
              <StatusBadge status={cycle.runningRound?.Status || "OPEN"} />
            </div>
          </div>
          {runningRows.length === 0 ? (
            <EmptyState icon="users" title="কোনো সদস্য নেই" />
          ) : (
            <ul className="divide-y divide-[var(--ah-border)]">
              {runningRows.map((row) => (
                <li key={row.MemberID} className="py-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-xs font-semibold text-ink truncate">{row.MemberName}</span>
                    {row.IsSelf && <Badge tone="info">আমি</Badge>}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[12px] text-ink-3 tnum">
                      {money(row.PaidAmount)} / {money(row.RequiredAmount)}
                    </span>
                    <StatusBadge status={row.Status} />
                    {canTxn && row.RemainingAmount > 0 && (
                      <Button
                        size="sm"
                        onClick={() => onOpenModal("contribution", {
                          memberId: row.MemberID,
                          round: cycle.runningRoundNumber,
                          amount: row.RemainingAmount,
                        })}
                      >
                        পরিশোধ
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <section className="card p-3">
          <EmptyState icon="circle-check" title="সব রাউন্ড সম্পন্ন" />
        </section>
      )}

      {/* Completed rounds stay visible as collapsible history. */}
      {cycle.completedRounds.length > 0 && (
        <div className="space-y-2">
          <h3 className="section-title px-1">সম্পন্ন রাউন্ড</h3>
          {cycle.completedRounds.map((round) => {
            const roundNumber = Number(round.Round) || 0;
            const isExpanded = !!expandedRounds[roundNumber];
            const recipient = membersById[String(round.RecipientMemberID)]?.MemberName || "—";
            const rows = groupRoundRows({
              members: displayMembers,
              obligations,
              round: roundNumber,
              contribution: cycle.contribution,
            });
            return (
              <section key={round.RoundID || roundNumber} className="card p-3">
                <button
                  type="button"
                  className="w-full flex items-center justify-between gap-2 text-left"
                  onClick={() => setExpandedRounds((prev) => ({ ...prev, [roundNumber]: !isExpanded }))}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-ink">রাউন্ড {roundNumber}</div>
                    <div className="text-[12px] text-ink-3 truncate">
                      গ্রহণ: {recipient}{Number(round.PayoutAmount) > 0 ? ` · ${money(round.PayoutAmount)}` : ""}
                    </div>
                    {round.CollectionDate || round.PayoutDate ? (
                      <div className="text-[12px] text-ink-3 truncate">
                        {round.CollectionDate ? `সংগ্রহ: ${fmtDate(round.CollectionDate)}` : ""}
                        {round.CollectionDate && round.PayoutDate ? " · " : ""}
                        {round.PayoutDate ? `পেআউট: ${fmtDate(round.PayoutDate)}` : ""}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[12px] text-ink-3 tnum">
                      {money(round.CollectedAmount)} / {money(round.ExpectedAmount || cycle.perRoundTotal)}
                    </span>
                    <Badge tone="success" icon="check">পরিশোধিত</Badge>
                    <Icon name={isExpanded ? "chevron-up" : "chevron-down"} className="text-[13px] text-ink-3" />
                  </div>
                </button>
                {isExpanded && (
                  <ul className="divide-y divide-[var(--ah-border)] mt-2">
                    {rows.map((row) => (
                      <li key={row.MemberID} className="py-1.5 flex items-center justify-between gap-2 text-[13px]">
                        <span className="font-semibold text-ink truncate">
                          {row.MemberName}{row.IsSelf ? " (আমি)" : ""}
                        </span>
                        <span className="flex items-center gap-2 shrink-0">
                          <span className="text-ink-3 tnum">{money(row.PaidAmount)} / {money(row.RequiredAmount)}</span>
                          <StatusBadge status={row.Status} />
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ---------------- FIXED ---------------- */

function FixedSection({ plan, details, money, canManage, canTxn, closed, onGenerate, onOpenModal }) {
  const fixed = plan.Fixed || {};
  const summary = plan.Summary || {};
  const installments = details?.installments || [];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2">
        <Tile label="নির্ধারিত" value={money(summary.Required)} />
        <Tile label="পরিশোধিত" value={money(summary.Paid)} tone="text-success" />
        <Tile label="বাকি" value={money(summary.Balance)} tone="text-danger" />
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-ink-3">
        <span>কিস্তি: <b className="text-ink">{money(fixed.Amount)}</b></span>
        <span>মেয়াদ: <b className="text-ink">{fixed.DurationMonths} মাস</b></span>
        {fixed.DueDay ? <span>কিস্তির দিন: <b className="text-ink">{fixed.DueDay}</b></span> : null}
      </div>

      {fixed.ClosedDate && (
        <div className="card card-inset p-3 text-[13px] text-ink-2">
          <div>বন্ধের তারিখ: <b>{fmtDate(fixed.ClosedDate)}</b></div>
          {Number(fixed.ClosureAmount) > 0 && <div>ফেরত/উত্তোলন: <b>{money(fixed.ClosureAmount)}</b></div>}
          {fixed.ClosureNote && <div>নোট: {fixed.ClosureNote}</div>}
        </div>
      )}

      {!closed && (
        <div className="grid grid-cols-2 gap-2">
          {installments.length === 0 && canManage && (
            <div className="col-span-2">
              <Button block icon="list-checks" onClick={onGenerate}>
                কিস্তি তৈরি করুন
              </Button>
            </div>
          )}
          {installments.length > 0 && canManage && (
            <div className="col-span-2">
              <Button block variant="secondary" icon="lock" onClick={() => onOpenModal("close-fixed")}>
                পরিকল্পনা বন্ধ করুন
              </Button>
            </div>
          )}
        </div>
      )}

      <section className="card p-3">
        <h3 className="section-title mb-2">কিস্তি ({installments.length})</h3>
        {installments.length === 0 ? (
          <EmptyState icon="list-checks" title="কোনো কিস্তি তৈরি হয়নি" />
        ) : (
          <div className="space-y-1.5">
            {[...installments].sort((a, b) => Number(a.InstallmentNo) - Number(b.InstallmentNo)).map((it) => {
              const remaining = Math.max(0, (Number(it.RequiredAmount) || 0) - (Number(it.ActualAmount) || 0));
              return (
                <div key={it.InstallmentID} className="flex items-center justify-between gap-2 text-[13px] py-1.5 border-b border-[var(--ah-border)] last:border-0">
                  <div className="min-w-0">
                    <span className="font-semibold text-ink">কিস্তি {it.InstallmentNo}</span>
                    {it.DueDate && <span className="text-ink-3"> • {fmtDate(it.DueDate)}</span>}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-ink-3 tnum">{money(it.ActualAmount)}/{money(it.RequiredAmount)}</span>
                    <StatusBadge status={it.EffectiveStatus || it.Status} />
                    {canTxn && !closed && remaining > 0 && (
                      <Button
                        size="sm"
                        onClick={() => onOpenModal("pay-installment", { installmentId: it.InstallmentID })}
                      >
                        পরিশোধ
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

/* ---------------- FLEXIBLE ---------------- */

function FlexSection({ plan, details, money, canTxn, canManage, canManageTxn, closed, onOpenModal, onDelete }) {
  const summary = plan.Summary || {};
  const deposits = (details?.deposits || []).map((d) => ({ ...d, _kind: "deposit", _id: d.DepositID }));
  const withdrawals = (details?.withdrawals || []).map((w) => ({ ...w, _kind: "withdrawal", _id: w.WithdrawalID }));
  const txns = [...deposits, ...withdrawals].sort(compareSavingsTransactionsNewestFirst);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2">
        <Tile label="মোট জমা" value={money(summary.Deposited)} />
        <Tile label="মোট উত্তোলন" value={money(summary.Withdrawn)} />
        <Tile label="ব্যালেন্স" value={money(summary.Balance)} tone="text-success" />
      </div>

      {canTxn && (
        <div className="grid grid-cols-2 gap-2">
          <Button icon="arrow-down" onClick={() => onOpenModal("deposit")}>
            জমা দিন
          </Button>
          <Button variant="warning" icon="arrow-up" onClick={() => onOpenModal("withdraw")}>
            উত্তোলন
          </Button>
        </div>
      )}

      {canManage && !closed && (
        <Button block variant="danger" icon="lock" onClick={() => onOpenModal("close-flex")}>
          সঞ্চয় বন্ধ করুন
        </Button>
      )}

      <section className="card p-3">
        <h3 className="section-title mb-2">লেনদেন ({txns.length})</h3>
        {txns.length === 0 ? (
          <EmptyState icon="receipt" title="কোনো লেনদেন নেই" />
        ) : (
          <div className="space-y-1.5">
            {txns.map((t) => (
              <div key={t._kind + t._id} className="flex items-center justify-between gap-2 text-[13px] py-1.5 border-b border-[var(--ah-border)] last:border-0">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${
                      t._kind === "deposit"
                        ? "bg-[var(--ah-success-soft)] text-[var(--ah-success)]"
                        : "bg-[var(--ah-warning-soft)] text-[var(--ah-warning)]"
                    }`}
                  >
                    <Icon name={t._kind === "deposit" ? "arrow-down" : "arrow-up"} className="text-[11px]" />
                  </span>
                  <div className="min-w-0">
                    <div className="font-semibold text-ink">{t._kind === "deposit" ? "জমা" : "উত্তোলন"}</div>
                    <div className="text-ink-3 truncate">
                      {fmtDate(t.Date)}{t.Description ? ` • ${t.Description}` : ""}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`font-bold tnum ${
                      t._kind === "deposit" ? "text-success" : "text-warning"
                    }`}
                  >
                    {t._kind === "deposit" ? "+" : "-"}
                    {money(t.Amount)}
                  </span>
                  {canManageTxn && !closed && (
                    <IconButton
                      icon="trash-2"
                      label="লেনদেন মুছুন"
                      variant="danger"
                      className="w-6 h-6"
                      onClick={() => onDelete(t._id, t._kind === "deposit" ? "deposit" : "withdrawal")}
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/* ---------------- MODAL ---------------- */

function ModalPopup({ modal, form, set, busy, currency, walletId, plan, members, openRounds, money, alreadyReceived, onClose, onSubmit }) {
  const amountProps = amountInputProps(currency);
  if (!modal) return null;
  const kind = modal.kind;

  const titles = {
    "add-member": "সদস্য যোগ করুন",
    "edit-member": "সদস্যের নাম সম্পাদনা",
    contribution: "কিস্তি জমা",
    payout: "পেউআউট / গ্রহণ",
    "pay-installment": "কিস্তি পরিশোধ",
    "close-fixed": "পরিকল্পনা বন্ধ করুন",
    "close-flex": "সঞ্চয় বন্ধ করুন",
    deposit: "সঞ্চয়ে জমা",
    "edit-plan": "পরিকল্পনা সম্পাদনা",
    withdraw: "সঞ্চয় উত্তোলন",
  };

  const isAmount = ["contribution", "payout", "pay-installment", "deposit", "withdraw"].includes(kind);
  const showDate = kind !== "add-member" && kind !== "edit-member" && kind !== "edit-plan" && kind !== "close-fixed" && kind !== "close-flex";
  const selectedMember = (members || []).find((m) => String(m.MemberID) === String(form.memberId));
  // Non-self contribution is record-only: no wallet account needed.
  const showAccount = (isAmount || kind === "close-flex") && !(kind === "contribution" && selectedMember && !selectedMember.IsSelf);

  const availableRecipients = (members || []).filter((m) => !alreadyReceived[String(m.MemberID)] || String(m.MemberID) === String(form.recipientMemberId));
  const selectedRecipient = (members || []).find((m) => String(m.MemberID) === String(form.recipientMemberId));

  return (
    <Popup open title={titles[kind] || "সঞ্চয়"} onClose={onClose}>
      <div className="space-y-3">
        {kind === "edit-plan" && (
          <>
            <Field label="পরিকল্পনার নাম">
              <input type="text" value={form.planName || ""} onChange={(e) => set({ planName: e.target.value })} className="input" />
            </Field>
            {String(plan?.Type).toUpperCase() === "GROUP" && (
              <>
                <Field label="কিস্তির পরিমাণ (লেনদেন শুরুর আগে পরিবর্তনযোগ্য)">
                  <input type="number" step={amountProps.step} min="0" value={form.contribution || ""} onChange={(e) => set({ contribution: e.target.value })} placeholder={amountProps.placeholder} className="input" />
                </Field>
                <Field label="ফ্রিকোয়েন্সি">
                  <Select value={form.frequency} onChange={(v) => set({ frequency: v })}>
                    <option value="WEEKLY">সাপ্তাহিক</option>
                    <option value="MONTHLY">মাসিক</option>
                    <option value="YEARLY">বার্ষিক</option>
                  </Select>
                </Field>
              </>
            )}
            {String(plan?.Type).toUpperCase() === "FIXED" && (
              <>
                <Field label="কিস্তির পরিমাণ (লেনদেন শুরুর আগে পরিবর্তনযোগ্য)">
                  <input type="number" step={amountProps.step} min="0" value={form.amount || ""} onChange={(e) => set({ amount: e.target.value })} placeholder={amountProps.placeholder} className="input" />
                </Field>
                <Field label="মেয়াদ (মাস)">
                  <input type="number" min="1" max="600" value={form.durationMonths || ""} onChange={(e) => set({ durationMonths: e.target.value })} className="input" />
                </Field>
              </>
            )}
            <Field label="নোট (ঐচ্ছিক)">
              <input type="text" value={form.planNote || ""} onChange={(e) => set({ planNote: e.target.value })} className="input" />
            </Field>
            <div className="text-[12px] text-ink-3">লেনদেন শুরু হয়ে গেলে কাঠামোগত ক্ষেত্র (পরিমাণ/মেয়াদ) সার্ভার পরিবর্তন করবে না; নাম ও নোট সবসময় সম্পাদনা করা যায়।</div>
          </>
        )}

        {(kind === "add-member" || kind === "edit-member") && (
          <Field label="সদস্যের নাম">
            <input
              type="text"
              value={form.memberName || ""}
              onChange={(e) => set({ memberName: e.target.value })}
              placeholder="নাম লিখুন"
              className="input"
            />
          </Field>
        )}

        {kind === "contribution" && (
          <>
            <Field label="সদস্য">
              <Select value={form.memberId} onChange={(v) => set({ memberId: v })}>
                {(members || []).map((m) => <option key={m.MemberID} value={m.MemberID}>{m.MemberName}</option>)}
              </Select>
            </Field>
            <Field label="রাউন্ড">
              {/* The modal is only opened from the running round, so the round
                  is fixed: locking it keeps contributions sequential even
                  though the backend only range-checks the number. */}
              <input
                type="number"
                value={form.round || ""}
                readOnly
                className="input bg-[var(--ah-surface-2)] text-ink-3"
              />
            </Field>
            <div className={`text-[12px] rounded-xl p-2 ${selectedMember?.IsSelf ? "bg-[var(--ah-danger-soft)] text-[var(--ah-danger)]" : "bg-[var(--ah-surface-inset)] text-ink-2"}`}>
              {selectedMember?.IsSelf ? "এই সদস্য 'আমি' — Wallet থেকে টাকা কাটা হবে।" : "এই সদস্য 'আমি' নয় — শুধু রেকর্ড হবে, Wallet থেকে টাকা কাটা হবে না।"}
            </div>
          </>
        )}

        {kind === "payout" && (
          <>
            <Field label="রাউন্ড">
              <Select value={form.round} onChange={(v) => {
                const r = openRounds.find((x) => String(x.Round) === String(v));
                set({ round: v, amount: r ? String(r.CollectedAmount) : form.amount });
              }}>
                {openRounds.length === 0 && <option value="">কোনো খোলা রাউন্ড নেই</option>}
                {openRounds.map((r) => <option key={r.RoundID} value={String(r.Round)}>{`রাউন্ড ${r.Round} (জমা ${money(r.CollectedAmount)})`}</option>)}
              </Select>
            </Field>
            <Field label="গ্রহণকারী সদস্য">
              <Select value={form.recipientMemberId} onChange={(v) => set({ recipientMemberId: v })}>
                <option value="">সদস্য নির্বাচন করুন</option>
                {availableRecipients.map((m) => <option key={m.MemberID} value={m.MemberID}>{m.MemberName}</option>)}
              </Select>
            </Field>
            <div className={`text-[12px] rounded-xl p-2 ${selectedRecipient?.IsSelf ? "bg-[var(--ah-success-soft)] text-[var(--ah-success)]" : "bg-[var(--ah-surface-inset)] text-ink-2"}`}>
              {selectedRecipient?.IsSelf ? "গ্রহণকারী 'আমি' — টাকা Wallet-এ যোগ হবে।" : "গ্রহণকারী 'আমি' নয় — Wallet-এ টাকা যোগ হবে না, শুধু রেকর্ড হবে।"}
            </div>
          </>
        )}

        {isAmount && kind === "payout" && (
          <Field label="পরিমাণ (রাউন্ডে জমা হওয়া মোট — পরিবর্তনযোগ্য নয়)">
            <input
              type="text"
              value={money(form.amount || 0)}
              readOnly
              className="input bg-[var(--ah-surface-2)] text-ink-3 font-bold"
            />
          </Field>
        )}
        {isAmount && kind !== "payout" && (
          <Field label="পরিমাণ">
            <AmountField
              value={form.amount || ""}
              onChange={(v) => set({ amount: v })}
              currency={currency}
            />
          </Field>
        )}

        {showDate && (
          <Field label="তারিখ">
            <AppDateField value={form.date || ""} onChange={(value) => set({ date: value })} />
          </Field>
        )}

        {showAccount && (
          <Field label="Wallet Account">
            <AccountSelect walletId={walletId} value={form.account} onChange={(v) => set({ account: v })} />
          </Field>
        )}

        {kind === "contribution" && (
          <Field label="নোট (ঐচ্ছিক)">
            <input type="text" value={form.note || ""} onChange={(e) => set({ note: e.target.value })} className="input" />
          </Field>
        )}

        {(kind === "deposit" || kind === "withdraw") && (
          <Field label="বিবরণ (ঐচ্ছিক)">
            <input type="text" value={form.description || ""} onChange={(e) => set({ description: e.target.value })} className="input" />
          </Field>
        )}

        {kind === "close-fixed" && (
          <>
            <Field label="বন্ধের তারিখ">
              <AppDateField value={form.closureDate || ""} onChange={(value) => set({ closureDate: value })} />
            </Field>
            <Field label="ফেরত পরিমাণ (ঐচ্ছিক)">
              <input type="number" step={amountProps.step} min="0" value={form.closureAmount || ""} onChange={(e) => set({ closureAmount: e.target.value })} placeholder={amountProps.placeholder} className="input" />
            </Field>
            <Field label="নোট (ঐচ্ছিক)">
              <input type="text" value={form.closureNote || ""} onChange={(e) => set({ closureNote: e.target.value })} className="input" />
            </Field>
          </>
        )}

        {kind === "close-flex" && (
          <>
            <div className="text-[13px] rounded-xl bg-[var(--ah-warning-soft)] text-[var(--ah-warning)] p-2.5">
              বন্ধ করলে অবশিষ্ট সঞ্চয় ব্যালেন্স ({money(plan?.Summary?.Balance || 0)}) ওয়ালেটে ফেরত যাবে।
            </div>
            <Field label="বন্ধের তারিখ">
              <AppDateField value={form.closureDate || ""} onChange={(value) => set({ closureDate: value })} />
            </Field>
            <Field label="ফেরত পরিমাণ">
              <input type="number" step="any" min="0" value={form.closureAmount || ""} readOnly className="input bg-[var(--ah-surface-2)] text-ink-3" />
            </Field>
            <Field label="নোট (ঐচ্ছিক)">
              <input type="text" value={form.closureNote || ""} onChange={(e) => set({ closureNote: e.target.value })} className="input" />
            </Field>
          </>
        )}

        <div className="flex gap-2 pt-1">
          <Button variant="secondary" className="flex-1" onClick={onClose} disabled={busy}>
            বাতিল
          </Button>
          <Button className="flex-1" onClick={onSubmit} disabled={busy} icon={busy ? "loader-circle animate-spin" : null}>
            নিশ্চিত করুন
          </Button>
        </div>
      </div>
    </Popup>
  );
}
