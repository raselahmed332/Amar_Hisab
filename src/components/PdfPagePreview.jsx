import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../ui/Icon.jsx";

const MIN_SCALE = 1;
const MAX_SCALE = 4;
const STEP = 0.5;

function touchDistance(touches) {
  const [a, b] = touches;
  const dx = a.clientX - b.clientX;
  const dy = a.clientY - b.clientY;
  return Math.hypot(dx, dy) || 1;
}

function clampScale(value) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
}

// Preview for the rasterised statement pages used by the native shell (the
// Android WebView cannot reliably render a PDF blob in an <iframe>). Images are
// laid out at width = scale × container, so after zooming the container's own
// scrolling still works for both axes.
//
// Touch rules:
//   * two fingers -> pinch zoom, page movement suppressed;
//   * one finger  -> the container's normal pan/scroll is untouched.
// Pinch handling uses non-passive native listeners because React's synthetic
// touch handlers are passive and cannot preventDefault().
export default function PdfPagePreview({ urls, filename, className = "" }) {
  const containerRef = useRef(null);
  const pinchRef = useRef(null);
  const scaleRef = useRef(1);
  const [scale, setScale] = useState(1);

  const applyScale = useCallback((next) => {
    const clamped = clampScale(next);
    scaleRef.current = clamped;
    setScale(clamped);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;

    const onTouchStart = (event) => {
      if (event.touches.length !== 2) return;
      // A second finger landed: remember the starting distance/zoom. Setting
      // touch-action none here only affects the current gesture, so ordinary
      // one-finger scrolling after lifting the fingers keeps working.
      pinchRef.current = {
        distance: touchDistance(event.touches),
        scale: scaleRef.current,
      };
      el.style.touchAction = "none";
    };

    const onTouchMove = (event) => {
      if (event.touches.length !== 2 || !pinchRef.current) return;
      event.preventDefault();
      const ratio = touchDistance(event.touches) / pinchRef.current.distance;
      const next = clampScale(pinchRef.current.scale * ratio);
      scaleRef.current = next;
      setScale(next);
    };

    const endPinch = (event) => {
      if (event.touches.length >= 2) return;
      pinchRef.current = null;
      // Restore the inline value from the style prop so one-finger panning keeps
      // working exactly as it did before the pinch gesture.
      el.style.touchAction = "pan-x pan-y";
    };

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", endPinch);
    el.addEventListener("touchcancel", endPinch);
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", endPinch);
      el.removeEventListener("touchcancel", endPinch);
    };
  }, []);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] text-ink-3">
          <Icon name="search" className="me-1" />দুই আঙুলে জুম করুন
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="icon-btn"
            aria-label="Zoom out"
            disabled={scale <= MIN_SCALE}
            onClick={() => applyScale(scale - STEP)}
          >
            <Icon name="minus" className="text-[13px]" />
          </button>
          <button
            type="button"
            className="text-[12px] font-bold tnum text-ink-2 min-w-[42px] text-center"
            aria-label="Reset zoom"
            onClick={() => applyScale(1)}
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Zoom in"
            disabled={scale >= MAX_SCALE}
            onClick={() => applyScale(scale + STEP)}
          >
            <Icon name="plus" className="text-[13px]" />
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        className={`w-full max-h-[55vh] overflow-auto overscroll-contain rounded-xl border border-[var(--ah-border)] bg-[var(--ah-surface-3)] ${className}`}
        style={{ touchAction: "pan-x pan-y" }}
      >
        <div style={{ width: `${scale * 100}%`, maxWidth: scale > 1 ? "none" : "100%" }}>
          {urls.map((url, index) => (
            <div key={url} className="bg-white">
              {index > 0 ? <p className="px-3 py-1 text-center text-[12px] text-ink-3">Page {index + 1}</p> : null}
              <img
                src={url}
                alt={`${filename} page ${index + 1}`}
                className="block h-auto w-full"
                draggable={false}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
