import test from "node:test";
import assert from "node:assert/strict";

import {
  toDateStr,
  fmtDate,
  fmtUpdated,
  fmtLocalDateTime,
  startOfWeekStr,
  dateInRange,
} from "../src/utils/dates.js";

test("toDateStr formats a local Date as yyyy-MM-dd", () => {
  assert.equal(toDateStr(new Date(2026, 0, 5)), "2026-01-05");
  assert.equal(toDateStr(new Date(2026, 11, 31)), "2026-12-31");
});

test("fmtDate reads yyyy-MM-dd", () => {
  assert.equal(fmtDate("2026-11-08"), "8 Nov 2026");
  assert.equal(fmtDate("2026-01-01"), "1 Jan 2026");
});

test("fmtDate passes through empty and unrecognised values", () => {
  assert.equal(fmtDate(""), "—");
  assert.equal(fmtDate(null), "—");
  assert.equal(fmtDate(undefined), "—");
  assert.equal(fmtDate("not-a-date"), "not-a-date");
  assert.equal(fmtDate("2026/11/08"), "2026/11/08");
});

test("fmtUpdated reads backend dd-MMM-yyyy HH:mm timestamps", () => {
  assert.equal(fmtUpdated("24-Sep-2026 14:30"), "24 Sep 2026");
  assert.equal(fmtUpdated("16-Oct-2026"), "16 Oct 2026");
  assert.equal(fmtUpdated("01-Jan-2025 00:00"), "01 Jan 2025");
});

test("fmtUpdated handles empty and junk", () => {
  assert.equal(fmtUpdated(""), "—");
  assert.equal(fmtUpdated(null), "—");
  assert.equal(fmtUpdated("hello"), "hello");
});

test("fmtLocalDateTime handles empty, invalid and valid values", () => {
  assert.equal(fmtLocalDateTime(""), "—");
  assert.equal(fmtLocalDateTime(null), "—");
  assert.equal(fmtLocalDateTime("not-a-date"), "not-a-date");

  const out = fmtLocalDateTime("2026-03-31T10:00:00Z");
  assert.equal(typeof out, "string");
  assert.ok(out.length > 0);
  assert.notEqual(out, "2026-03-31T10:00:00Z");
});

test("startOfWeekStr returns the Monday of the week", () => {
  // 2026-01-01 is a Thursday, so the week starts on 2025-12-29.
  assert.equal(startOfWeekStr("2026-01-01"), "2025-12-29");
  // 2025-01-05 is a Sunday and still belongs to the week of 2024-12-30.
  assert.equal(startOfWeekStr("2025-01-05"), "2024-12-30");
});

test("dateInRange handles every filter option", () => {
  const today = "2026-01-01";

  assert.equal(dateInRange("2020-01-01", null, today), true);
  assert.equal(dateInRange("2020-01-01", { option: "all" }, today), true);

  assert.equal(dateInRange("2026-01-01", { option: "today" }, today), true);
  assert.equal(dateInRange("2025-12-31", { option: "today" }, today), false);

  assert.equal(dateInRange("2025-12-29", { option: "week" }, today), true);
  assert.equal(dateInRange("2025-12-30", { option: "week" }, today), true);
  assert.equal(dateInRange("2026-01-01", { option: "week" }, today), true);
  assert.equal(dateInRange("2025-12-28", { option: "week" }, today), false);
  assert.equal(dateInRange("2026-01-02", { option: "week" }, today), false);

  assert.equal(dateInRange("2026-01-31", { option: "month" }, today), true);
  assert.equal(dateInRange("2025-12-31", { option: "month" }, today), false);

  assert.equal(dateInRange("2026-02-20", { option: "custom", from: "2026-02-01", to: "2026-02-28" }, today), true);
  assert.equal(dateInRange("2026-02-01", { option: "custom", from: "2026-02-01", to: "2026-02-28" }, today), true);
  assert.equal(dateInRange("2026-02-28", { option: "custom", from: "2026-02-01", to: "2026-02-28" }, today), true);
  assert.equal(dateInRange("2026-01-31", { option: "custom", from: "2026-02-01", to: "2026-02-28" }, today), false);
  assert.equal(dateInRange("2026-03-01", { option: "custom", from: "2026-02-01", to: "2026-02-28" }, today), false);
});
