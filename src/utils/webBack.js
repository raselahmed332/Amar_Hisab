
export function lockPageScroll(locked) {
  if (typeof document === "undefined") return;
  const body = document.body;
  if (!body) return;
  if (locked) {
    const count = Number(body.dataset.ahScrollLock || "0") + 1;
    body.dataset.ahScrollLock = String(count);
    body.style.overflow = "hidden";
  } else {
    const count = Math.max(0, Number(body.dataset.ahScrollLock || "0") - 1);
    if (count === 0) {
      delete body.dataset.ahScrollLock;
      body.style.overflow = "";
    } else {
      body.dataset.ahScrollLock = String(count);
    }
  }
}
export function pushBackHandler(handler) {
  // Web: handled by UI state; return no-op disposer.
  return () => {};
}
