import test from "node:test";
import assert from "node:assert/strict";

import {
  RETRY_BASE_DELAY_MS,
  RETRY_MAX_DELAY_MS,
  computeRetryDelayMs,
  computeNextAttemptAt,
  isEntryDue,
  getNextAttemptAt,
} from "../src/utils/syncBackoff.js";

test("retry delay grows exponentially and is capped", () => {
  assert.equal(computeRetryDelayMs(0), RETRY_BASE_DELAY_MS);
  assert.equal(computeRetryDelayMs(1), RETRY_BASE_DELAY_MS * 2);
  assert.equal(computeRetryDelayMs(2), RETRY_BASE_DELAY_MS * 4);
  assert.equal(computeRetryDelayMs(50), RETRY_MAX_DELAY_MS);
  assert.equal(computeRetryDelayMs(-3), RETRY_BASE_DELAY_MS);
  assert.equal(computeRetryDelayMs("not a number"), RETRY_BASE_DELAY_MS);
});

test("a queued entry is only due once its backoff timestamp has passed", () => {
  const now = Date.parse("2026-10-10T12:00:00.000Z");
  assert.equal(isEntryDue({}, now), true);
  assert.equal(isEntryDue({ nextAttemptAt: "garbage" }, now), true);
  assert.equal(isEntryDue({ nextAttemptAt: "2026-10-10T11:59:59.000Z" }, now), true);
  assert.equal(isEntryDue({ nextAttemptAt: "2026-10-10T12:00:01.000Z" }, now), false);
});

test("the next attempt is the earliest future backoff across the queue", () => {
  const entries = [
    { nextAttemptAt: "2026-10-10T12:05:00.000Z" },
    { nextAttemptAt: "2026-10-10T12:02:00.000Z" },
    { nextAttemptAt: null },
    {},
  ];
  assert.equal(getNextAttemptAt(entries), "2026-10-10T12:02:00.000Z");
  assert.equal(getNextAttemptAt([{}, { nextAttemptAt: null }]), "");
  assert.equal(getNextAttemptAt(null), "");
});

test("computeNextAttemptAt stores an ISO timestamp in the future", () => {
  const now = Date.parse("2026-10-10T12:00:00.000Z");
  const next = Date.parse(computeNextAttemptAt(2, now));
  assert.equal(next, now + computeRetryDelayMs(2));
  assert.ok(next > now);
});
