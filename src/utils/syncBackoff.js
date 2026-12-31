// Retry backoff for the offline sync queue.
//
// Kept as pure functions (no IndexedDB, no timers) so both the queue writer
// (offlineDb.js) and the drain loop (syncEngine.js) can share exact semantics
// and so the policy can be unit tested with `node --test`.
//
// Policy: 15s, 30s, 60s, 120s, ... capped at 5 minutes. The attempt counter is
// stored on the queue entry, so backoff survives an app restart.

export const RETRY_BASE_DELAY_MS = 15 * 1000;
export const RETRY_MAX_DELAY_MS = 5 * 60 * 1000;

export function computeRetryDelayMs(attempts = 0) {
  const count = Math.max(0, Math.floor(Number(attempts) || 0));
  const grown = RETRY_BASE_DELAY_MS * Math.pow(2, Math.min(count, 12));
  if (!Number.isFinite(grown)) return RETRY_MAX_DELAY_MS;
  return Math.min(RETRY_MAX_DELAY_MS, grown);
}

export function computeNextAttemptAt(attempts = 0, now = Date.now()) {
  return new Date(now + computeRetryDelayMs(attempts)).toISOString();
}

// An entry with no (or malformed) nextAttemptAt is due immediately, which keeps
// entries queued by older builds replayable.
export function isEntryDue(entry, now = Date.now()) {
  const next = Date.parse(entry && entry.nextAttemptAt ? entry.nextAttemptAt : "");
  if (!Number.isFinite(next)) return true;
  return next <= now;
}

// The earliest future nextAttemptAt across the entries, or "" when none is
// waiting on backoff. Used by the UI to schedule the next automatic drain.
export function getNextAttemptAt(entries) {
  let earliest = "";
  (entries || []).forEach((entry) => {
    const next = Date.parse(entry && entry.nextAttemptAt ? entry.nextAttemptAt : "");
    if (!Number.isFinite(next)) return;
    if (!earliest || next < Date.parse(earliest)) {
      earliest = new Date(next).toISOString();
    }
  });
  return earliest;
}
