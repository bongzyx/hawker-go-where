import { AlertTriangle, ArrowLeft, Info, Loader2, X } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { BannerTone } from "../../shared/settings";
import { bindBackButton, haptics } from "../lib/telegram";
import { ScrollRow } from "./ScrollRow";

/**
 * Building blocks for the alerts and admin panels, ported from Huat Master's
 * ui.tsx and drawn with this app's graphite tokens: ink accent, sunken wells,
 * pill buttons, frosted glass for anything floating.
 */

/**
 * A "·"-separated line that wraps only between its parts, so a date like
 * "Tue 1 Jan 2030" moves down whole instead of splitting. A part wider than the
 * line still wraps inside itself. Each "·" rides at the end of the part before
 * it and is hidden when the next part starts a new line, so no line ends on a
 * stray dot. (Hidden, not removed: it keeps its width, so the wrap can't flip back.)
 */
export function Phrases({ parts }: { parts: ReactNode[] }) {
  const box = useRef<HTMLSpanElement>(null);
  const tidy = useRef(() => {});
  tidy.current = () => {
    const items = box.current?.querySelectorAll<HTMLElement>(":scope > [data-part]");
    if (!items) return;
    items.forEach((item, i) => {
      const sep = item.querySelector<HTMLElement>(":scope > [data-sep]");
      const next = items[i + 1];
      if (!sep || !next) return;
      // A part that wraps inside itself is taller than a line; the next part then
      // sits beside its last line, still above its bottom edge.
      const wrapped = next.getBoundingClientRect().top >= item.getBoundingClientRect().bottom - 1;
      sep.style.visibility = wrapped ? "hidden" : "";
    });
  };
  useLayoutEffect(() => tidy.current());
  useEffect(() => {
    // The block around the line: an inline box never reports a resize.
    const host = box.current?.parentElement;
    if (!host) return;
    const ro = new ResizeObserver(() => tidy.current());
    ro.observe(host);
    // The web font changes the widths without resizing the block.
    document.fonts?.ready.then(() => tidy.current());
    return () => ro.disconnect();
  }, []);
  return (
    <span ref={box}>
      {parts.map((p, i) => {
        const more = i < parts.length - 1;
        return (
          <Fragment key={i}>
            <span data-part className="inline-block max-w-full">
              {p}
              {more && <span data-sep>{"\u00a0·"}</span>}
            </span>
            {more && " "}
          </Fragment>
        );
      })}
    </span>
  );
}

/** A status sentence ("Closed for cleaning · back Tue 24 Nov") as wrap-friendly parts. */
export const splitPhrases = (text: string) => text.split(" · ");

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-2xl bg-elevated p-4 ${className}`}>{children}</section>;
}

export function CardTitle({ icon, children, action }: { icon?: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center gap-2">
      {icon && <span className="text-secondary [&_svg]:size-4">{icon}</span>}
      <h2 className="min-w-0 flex-1 text-[15px] font-semibold">{children}</h2>
      {action}
    </div>
  );
}

export function Button({
  children,
  onClick,
  disabled,
  busy,
  variant = "primary",
  size = "md",
  className = "",
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  busy?: boolean;
  variant?: "primary" | "secondary" | "danger" | "ghost";
  size?: "sm" | "md";
  className?: string;
  type?: "button" | "submit";
}) {
  const look = {
    primary: "bg-accent text-accent-text",
    secondary: "bg-sunken text-primary",
    danger: "bg-sunken text-closed",
    ghost: "text-secondary hover:text-primary",
  }[variant];
  const height = size === "sm" ? "h-9 px-3.5 text-[13px]" : "h-11 px-5 text-[15px]";
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || busy}
      className={`pressable inline-flex items-center justify-center gap-1.5 rounded-full font-semibold disabled:opacity-45 ${height} ${look} ${className}`}
    >
      {busy && <Loader2 size={15} className="animate-spin" />}
      {children}
    </button>
  );
}

/** The switch's look on its own, for use inside a larger clickable row. */
function Knob({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className="relative inline-block h-[28px] w-[46px] shrink-0 rounded-full transition-colors duration-200"
      style={{ background: checked ? "var(--status-open)" : "color-mix(in srgb, var(--text-primary) 16%, transparent)" }}
    >
      <span
        className="absolute top-[2px] left-0 size-6 rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/0.25)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
        style={{ transform: `translateX(${checked ? 20 : 2}px)` }}
      />
    </span>
  );
}

/** A whole row that toggles: title and description are part of the hit area. */
export function ToggleRow({
  checked,
  onChange,
  title,
  description,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => {
        haptics.select();
        onChange(!checked);
      }}
      className="flex w-full items-center justify-between gap-3 text-left disabled:opacity-50"
    >
      <span className="min-w-0">
        <span className="block text-[15px] font-medium">{title}</span>
        {description && <span className="mt-0.5 block text-[13px] leading-snug text-secondary">{description}</span>}
      </span>
      <Knob checked={checked} />
    </button>
  );
}

/** Pick one (or, with `multi`, several) from a short list of pills. Wraps instead of scrolling. */
export function OptionChips<T extends string | number>({
  options,
  value,
  onChange,
  label,
  disabled,
  scroll,
}: {
  options: { value: T; label: ReactNode }[];
  value: T | T[];
  onChange: (v: T) => void;
  label: string;
  disabled?: boolean;
  /** One row that scrolls sideways (keeping the picked chip in view) instead of wrapping. */
  scroll?: boolean;
}) {
  const on = (v: T) => (Array.isArray(value) ? value.includes(v) : value === v);
  const chips = options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          aria-pressed={on(o.value)}
          disabled={disabled}
          onClick={() => {
            haptics.select();
            onChange(o.value);
          }}
          className="pressable tabular h-9 shrink-0 whitespace-nowrap rounded-full px-3.5 text-[13px] font-medium disabled:opacity-50"
          style={{
            background: on(o.value) ? "var(--accent)" : "var(--surface-sunken)",
            color: on(o.value) ? "var(--accent-text)" : "var(--text-primary)",
          }}
        >
          {o.label}
        </button>
      ));
  if (scroll)
    return (
      <ScrollRow role="group" aria-label={label} activeKey={Array.isArray(value) ? value.join() : value} className="flex gap-1.5">
        {chips}
      </ScrollRow>
    );
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {chips}
    </div>
  );
}

export function Field({ title, hint, children }: { title: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <p className="mb-2 text-[13px] font-semibold text-secondary">{title}</p>
      {children}
      {hint && <p className="mt-2 text-[12px] leading-snug text-secondary">{hint}</p>}
    </div>
  );
}

export function Notice({ tone = "info", children, action }: { tone?: BannerTone | "error" | "ok"; children: ReactNode; action?: ReactNode }) {
  const colour = { info: "var(--text-secondary)", warn: "var(--status-soon)", error: "var(--status-closed)", ok: "var(--status-open)" }[tone];
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className="flex items-start gap-2.5 rounded-2xl px-3.5 py-3 text-[13px] leading-snug"
      style={{ background: `color-mix(in srgb, ${colour} 12%, var(--surface-elevated))` }}
    >
      {tone === "info" || tone === "ok" ? (
        <Info size={16} className="mt-px shrink-0" style={{ color: colour }} />
      ) : (
        <AlertTriangle size={16} className="mt-px shrink-0" style={{ color: colour }} />
      )}
      <div className="min-w-0 flex-1">{children}</div>
      {action}
    </div>
  );
}

export function Badge({ tone = "neutral", children }: { tone?: "neutral" | "ok" | "warn" | "danger"; children: ReactNode }) {
  const colour = { neutral: "var(--text-secondary)", ok: "var(--status-open)", warn: "var(--status-soon)", danger: "var(--status-closed)" }[tone];
  return (
    <span
      className="inline-flex h-5 shrink-0 items-center rounded-full px-2 text-[11px] font-semibold"
      style={{ color: tone === "neutral" ? colour : undefined, background: `color-mix(in srgb, ${colour} 16%, transparent)` }}
    >
      {children}
    </span>
  );
}

export function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  const letter = (name.trim()[0] ?? "?").toUpperCase();
  // A stable hue per name keeps a long list scannable without meaning anything.
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return (
    <span
      aria-hidden
      className="grid shrink-0 place-items-center rounded-full font-semibold text-white"
      style={{ width: size, height: size, fontSize: size * 0.42, background: `oklch(0.62 0.12 ${h})` }}
    >
      {letter}
    </span>
  );
}

/**
 * Header for a panel that fills the sidebar (desktop) or the screen (phone):
 * back button, title, optional action. Sticky so it stays while content scrolls.
 */
export function PanelHeader({ title, onBack, action }: { title: ReactNode; onBack: () => void; action?: ReactNode }) {
  return (
    <div className="sticky top-0 z-10 flex items-center gap-2 bg-[color-mix(in_oklab,var(--surface)_88%,transparent)] px-3 pt-[calc(var(--safe-top)+0.75rem)] pb-3 backdrop-blur-xl min-[900px]:pt-3">
      <button type="button" onClick={onBack} aria-label="Back" className="pressable grid size-10 shrink-0 place-items-center rounded-full bg-sunken">
        <ArrowLeft size={18} />
      </button>
      <h1 className="min-w-0 flex-1 truncate text-lg font-bold">{title}</h1>
      {action}
    </div>
  );
}

const SHEET_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
type Drag = { y: number; x: number; t: number; dy: number; mode: "pending" | "drag" | "scroll" };

/**
 * Bottom sheet on phones, centred dialog from 640px up (as in Huat Master).
 * Telegram's back button and Escape close it; on touch it follows the finger
 * down from the handle, or from the content once it's scrolled to the top.
 */
export function Sheet({ title, onClose, children, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const close = useRef(onClose);
  close.current = onClose;
  const panel = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLButtonElement>(null);

  useEffect(() => bindBackButton(true, () => close.current()), []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close.current();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);

  useEffect(() => {
    const n = panel.current;
    if (!n) return;
    let d: Drag | null = null;
    const place = (y: number, ms = 0) => {
      n.style.transition = ms ? `transform ${ms}ms ${SHEET_EASE}` : "none";
      n.style.transform = y ? `translateY(${y}px)` : "";
      const s = scrim.current;
      if (s) {
        s.style.transition = ms ? `opacity ${ms}ms ${SHEET_EASE}` : "none";
        s.style.opacity = String(Math.max(0, 1 - y / Math.max(1, n.offsetHeight)));
      }
    };
    const start = (e: TouchEvent) => {
      if (window.innerWidth >= 640) return;
      const t = e.touches[0];
      const fromChrome = !scroller.current?.contains(e.target as Node);
      const atTop = (scroller.current?.scrollTop ?? 0) <= 0;
      d = e.touches.length === 1 && (fromChrome || atTop) ? { x: t.clientX, y: t.clientY, t: e.timeStamp, dy: 0, mode: "pending" } : null;
    };
    const move = (e: TouchEvent) => {
      if (!d || d.mode === "scroll") return;
      const t = e.touches[0];
      const dx = t.clientX - d.x;
      const dy = t.clientY - d.y;
      if (d.mode === "pending") {
        if (Math.abs(dx) + Math.abs(dy) < 4) return;
        d.mode = dy > 0 && dy >= Math.abs(dx) ? "drag" : "scroll";
        if (d.mode === "scroll") return;
      }
      if (e.cancelable) e.preventDefault();
      d.dy = Math.max(0, dy);
      place(d.dy);
    };
    const end = (e: TouchEvent) => {
      const g = d;
      d = null;
      if (!g || g.mode !== "drag") return;
      const flick = g.dy > 50 && e.timeStamp - g.t < 280;
      if (e.type === "touchend" && (g.dy > 120 || flick)) {
        haptics.tap();
        place(n.offsetHeight, 220);
        window.setTimeout(() => close.current(), 200);
      } else place(0, 280);
    };
    n.addEventListener("touchstart", start, { passive: true });
    n.addEventListener("touchmove", move, { passive: false });
    n.addEventListener("touchend", end);
    n.addEventListener("touchcancel", end);
    return () => {
      n.removeEventListener("touchstart", start);
      n.removeEventListener("touchmove", move);
      n.removeEventListener("touchend", end);
      n.removeEventListener("touchcancel", end);
    };
  }, []);

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center sm:p-6" role="dialog" aria-modal="true">
      <button ref={scrim} aria-label="Close" className="animate-fade-in absolute inset-0 bg-black/40" onClick={onClose} />
      <div
        ref={panel}
        className={`animate-sheet-in relative flex max-h-[92%] w-full flex-col overscroll-contain rounded-t-3xl bg-surface shadow-2xl sm:max-h-[min(88vh,860px)] sm:rounded-3xl ${wide ? "sm:max-w-2xl" : "sm:max-w-lg"}`}
        style={{ paddingBottom: "var(--safe-bottom)" }}
      >
        <div className="flex justify-center pt-2 pb-1 sm:hidden">
          <span className="h-1 w-9 rounded-full bg-[color-mix(in_srgb,var(--text-primary)_18%,transparent)]" />
        </div>
        <div className="flex items-center gap-3 px-5 pt-1 pb-3 sm:pt-5">
          <div className="min-w-0 flex-1 text-lg font-bold">{title}</div>
          <button type="button" onClick={onClose} aria-label="Close" className="pressable grid size-8 shrink-0 place-items-center rounded-full bg-sunken text-secondary">
            <X size={16} />
          </button>
        </div>
        <div ref={scroller} className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-6 sm:px-5">
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Admin banner preview and the live banner share this. */
export function BannerView({ text, tone, onDismiss }: { text: string; tone: BannerTone; onDismiss?: () => void }) {
  return (
    <Notice
      tone={tone}
      action={
        onDismiss && (
          <button type="button" onClick={onDismiss} aria-label="Dismiss" className="-my-1 -mr-1 grid size-6 place-items-center rounded-full text-secondary">
            <X size={14} />
          </button>
        )
      }
    >
      <span className="text-primary">{text}</span>
    </Notice>
  );
}

/** "2 Dec, 8:05 pm" from D1's UTC "YYYY-MM-DD HH:MM:SS" or an ISO string, in SGT. */
export function formatStamp(stamp: string | null | undefined): string {
  if (!stamp) return "–";
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(stamp) ? `${stamp.replace(" ", "T")}Z` : stamp;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return stamp;
  return new Intl.DateTimeFormat("en-SG", { timeZone: "Asia/Singapore", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(d);
}
