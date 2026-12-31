import { useState } from "react";
import Popup from "./Popup.jsx";
import { Icon } from "../ui/Icon.jsx";

// Slim status bar shown under the app header. It is the single place that tells
// the user whether the app is offline, still sending local changes, waiting on
// a backoff retry, or has changes the server refused. Nothing here blocks work:
// the queue keeps running in the background.
const EMPTY_SUMMARY = {
  pending: 0,
  due: 0,
  failed: 0,
  nextAttemptAt: "",
  lastError: "",
  failedItems: [],
};

function clockTime(value) {
  const parsed = Date.parse(value || "");
  if (!Number.isFinite(parsed)) return "";
  return new Date(parsed).toLocaleTimeString("bn-BD", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function operationLabel(operation) {
  const labels = {
    addTransaction: "লেনদেন যোগ",
    updateTransaction: "লেনদেন সম্পাদনা",
    deleteTransaction: "লেনদেন মুছে ফেলা",
    addLoan: "ঋণ যোগ",
    updateLoan: "ঋণ সম্পাদনা",
    deleteLoan: "ঋণ মুছে ফেলা",
    addLoanRepayment: "ঋণ পরিশোধ",
    updateLoanRepayment: "ঋণ পরিশোধ সম্পাদনা",
    deleteLoanRepayment: "ঋণ পরিশোধ মুছে ফেলা",
    addWallet: "ওয়ালেট যোগ",
    updateWallet: "ওয়ালেট সম্পাদনা",
    deleteWallet: "ওয়ালেট মুছে ফেলা",
    createSavingsPlan: "সঞ্চয় পরিকল্পনা",
    updateSavingsPlan: "সঞ্চয় পরিকল্পনা সম্পাদনা",
    deleteSavingsPlan: "সঞ্চয় পরিকল্পনা মুছে ফেলা",
  };
  return labels[operation] || operation || "অজানা অপারেশন";
}

function barStyle(tone) {
  switch (tone) {
    case "danger":
      return {
        background: "rgba(225, 29, 72, 0.12)",
        color: "var(--ah-danger)",
        borderBottom: "1px solid rgba(225, 29, 72, 0.28)",
      };
    case "warning":
      return {
        background: "rgba(245, 158, 11, 0.12)",
        color: "var(--ah-warning)",
        borderBottom: "1px solid rgba(245, 158, 11, 0.25)",
      };
    case "info":
      return {
        background: "rgba(14, 116, 144, 0.12)",
        color: "var(--ah-info)",
        borderBottom: "1px solid rgba(14, 116, 144, 0.25)",
      };
    default:
      return {
        background: "var(--ah-brand-soft)",
        color: "var(--ah-brand-strong)",
        borderBottom: "1px solid var(--ah-border)",
      };
  }
}

export default function SyncStatusBar({ online = true, syncing = false, summary, lastSyncAt = "", onSync, offlineSession = false }) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const state = { ...EMPTY_SUMMARY, ...(summary || {}) };
  const hasWork = state.pending > 0 || state.failed > 0;
  const justSynced = !!lastSyncAt && Date.now() - Date.parse(lastSyncAt) < 6000;

  // Offline-password session + connectivity back + pending work: the queue
  // cannot sync until a real online login, so say exactly that instead of
  // a misleading "waiting to sync" / sync button that cannot work.
  const needsOnlineLogin = online && offlineSession && hasWork;
  if (online && !syncing && !hasWork && !justSynced) return null;

  let tone = "info";
  let icon = "refresh-cw";
  let text = "";

  if (needsOnlineLogin) {
    tone = "warning";
    icon = "circle-alert";
    text = `ইন্টারনেট ফিরেছে, কিন্তু আপনি অফলাইন সেশনে আছেন। ${state.pending + state.failed}টি পরিবর্তন সিঙ্ক করতে logout করে online login করুন — পরিবর্তনগুলো ডিভাইসে নিরাপদে থাকবে।`;
  } else if (!online) {
    tone = "warning";
    icon = "circle-alert";
    text = state.pending > 0
      ? `অফলাইন মোড — ${state.pending} টি পরিবর্তন ইন্টারনেট ফিরলে সিঙ্ক হবে।`
      : "আপনি এখন অফলাইন মোডে আছেন। সংরক্ষিত ডেটা দেখা যাবে।";
  } else if (syncing) {
    tone = "info";
    icon = "loader-circle";
    text = "সার্ভারে সিঙ্ক হচ্ছে…";
  } else if (state.failed > 0) {
    tone = "danger";
    icon = "triangle-alert";
    text = `${state.failed} টি পরিবর্তন সার্ভারে যায়নি। বিস্তারিত দেখে আবার চেষ্টা করুন।`;
  } else if (state.pending > 0) {
    tone = "info";
    icon = "database";
    const retryAt = clockTime(state.nextAttemptAt);
    text = retryAt
      ? `${state.pending} টি পরিবর্তন অপেক্ষমাণ — ${retryAt}-এ আবার চেষ্টা হবে।`
      : `${state.pending} টি পরিবর্তন সার্ভারে পাঠানোর অপেক্ষায়।`;
  } else {
    tone = "success";
    icon = "circle-check";
    text = "সব পরিবর্তন সার্ভারে সিঙ্ক হয়েছে।";
  }

  return (
    <>
      <div
        className="px-3 py-2 flex items-center gap-2 text-[13px] font-semibold"
        style={barStyle(tone)}
        role="status"
        aria-live="polite"
      >
        <Icon
          name={icon}
          className={syncing && online ? "animate-spin" : ""}
        />
        <span className="flex-1 min-w-0">{text}</span>
        {state.failed > 0 && (
          <button
            type="button"
            onClick={() => setDetailsOpen(true)}
            className="shrink-0 underline underline-offset-2"
          >
            বিস্তারিত
          </button>
        )}
        {online && hasWork && !syncing && !offlineSession && (
          <button
            type="button"
            onClick={onSync}
            className="shrink-0 px-2 py-0.5 rounded-md font-bold"
            style={{
              background: "rgba(255,255,255,.5)",
              border: "1px solid currentColor",
            }}
          >
            সিঙ্ক করুন
          </button>
        )}
      </div>

      <Popup
        open={detailsOpen}
        title="সিঙ্ক হয়নি এমন পরিবর্তন"
        onClose={() => setDetailsOpen(false)}
        maxWidth="max-w-lg"
      >
        <p className="text-[13px] text-ink-2">
          সার্ভার এই পরিবর্তনগুলো গ্রহণ করেনি, তাই সেগুলো মুছে ফেলা হয়নি। তালিকাটি
          দেখে সংশোধন করে আবার চেষ্টা করুন।
        </p>
        <div className="space-y-2 mt-3">
          {(state.failedItems || []).length === 0 && (
            <div className="text-[13px] text-ink-3">কোনো বিস্তারিত পাওয়া যায়নি।</div>
          )}
          {(state.failedItems || []).map((item) => (
            <div key={item.id} className="card-inset p-2.5">
              <div className="text-[13px] font-bold text-ink">
                {operationLabel(item.operation)}
              </div>
              <div className="text-[12px] text-ink-2 mt-0.5 break-words">
                {item.error}
                {item.code ? ` (${item.code})` : ""}
              </div>
              {item.createdAt ? (
                <div className="text-[11px] text-ink-3 mt-1">{clockTime(item.createdAt)}</div>
              ) : null}
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={() => {
            setDetailsOpen(false);
            onSync?.();
          }}
          className="btn btn-primary btn-block mt-3"
        >
          <Icon name="refresh-cw" /> আবার সিঙ্ক করুন
        </button>
      </Popup>
    </>
  );
}
