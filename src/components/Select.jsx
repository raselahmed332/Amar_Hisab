import { Icon } from "../ui/Icon.jsx";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// The option list is rendered into document.body through a portal. A plain
// absolutely-positioned menu is clipped by any ancestor with overflow:hidden/
// auto (Settings cards, Popup modals, the report scroll container) and pushed
// off-screen near the viewport edge. Fixed positioning + measuring the trigger
// solves both: the menu is not inside the clipping ancestor, and it can flip
// above the trigger when there is not enough room below.
const MENU_MAX_HEIGHT = 240; // 15rem, same cap the CSS used
const VIEWPORT_GAP = 8;

export default function Select({
  value,
  onChange,
  children,
  className = "",
  triggerClassName = "",
  menuClassName = "",
  disabled = false,
  "aria-label": ariaLabel,
  ...props
}) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [menuStyle, setMenuStyle] = useState(null);
  const ref = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  // Measure the trigger and decide where the fixed menu goes. Prefer opening
  // downward; flip up when the space below is too small and the space above is
  // larger. The menu never extends past the visible viewport and keeps its own
  // vertical scroll (the .select-menu class still supplies overflow:auto).
  const position = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - VIEWPORT_GAP;
    const above = rect.top - VIEWPORT_GAP;
    const openUp = below < Math.min(MENU_MAX_HEIGHT, 160) && above > below;
    const maxHeight = Math.max(96, Math.min(MENU_MAX_HEIGHT, openUp ? above : below));
    const next = {
      left: Math.min(Math.max(rect.left, VIEWPORT_GAP), window.innerWidth - rect.width - VIEWPORT_GAP),
      width: rect.width,
      maxHeight,
    };
    if (openUp) {
      next.bottom = window.innerHeight - rect.top + 4;
    } else {
      next.top = rect.bottom + 4;
    }
    setMenuStyle(next);
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    position();
  }, [open, position]);

  useEffect(() => {
    if (!open) return undefined;
    const handler = (e) => {
      const inTrigger = ref.current && ref.current.contains(e.target);
      const inMenu = menuRef.current && menuRef.current.contains(e.target);
      if (!inTrigger && !inMenu) {
        setOpen(false);
        setHighlight(-1);
      }
    };
    // pointerdown covers mouse and touch; no separate touch listener is needed.
    document.addEventListener("pointerdown", handler);
    // Reposition on scroll (capture catches scrolled ancestors too) and resize.
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    return () => {
      document.removeEventListener("pointerdown", handler);
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
    };
  }, [open, position]);

  useEffect(() => {
    if (!disabled) return;
    setOpen(false);
    setHighlight(-1);
  }, [disabled]);

  const options = [];
  let label = "";
  const walk = (node) => {
    if (!node) return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node?.type === "option") {
      const val = node.props.value ?? node.props.children;
      options.push({ value: val, label: node.props.children });
      if (val === value) label = node.props.children;
    }
    if (node?.props?.children) walk(node.props.children);
  };
  walk(children);

  const selectOption = (opt) => {
    onChange(opt.value);
    setOpen(false);
    setHighlight(-1);
  };

  const openAtCurrent = () => {
    const idx = options.findIndex((o) => o.value === value);
    setOpen(true);
    setHighlight(idx >= 0 ? idx : 0);
  };

  const handleKeyDown = (e) => {
    if (disabled || options.length === 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        openAtCurrent();
        return;
      }
      setHighlight((h) => (e.key === "ArrowDown"
        ? (h + 1) % options.length
        : (h - 1 + options.length) % options.length));
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (open && highlight >= 0 && options[highlight]) {
        selectOption(options[highlight]);
      } else if (!open) {
        openAtCurrent();
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      setHighlight(-1);
    }
  };

  // Keep the keyboard-highlighted row visible inside a scrolling menu.
  useEffect(() => {
    if (!open || !menuRef.current || highlight < 0) return;
    const row = menuRef.current.children[highlight];
    if (row && typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ block: "nearest" });
    }
  }, [highlight, open]);

  return (
    <div ref={ref} className={`relative ${className}`} {...props} onKeyDown={handleKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          if (open) {
            setOpen(false);
            setHighlight(-1);
          } else {
            openAtCurrent();
          }
        }}
        aria-haspopup="listbox"
        aria-expanded={open ? "true" : "false"}
        aria-label={ariaLabel}
        className={`select-trigger ${triggerClassName}`}
      >
        <span className="truncate">{label || "Select..."}</span>
        <Icon name="chevron-down" className={`text-[12px] text-ink-3 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && menuStyle && createPortal(
        <div
          ref={menuRef}
          role="listbox"
          className={`select-menu ${menuClassName}`}
          style={{
            position: "fixed",
            zIndex: 90,
            marginTop: 0,
            left: menuStyle.left,
            width: menuStyle.width,
            maxHeight: menuStyle.maxHeight,
            top: menuStyle.top,
            bottom: menuStyle.bottom,
          }}
        >
          {options.map((opt, i) => (
            <button
              key={i}
              type="button"
              role="option"
              aria-selected={opt.value === value ? "true" : "false"}
              onMouseEnter={() => setHighlight(i)}
              onClick={() => selectOption(opt)}
              className={`select-option ${i === highlight || opt.value === value ? "select-option-active" : ""}`}
            >
              {opt.label}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}
