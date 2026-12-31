// Date helpers shared across the whole app.
//
// These used to live in utils/loan.js even though loans were only one of their
// callers. They are pure functions with no React and no app-state dependency, so
// they can be unit tested with `node --test`.
//
// Two date shapes exist in this app:
//   - "yyyy-MM-dd" for stored dates and <input type="date">
//   - "dd-MMM-yyyy HH:mm" for backend "now" timestamps (see nowStr() in
//     backend/Database.gs)
// fmtDate() reads the first shape; fmtUpdated() reads the second.

export function toDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function todayStr() {
  return toDateStr(new Date());
}

export function fmtDate(str) {
  if (!str) return "—";
  const parts = String(str).split("-");
  if (parts.length !== 3) return str;
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  if (Number.isNaN(d.getTime())) return str;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Server "now" timestamps are stored as "dd-MMM-yyyy HH:mm" (e.g.
// "24-Sep-2026 14:30"). Loan and savings cards display them like a date
// ("24 Sep 2026") without the time.
export function fmtUpdated(ts) {
  if (!ts) return "—";
  const s = String(ts).trim();
  const d = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})/.exec(s);
  if (d) return `${d[1]} ${d[2]} ${d[3]}`;
  const when = new Date(s);
  if (!Number.isNaN(when.getTime())) return `${when.getDate()} ${MONTHS_SHORT[when.getMonth()]} ${when.getFullYear()}`;
  return s;
}

// ISO/local datetime strings ("Synced At", "Saved Locally") shown in the
// transaction detail sheet. Kept here so no component reaches for
// toLocaleString directly.
export function fmtLocalDateTime(value) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString("bn-BD");
}

export function startOfWeekStr(today) {
  const t = today ? new Date(today + "T00:00:00") : new Date();
  const day = t.getDay();
  const diff = day === 0 ? 6 : day - 1;
  t.setDate(t.getDate() - diff);
  return toDateStr(t);
}

export function dateInRange(dateStr, range, today) {
  if (!range || range.option === "all" || !range.option) return true;
  const t = today || todayStr();
  if (range.option === "today") return dateStr === t;
  if (range.option === "week") return dateStr >= startOfWeekStr(t) && dateStr <= t;
  if (range.option === "month") return String(dateStr || "").slice(0, 7) === t.slice(0, 7);
  if (range.option === "custom") {
    if (range.from && dateStr < range.from) return false;
    if (range.to && dateStr > range.to) return false;
    return true;
  }
  return true;
}
