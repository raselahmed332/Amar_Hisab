import { useEffect, useState } from "react";
import { Icon } from "./Icon.jsx";
import Popup from "../components/Popup.jsx";
import { toDateStr } from "../utils/dates.js";
import { amountInputProps } from "../utils/currency.js";
// ---------------- SHARED UI PRIMITIVES ----------------
//
// One implementation of every recurring visual element. Every screen is built
// from these so the app cannot drift into two different card styles, two
// different buttons or two different empty states.
//
// All of them are presentational: they never talk to the API, never own
// business state and never change the meaning of a value. Data always comes in
// as props from the page that owns it.

function Spinner({ className = "" }) {
  return <div className={`spinner ${className}`} />;
}

// Circular tile holding an initial or an icon. `size` is the width/height
// utility pair and `className` carries everything else the screen already
// had (background, text size/weight, shrink, border...), so migrating a
// hand-rolled circle keeps its exact class set. `as` preserves span vs div.
export function Avatar({ as: Tag = "div", size = "w-10 h-10", className = "", style, children, ...rest }) {
  return (
    <Tag
      className={`${size} rounded-full flex items-center justify-center${className ? ` ${className}` : ""}`}
      style={style}
      {...rest}
    >
      {children}
    </Tag>
  );
}

export function LoadingState({ label = "লোড হচ্ছে..." }) {
  return (
    <div role="status" aria-label={label}>
      <div className="space-y-2.5" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className="skeleton-card">
            <div className="skeleton-line" style={{ width: "45%" }} />
            <div className="skeleton-line mt-2.5" style={{ width: "75%" }} />
            <div className="skeleton-line mt-2.5" style={{ width: "30%" }} />
          </div>
        ))}
      </div>
      <div className="empty-title text-center mt-3">{label}</div>
    </div>
  );
}

// Compact loading row for dense cards (settings managers, inline lists) where
// the full-page LoadingState would be too tall.
export function InlineLoading({ label = "লোড হচ্ছে..." }) {
  return (
    <div className="flex items-center justify-center gap-2 py-4 text-[13px] text-ink-3">
      <Icon name="loader-circle" className="text-[12px]" /> {label}
    </div>
  );
}

// Small background-refresh hint shown while cached data is already on screen.
export function UpdatingIndicator() {
  return (
    <div className="flex w-full items-center justify-center gap-2 py-1 text-center text-[16px] font-semibold text-[var(--ah-brand)]" role="status">
      <Icon name="refresh-cw" className="animate-spin text-[16px]" /> আপডেট হচ্ছে…
    </div>
  );
}

export function EmptyState({ icon = "inbox", title, text, action }) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon name={icon} />
      </div>
      <div className="empty-title">{title}</div>
      {text ? <div className="empty-text">{text}</div> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

// Compact empty row for dense cards, matching InlineLoading.
export function InlineEmptyState({ icon = "inbox", children }) {
  return (
    <div className="flex flex-col items-center gap-1.5 py-4 text-center">
      <Avatar
        size="w-8 h-8"
        style={{ background: "var(--ah-surface-3)", color: "var(--ah-text-3)" }}
      >
        <Icon name={icon} className="text-[12px]" />
      </Avatar>
      <p className="text-[13px] text-ink-3">{children}</p>
    </div>
  );
}

export function ErrorState({ title = "কিছু একটা সমস্যা হয়েছে", text, onRetry }) {
  return (
    <div className="empty">
      <div className="empty-icon" style={{ color: "var(--ah-danger)" }}>
        <Icon name="triangle-alert" />
      </div>
      <div className="empty-title">{title}</div>
      {text ? <div className="empty-text">{text}</div> : null}
      {onRetry ? (
        <button type="button" className="btn btn-secondary btn-sm mt-4" onClick={onRetry}>
          <Icon name="rotate-cw" /> আবার চেষ্টা করুন
        </button>
      ) : null}
    </div>
  );
}

// --- Surfaces ---------------------------------------------------------------

export function Card({
  as: Tag = "div",
  variant = "card",
  className = "",
  children,
  ...rest
}) {
  return (
    <Tag className={`${variant} ${className}`} {...rest}>
      {children}
    </Tag>
  );
}

// A card with a title row. `action` is rendered on the right of the header.
//
// Two header treatments exist because two screens legitimately look different:
// the default (inline title) and the settings variant (`tone` + `count`), which
// uses an icon tile and a count pill. Both live here so a screen never has to
// redefine the card.
export function SectionCard({
  title,
  subtitle,
  icon,
  action,
  tone,
  count,
  className = "",
  bodyClassName = "p-4",
  children,
  ...rest
}) {
  if (tone) {
    const colors = toneStyle(tone);
    return (
      <section className={`card overflow-hidden ${className}`} {...rest}>
        <header className="flex items-center gap-2.5 px-3.5 py-3">
          <div
            className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
            style={{ background: colors.background, color: colors.color }}
          >
            <Icon name={icon} className="text-xs" />
          </div>
          <div className="min-w-0 flex-1">
            <h4 className="text-sm font-bold text-ink leading-tight truncate">{title}</h4>
            {subtitle && <p className="text-[13px] text-ink-3 leading-tight mt-0.5">{subtitle}</p>}
          </div>
          {typeof count === "number" && (
            <span className="shrink-0 text-[12px] font-bold px-2 py-0.5 rounded-full bg-[var(--ah-surface-3)] text-ink-2 tabular-nums">
              {count}
            </span>
          )}
        </header>
        <div className="border-t border-[var(--ah-border)] p-3.5 space-y-3">{children}</div>
      </section>
    );
  }

  return (
    <section className={`card ${className}`} {...rest}>
      {title || action ? (
        <header className="flex items-start justify-between gap-3 px-4 pt-4 pb-3">
          <div className="min-w-0">
            <h2 className="section-title flex items-center gap-2">
              {icon ? <Icon name={icon} className="text-brand" /> : null}
              {title}
            </h2>
            {subtitle ? <p className="section-sub mt-0.5">{subtitle}</p> : null}
          </div>
          {action ? <div className="shrink-0">{action}</div> : null}
        </header>
      ) : null}
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

// --- Buttons ----------------------------------------------------------------

const BUTTON_VARIANTS = {
  primary: "btn-primary",
  secondary: "btn-secondary",
  ghost: "btn-ghost",
  danger: "btn-danger",
  success: "btn-success",
};

export function Button({
  variant = "primary",
  size,
  icon,
  iconRight,
  block,
  className = "",
  children,
  type = "button",
  ...rest
}) {
  const cls = [
    "btn",
    BUTTON_VARIANTS[variant] || BUTTON_VARIANTS.primary,
    size === "sm" ? "btn-sm" : "",
    block ? "btn-block" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button type={type} className={cls} {...rest}>
      {icon ? <Icon name={icon} /> : null}
      {children}
      {iconRight ? <Icon name={iconRight} /> : null}
    </button>
  );
}

export function IconButton({
  icon,
  label,
  variant = "default",
  className = "",
  ...rest
}) {
  const cls = [
    "icon-btn",
    variant === "danger" ? "icon-btn-danger" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button type="button" className={cls} aria-label={label} title={label} {...rest}>
      <Icon name={icon} />
    </button>
  );
}

// The primary action of a form. While `busy` the idle icon is replaced by the
// spinner and, when `busyLabel` is given, the label swaps to it; a static
// label is just children with no busyLabel. `icon={null}` means no idle icon
// (the spinner still shows while busy). `type` and `className` are passed
// through verbatim with no defaults invented here beyond the common
// btn-primary block look, so each form keeps the exact button it had.
export function SubmitButton({
  busy,
  busyLabel,
  icon = "save",
  className = "btn btn-primary btn-block",
  type,
  children,
  ...rest
}) {
  const shownIcon = busy ? "loader-circle" : icon;
  return (
    <button type={type} className={className} {...rest}>
      {shownIcon ? <Icon name={shownIcon} /> : null}
      {busy && busyLabel !== undefined ? busyLabel : children}
    </button>
  );
}

// --- Form fields ------------------------------------------------------------

// `htmlFor`/`labelClassName` carry the label attributes a hand-rolled field
// already had (a linked label, the "label.5" type heading, the profile
// sheet's small bold label) verbatim, and an empty wrapper className omits
// the attribute entirely, so migrating `<div><label className="label">…`
// keeps the exact DOM. `as`/`labelAs` likewise carry the wrapping
// <label className="block"><span className="label">… fields and the
// span-labelled fields verbatim. Error/hint markup is unchanged; callers
// whose error was a div.err keep rendering <ErrorText> as a child instead
// of `error`.
export function Field({ label, error, hint, children, className = "", htmlFor, labelClassName = "label", as: Tag = "div", labelAs: LabelTag = "label" }) {
  return (
    <Tag className={className || undefined}>
      {label ? <LabelTag className={labelClassName} htmlFor={htmlFor}>{label}</LabelTag> : null}
      {children}
      {error ? (
        <p className="err">
          <Icon name="circle-alert" />
          {error}
        </p>
      ) : hint ? (
        <p className="hint">{hint}</p>
      ) : null}
    </Tag>
  );
}

// className is the suffix after the shared "input" class, joined with single
// spaces: no suffix renders exactly class="input", so a hand-rolled
// <input className="input …"> migrates without changing its class list.
export function Input({ className = "", invalid, ...rest }) {
  return (
    <input
      className={["input", invalid ? "input-invalid" : "", className].filter(Boolean).join(" ")}
      {...rest}
    />
  );
}

// Textarea counterpart of Input. `className` is the full class string,
// verbatim (default "textarea"): one form's note field deliberately uses
// class="input" and must keep it.
export function Textarea({ className = "textarea", ...rest }) {
  return <textarea className={className} {...rest} />;
}

// Search field with the magnifier pinned inside the left edge. `className`
// is the input's full class string and `wrapperClassName` the positioning
// wrapper's, both verbatim: screens differ (pl-8 vs pl-9, a flex-1 wrapper
// beside a filter button) and those differences are kept, not normalized.
// `type` is likewise only rendered when the caller passes it.
export function SearchBox({
  value,
  onChange,
  placeholder,
  className = "input pl-9",
  wrapperClassName = "relative",
  type,
  ...rest
}) {
  return (
    <div className={wrapperClassName}>
      <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-3 text-xs" />
      <input
        type={type}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        className={className}
        {...rest}
      />
    </div>
  );
}

// Inline validation message used under a field.
export function ErrorText({ msg }) {
  return msg ? (
    <div className="err">
      <Icon name="circle-alert" />
      {msg}
    </div>
  ) : null;
}

// Label/value cell used by detail sheets.
export function DetailCell({ label, value, full }) {
  return (
    <div className={full ? "col-span-2" : ""}>
      <div className="section-sub uppercase tracking-wide">{label}</div>
      <div className="text-[13px] font-semibold text-ink mt-0.5 break-words">{value}</div>
    </div>
  );
}

function toCalendarDate(dateStr) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr))) return null;
  const [year, month, day] = String(dateStr).split("-").map(Number);
  const d = new Date(year, month - 1, day);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Sunday-first grid: getDay() already returns 0 for Sunday, so no offset is
// applied. All date maths uses local calendar parts, so leap years and month
// lengths are handled by the Date constructor.
function monthGrid(date) {
  const first = new Date(date.getFullYear(), date.getMonth(), 1);
  const monthStart = new Date(first.getFullYear(), first.getMonth(), 1);
  const monthEnd = new Date(first.getFullYear(), first.getMonth() + 1, 0);
  const startWeekday = monthStart.getDay();
  const daysInMonth = monthEnd.getDate();
  const totalCells = Math.ceil((startWeekday + daysInMonth) / 7) * 7;
  const cells = [];
  for (let i = 0; i < totalCells; i += 1) {
    const dayNumber = i - startWeekday + 1;
    const candidate = new Date(first.getFullYear(), first.getMonth(), dayNumber);
    cells.push(candidate);
  }
  return cells;
}

export function AppDateField({
  value,
  onChange,
  label,
  placeholder = "তারিখ নির্বাচন করুন",
  className = "",
  disabled = false,
  min,
  max,
}) {
  const [open, setOpen] = useState(false);
  const [viewMonth, setViewMonth] = useState(() => {
    const base = value ? toCalendarDate(value) : new Date();
    return new Date(base?.getFullYear() ?? new Date().getFullYear(), base?.getMonth() ?? new Date().getMonth(), 1);
  });

  useEffect(() => {
    if (!value) return;
    const parsed = toCalendarDate(value);
    if (parsed) {
      setViewMonth(new Date(parsed.getFullYear(), parsed.getMonth(), 1));
    }
  }, [value]);

  const current = value ? toCalendarDate(value) : null;
  const labelText = current
    ? current.toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" })
    : placeholder;

  const pickDate = (nextDate) => {
    if (!nextDate || !onChange) return;
    const next = toDateStr(nextDate);
    if (min && next < min) return;
    if (max && next > max) return;
    onChange(next);
    setOpen(false);
  };

  const calendarDays = monthGrid(viewMonth);
  const weekdayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  return (
    <div className={className}>
      {label ? <label className="label">{label}</label> : null}
      <button
        type="button"
        disabled={disabled}
        className="input w-full flex items-center justify-between gap-2 text-left disabled:opacity-60 disabled:cursor-not-allowed"
        onClick={() => !disabled && setOpen(true)}
      >
        <span className={current ? "text-ink" : "text-ink-3"}>{labelText}</span>
        <Icon name="calendar-days" className="text-[14px] text-ink-3" />
      </button>

      <Popup open={open} title={label || "তারিখ নির্বাচন"} onClose={() => setOpen(false)} maxWidth="max-w-xs">
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1))}
              className="icon-btn"
              aria-label="Previous month"
            >
              <Icon name="chevron-left" />
            </button>
            <div className="text-[15px] font-bold text-ink">
              {viewMonth.toLocaleDateString("en-US", { month: "long", year: "numeric" })}
            </div>
            <button
              type="button"
              onClick={() => setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1))}
              className="icon-btn"
              aria-label="Next month"
            >
              <Icon name="chevron-right" />
            </button>
          </div>

          <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-bold uppercase tracking-wide text-ink-3">
            {weekdayNames.map((day) => (
              <div key={day} className="py-0.5">{day}</div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1">
            {calendarDays.map((dayDate, index) => {
              const sameMonth = dayDate.getMonth() === viewMonth.getMonth();
              const isSelected = current && dayDate.getFullYear() === current.getFullYear() && dayDate.getMonth() === current.getMonth() && dayDate.getDate() === current.getDate();
              const isToday = dayDate.toDateString() === new Date().toDateString();
              const disabledDay = Boolean(min && toDateStr(dayDate) < min) || Boolean(max && toDateStr(dayDate) > max);

              return (
                <button
                  key={`${dayDate.getFullYear()}-${dayDate.getMonth()}-${dayDate.getDate()}-${index}`}
                  type="button"
                  disabled={disabledDay}
                  onClick={() => pickDate(dayDate)}
                  className={[
                    "w-8 h-8 mx-auto rounded-lg text-[12px] font-semibold transition-colors",
                    sameMonth ? "text-ink" : "text-ink-3 opacity-60",
                    isSelected ? "bg-[var(--ah-brand)] text-white shadow-sm" : "hover:bg-[var(--ah-surface-2)]",
                    isToday && !isSelected ? "ring-1 ring-[var(--ah-brand)] ring-inset" : "",
                    disabledDay ? "opacity-35 cursor-not-allowed hover:bg-transparent" : "",
                  ].filter(Boolean).join(" ")}
                >
                  {dayDate.getDate()}
                </button>
              );
            })}
          </div>

          <div className="flex justify-end gap-2 pt-0.5">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(false)}>
              বন্ধ করুন
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                const today = new Date();
                pickDate(today);
              }}
            >
              আজ
            </button>
          </div>
        </div>
      </Popup>
    </div>
  );
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

// Month-only picker. Replaces the native <input type="month"> so the control
// looks and behaves the same as the custom date picker on every platform.
// All 12 months are shown at once; selecting one closes the popup immediately.
export function AppMonthField({
  value,
  onChange,
  label,
  placeholder = "মাস নির্বাচন করুন",
  className = "",
  disabled = false,
}) {
  const [open, setOpen] = useState(false);
  const text = String(value || "");
  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(text);
  const selectedYear = valid ? Number(text.slice(0, 4)) : null;
  const selectedMonth = valid ? Number(text.slice(5, 7)) - 1 : null;
  const [viewYear, setViewYear] = useState(selectedYear || new Date().getFullYear());

  useEffect(() => {
    if (selectedYear) setViewYear(selectedYear);
  }, [selectedYear]);

  const labelText = valid
    ? `${MONTH_NAMES[selectedMonth]} ${selectedYear}`
    : placeholder;

  const pickMonth = (index) => {
    onChange(`${viewYear}-${String(index + 1).padStart(2, "0")}`);
    setOpen(false);
  };

  const now = new Date();

  return (
    <div className={className}>
      {label ? <label className="label">{label}</label> : null}
      <button
        type="button"
        disabled={disabled}
        className="input w-full flex items-center justify-between gap-2 text-left disabled:opacity-60 disabled:cursor-not-allowed"
        onClick={() => !disabled && setOpen(true)}
      >
        <span className={valid ? "text-ink" : "text-ink-3"}>{labelText}</span>
        <Icon name="calendar-days" className="text-[14px] text-ink-3" />
      </button>

      <Popup open={open} title={label || "মাস নির্বাচন"} onClose={() => setOpen(false)} maxWidth="max-w-xs">
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setViewYear((year) => year - 1)}
              className="icon-btn"
              aria-label="Previous year"
            >
              <Icon name="chevron-left" />
            </button>
            <div className="text-[15px] font-bold text-ink">Year: {viewYear}</div>
            <button
              type="button"
              onClick={() => setViewYear((year) => year + 1)}
              className="icon-btn"
              aria-label="Next year"
            >
              <Icon name="chevron-right" />
            </button>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {MONTH_NAMES.map((month, index) => {
              const isSelected = selectedYear === viewYear && selectedMonth === index;
              const isCurrentMonth = now.getFullYear() === viewYear && now.getMonth() === index;
              return (
                <button
                  key={month}
                  type="button"
                  onClick={() => pickMonth(index)}
                  className={[
                    "py-2 rounded-lg text-[13px] font-semibold transition-colors",
                    isSelected
                      ? "bg-[var(--ah-brand)] text-white shadow-sm"
                      : "text-ink hover:bg-[var(--ah-surface-2)]",
                    isCurrentMonth && !isSelected ? "ring-1 ring-[var(--ah-brand)] ring-inset" : "",
                  ].filter(Boolean).join(" ")}
                >
                  {month}
                </button>
              );
            })}
          </div>

          <div className="flex justify-end gap-2 pt-0.5">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(false)}>
              বন্ধ করুন
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                // "This month" always means the real current month, even when
                // the user has navigated the popup to a different year.
                onChange(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`);
                setViewYear(now.getFullYear());
                setOpen(false);
              }}
            >
              এই মাস
            </button>
          </div>
        </div>
      </Popup>
    </div>
  );
}

// --- Badges / chips ---------------------------------------------------------

const BADGE_TONES = {
  brand: "badge-brand",
  success: "badge-success",
  danger: "badge-danger",
  warning: "badge-warning",
  info: "badge-info",
  neutral: "badge-neutral",
};

// Inline colours for a tone, so an icon tile can be tinted the same way as a
// badge without needing a hard-coded Tailwind colour for every combination.
export function toneStyle(tone) {
  switch (tone) {
    case "brand":
      return { background: "var(--ah-brand-soft)", color: "var(--ah-brand)" };
    case "success":
      return { background: "var(--ah-success-soft)", color: "var(--ah-success)" };
    case "danger":
      return { background: "var(--ah-danger-soft)", color: "var(--ah-danger)" };
    case "warning":
      return { background: "var(--ah-warning-soft)", color: "var(--ah-warning)" };
    case "info":
      return { background: "var(--ah-info-soft)", color: "var(--ah-info)" };
    default:
      return { background: "var(--ah-neutral-soft)", color: "var(--ah-text-2)" };
  }
}

export function Badge({ tone = "neutral", icon, className = "", children }) {
  return (
    <span className={`badge ${BADGE_TONES[tone] || BADGE_TONES.neutral} ${className}`}>
      {icon ? <Icon name={icon} /> : null}
      {children}
    </span>
  );
}

export function Chip({ active, icon, className = "", children, ...rest }) {
  return (
    <button
      type="button"
      className={`chip ${active ? "chip-active" : ""} ${className}`}
      aria-pressed={active ? "true" : "false"}
      {...rest}
    >
      {icon ? <Icon name={icon} /> : null}
      {children}
    </button>
  );
}

// A horizontal group of mutually exclusive options.
export function Segmented({ options, value, onChange, className = "" }) {
  return (
    <div className={`segment ${className}`} role="tablist">
      {options.map((opt) => {
        const val = typeof opt === "string" ? opt : opt.value;
        const label = typeof opt === "string" ? opt : opt.label;
        const icon = typeof opt === "string" ? null : opt.icon;
        return (
          <button
            key={val}
            type="button"
            role="tab"
            aria-selected={value === val ? "true" : "false"}
            className={`segment-item ${value === val ? "segment-item-active" : ""}`}
            onClick={() => onChange(val)}
          >
            {icon ? <Icon name={icon} className="me-1" /> : null}
            {label}
          </button>
        );
      })}
    </div>
  );
}

// --- Data display ------------------------------------------------------------

export function KV({ label, value, className = "" }) {
  return (
    <div className={`kv-row ${className}`}>
      <span className="kv-label">{label}</span>
      <span className="kv-value">{value}</span>
    </div>
  );
}

// Page heading used by every sub-screen (transactions, reports, settings...).
export function PageHeader({ title, subtitle, icon, onBack, right, className = "" }) {
  return (
    <div className={`flex items-center gap-3 mb-4 ${className}`}>
      {onBack ? (
        <button
          type="button"
          className="icon-btn shrink-0"
          onClick={onBack}
          aria-label="ফিরে যান"
          title="ফিরে যান"
        >
          <Icon name="arrow-left" />
        </button>
      ) : null}
      <div className="min-w-0 flex-1">
        <h1 className="page-title flex items-center gap-2">
          {icon ? <Icon name={icon} className="text-brand" /> : null}
          <span className="truncate">{title}</span>
        </h1>
        {subtitle ? <p className="section-sub mt-0.5">{subtitle}</p> : null}
      </div>
      {right ? <div className="shrink-0">{right}</div> : null}
    </div>
  );
}

// A title row for a standalone form (income, expense, loan, ...).
export function FormHeader({ title, subtitle, icon, tone = "brand", onCancel }) {
  const color =
    tone === "danger"
      ? "var(--ah-danger)"
      : tone === "warning"
        ? "var(--ah-warning)"
        : tone === "info"
          ? "var(--ah-info)"
          : "var(--ah-brand)";
  return (
    <div className="flex items-center gap-3 pb-1">
      {onCancel ? (
        <button type="button" onClick={onCancel} className="icon-btn" aria-label="ফিরে যান">
          <Icon name="arrow-left" />
        </button>
      ) : null}
      <div className="min-w-0 flex-1">
        <h3 className="font-bold text-[17px] flex items-center gap-2 text-ink">
          {icon ? (
            <span
              className="w-7 h-7 rounded-lg flex items-center justify-center text-[14px] shrink-0"
              style={{ background: "var(--ah-surface-3)", color }}
            >
              <Icon name={icon} />
            </span>
          ) : null}
          <span className="truncate" style={{ color }}>{title}</span>
        </h3>
        {subtitle ? <p className="section-sub mt-1">{subtitle}</p> : null}
      </div>
    </div>
  );
}

// Plain amount input: the small/quiet counterpart of AmountField below, for
// the many forms where the amount is one field among several and must keep
// its existing look. `className` is the full class string, verbatim — this
// component never adds the big AmountField styling or a currency suffix.
// Passing `currency` (even when it may still be undefined, e.g. no wallet
// chosen yet) derives step/placeholder from that currency's precision,
// exactly as amountInputProps(currency) did inline; an explicit step or
// placeholder still wins. `minStep` sets min to the smallest positive step
// (0.01 while step is "any"), the rule the loan/savings forms already used.
export function AmountInput(props) {
  const { currency, className = "input", step, min, minStep, placeholder, ...rest } = props;
  const derived = "currency" in props ? amountInputProps(currency) : null;
  const resolvedStep = step ?? derived?.step;
  return (
    <input
      type="number"
      step={resolvedStep}
      min={minStep ? (resolvedStep === "any" ? "0.01" : resolvedStep) : min}
      placeholder={placeholder ?? derived?.placeholder}
      className={className}
      {...rest}
    />
  );
}

// The amount row. Money is the most important field on every form, so it gets
// the biggest type and its own emphasis.
export function AmountField({ value, onChange, currency, tone = "brand", placeholder, id }) {
  // Precision follows the wallet currency (0/2/3dp); no currency yet -> step
  // "any" so typing is never blocked before a wallet is chosen. An explicit
  // placeholder from the caller still wins.
  const amountProps = amountInputProps(currency);
  const color =
    tone === "danger"
      ? "var(--ah-danger)"
      : tone === "success"
        ? "var(--ah-success)"
        : "var(--ah-brand)";
  return (
    <div className="relative flex items-center">
      <input
        id={id}
        type="number"
        step={amountProps.step}
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder ?? amountProps.placeholder}
        required
        className="input pr-16 text-lg font-bold"
        style={{ color, fontVariantNumeric: "tabular-nums" }}
      />
      <span className="absolute right-3 text-xs font-bold text-ink-3 pointer-events-none">
        {currency}
      </span>
    </div>
  );
}
export function Stat({ label, icon, value, tone, className = "", children }) {
  const color =
    tone === "success"
      ? "var(--ah-success)"
      : tone === "danger"
        ? "var(--ah-danger)"
        : tone === "warning"
          ? "var(--ah-warning)"
          : tone === "info"
            ? "var(--ah-info)"
            : tone === "brand"
              ? "var(--ah-brand)"
              : null;
  return (
    <div className={`stat ${className}`}>
      <div className="stat-label">
        {icon ? <Icon name={icon} /> : null}
        <span>{label}</span>
      </div>
      <div
        className="stat-value tnum mt-1"
        style={color ? { color } : undefined}
      >
        {value}
      </div>
      {children}
    </div>
  );
}

// Compact label/value cell for the three-column summary inside a loan or
// savings plan card. Two treatments exist because the two cards legitimately
// differ: the loan card always bolds the value, while the savings card
// truncates it (with the min-w-0 that lets truncation work in the grid) and
// only bolds the `strong` figure. `truncate` selects the savings treatment;
// without it the loan treatment renders. `tone` tints background, border and
// value the same way on both.
export function MiniStat({ label, value, strong, tone, truncate }) {
  const style = tone ? toneStyle(tone) : null;
  return (
    <div
      className={`${truncate ? "min-w-0 " : ""}rounded-xl p-2 text-center border`}
      style={
        style
          ? { background: style.background, borderColor: `var(--ah-${tone}-border)` }
          : { background: "var(--ah-surface-inset)", borderColor: "var(--ah-border)" }
      }
    >
      <div className="text-[11px] font-medium text-ink-2">{label}</div>
      <div
        className={
          truncate
            ? `text-[13px] tnum mt-0.5 truncate ${strong ? "font-bold text-ink" : "font-semibold text-ink-2"}`
            : "text-[13px] font-bold tnum mt-0.5"
        }
        style={style ? { color: style.color } : undefined}
      >
        {value}
      </div>
    </div>
  );
}
