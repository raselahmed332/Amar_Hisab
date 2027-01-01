import { useEffect, useState } from "react";

// Cache-first loading shared by the Loan, Savings and Shop dashboards: show
// the encrypted cached data instantly (loading off, updating indicator on),
// then refresh behind it. A failed refresh only surfaces an error when there
// was no cache to show; with cache the stale data stays and no error shows.
//
// The three pages were NOT identical, and those differences are explicit
// options here rather than being normalised away:
// - Loan/Savings fire cache and network in parallel and guard every handler
//   with an `active` flag cleared on cleanup/deps change (guarded, default).
//   Shop awaits the cache before fetching (sequential), has no active guard
//   (its loader is also called from submit/retry), and reloads by calling
//   the loader again instead of bumping a refresh key.
// - Savings/Shop settle loading/updating in a finally; Loan settles at the
//   end of its then/catch handlers (settleInFinally: false, the default).
// - Initial loading/error differ per page (initialLoading/initialError, the
//   latter also being the value the error resets to on each load), Savings
//   does not load at all without a user (enabled), and each page keeps its
//   own cache-acceptance test, payload handling and error messages in the
//   callbacks. applyFresh may throw (Shop turns a non-SUCCESS response into
//   an Error); that routes to onFreshError exactly as a rejected fetch did.
//
// Callbacks are read from the render that started the load — never from a
// latest-ref — matching the closure each page's effect/loader used to have.
export function runCacheFirst({
  guarded = true,
  sequential = false,
  settleInFinally = false,
  resetError,
  setLoading,
  setUpdating,
  setError,
  loadCached,
  hasCached,
  applyCached,
  loadFresh,
  applyFresh,
  onFreshError,
}) {
  let active = true;
  let hasCache = false;
  setLoading(true);
  setError(resetError);
  const context = () => ({ hasCache, setError });
  const settle = () => {
    setLoading(false);
    setUpdating(false);
  };
  const applyCachedResult = (cached) => {
    if ((guarded && !active) || !hasCached(cached)) return;
    hasCache = true;
    applyCached(cached);
    setLoading(false);
    setUpdating(true);
  };

  if (sequential) {
    const promise = (async () => {
      try {
        applyCachedResult(await loadCached());
      } catch { /* cache is best-effort */ }
      try {
        const response = await loadFresh();
        if (!guarded || active) applyFresh(response, context());
      } catch (error) {
        if (!guarded || active) onFreshError(error, context());
      } finally {
        if (!guarded || active) settle();
      }
    })();
    return { promise, cancel: () => { active = false; } };
  }

  loadCached().then(applyCachedResult).catch(() => {});
  const fresh = loadFresh();
  if (settleInFinally) {
    fresh
      .then((res) => { if (active) applyFresh(res, context()); })
      .catch((err) => { if (active) onFreshError(err, context()); })
      .finally(() => { if (active) settle(); });
  } else {
    fresh
      .then((res) => {
        if (!active) return;
        applyFresh(res, context());
        settle();
      })
      .catch((err) => {
        if (!active) return;
        onFreshError(err, context());
        settle();
      });
  }
  return { promise: undefined, cancel: () => { active = false; } };
}

export function useCacheFirst(options) {
  const {
    deps = [],
    enabled = true,
    initialLoading,
    initialError,
    sequential = false,
  } = options;
  const [loading, setLoading] = useState(initialLoading);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState(initialError);
  const [refreshKey, setRefreshKey] = useState(0);

  const load = () => runCacheFirst({
    ...options,
    resetError: initialError,
    setLoading,
    setUpdating,
    setError,
  }).promise;

  useEffect(() => {
    if (!enabled) return undefined;
    if (sequential) {
      void load();
      return undefined;
    }
    const { cancel } = runCacheFirst({
      ...options,
      resetError: initialError,
      setLoading,
      setUpdating,
      setError,
    });
    return cancel;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, refreshKey]);

  const reload = sequential ? load : () => setRefreshKey((k) => k + 1);
  return { loading, updating, error, reload };
}
