import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
const RADIUS = 16; // the map card's rounded-2xl

type Drag = { x: number; y: number; t: number; p: number; dist: number; mode: "pending" | "drag" | "scroll" };

/** The sheet's resting shape, and the card it folds into, in viewport pixels. */
type Geometry = {
  w: number;
  h: number;
  /** Where the sheet's `[data-morph]` sits at rest. */
  ax: number;
  ay: number;
  /** Where the card's `[data-morph]` (or the card itself) sits. */
  bx: number;
  by: number;
  card: DOMRect;
};

function scrolledAway(target: EventTarget | null, root: HTMLElement) {
  for (let n = target instanceof Element ? target : null; n; n = n.parentElement) {
    if (n.scrollTop > 0) return true;
    if (n === root) break;
  }
  return false;
}

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * A full-screen sheet that folds into a card underneath it (the map's summary
 * card) rather than just sliding away. At progress 0 it is the whole screen;
 * at 1 it has the card's exact outline, with its own `[data-morph]` element
 * sitting on the card's, and it has faded out to reveal the real card.
 *
 * Pull down from the top of its scroll and the sheet tracks the finger along
 * that path; let go past a quarter of the way (or flick) and it finishes the
 * fold, otherwise it springs back. Opening and `open={false}` play the same
 * fold in either direction.
 */
export function MorphSheet({
  open,
  onDismiss,
  target,
  className,
  children,
}: {
  open: boolean;
  onDismiss: () => void;
  /** The card the sheet folds into. It should be laid out (not display:none) underneath. */
  target: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(open);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const folded = useRef(false); // already sitting at progress 1, invisible

  if (open && !mounted) setMounted(true);

  const measure = (): Geometry | null => {
    const n = el.current;
    const card = target.current;
    if (!n || !card) return null;
    const c = card.getBoundingClientRect();
    if (!c.height) return null;
    // Measured so a transform still in flight (say, mid-open) doesn't skew anything:
    // the anchor relative to the sheet's drawn box, the card relative to its laid-out box.
    const drawn = n.getBoundingClientRect();
    const parent = (n.offsetParent ?? document.body).getBoundingClientRect();
    const x0 = parent.left + n.offsetLeft;
    const y0 = parent.top + n.offsetTop;
    const a = (n.querySelector("[data-morph]") ?? n).getBoundingClientRect();
    const b = (card.querySelector("[data-morph]") ?? card).getBoundingClientRect();
    return {
      w: n.offsetWidth,
      h: n.offsetHeight,
      ax: a.left - drawn.left,
      ay: a.top - drawn.top,
      bx: b.left - x0,
      by: b.top - y0,
      card: new DOMRect(c.left - x0, c.top - y0, c.width, c.height),
    };
  };

  /**
   * Draw the sheet at progress `p` (0 = full screen, 1 = the card's outline).
   * `fade` times the opacity separately: [duration, delay] in ms.
   */
  const place = (g: Geometry, p: number, opacity: number, ms = 0, fade: [number, number] = [ms, 0]) => {
    const n = el.current!;
    n.style.transition = ms
      ? `transform ${ms}ms ${EASE}, clip-path ${ms}ms ${EASE}, opacity ${fade[0]}ms ease ${fade[1]}ms`
      : "none";
    if (p === 0 && opacity === 1) {
      n.style.transform = "";
      // Not "" (none): none -> inset() can't be interpolated, so the clip would snap
      // to the card's outline at once instead of shrinking into it.
      n.style.clipPath = "inset(0px round 0px)";
      n.style.opacity = "";
      return;
    }
    const tx = (g.bx - g.ax) * p;
    const ty = (g.by - g.ay) * p;
    // The card's outline in the sheet's own (untranslated) coordinates.
    const top = (g.card.top - (g.by - g.ay)) * p;
    const left = (g.card.left - (g.bx - g.ax)) * p;
    const right = (g.w - (g.card.right - (g.bx - g.ax))) * p;
    const bottom = (g.h - (g.card.bottom - (g.by - g.ay))) * p;
    n.style.transform = `translate(${tx}px, ${ty}px)`;
    n.style.clipPath = `inset(${top}px ${right}px ${bottom}px ${left}px round ${RADIUS * p}px)`;
    n.style.opacity = String(opacity);
  };

  // Open: start folded into the card, unfold to full screen.
  useLayoutEffect(() => {
    if (!open || !mounted) return;
    const n = el.current;
    const g = measure();
    folded.current = false;
    if (!n || !g || reducedMotion()) return;
    place(g, 1, 0);
    void n.offsetHeight; // commit the folded shape before animating out of it
    place(g, 0, 1, 400, [140, 0]); // solid almost at once, then unfold
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mounted]);

  // Close from outside (the Map button, back button): fold, then unmount.
  useEffect(() => {
    if (open || !mounted) return;
    const g = measure();
    if (folded.current || !g || reducedMotion()) {
      setMounted(false);
      return;
    }
    place(g, 1, 0, 340, [140, 200]); // fold, then hand over to the card
    // Unmount once the fade has finished (200 + 140), not while it is still visible.
    const t = window.setTimeout(() => setMounted(false), 360);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mounted]);

  // Pull to fold.
  useEffect(() => {
    const n = el.current;
    if (!n || !mounted) return;
    let d: Drag | null = null;
    let g: Geometry | null = null;

    const start = (e: TouchEvent) => {
      const t = e.touches[0];
      d = open && e.touches.length === 1 && !scrolledAway(e.target, n)
        ? { x: t.clientX, y: t.clientY, t: e.timeStamp, p: 0, dist: 0, mode: "pending" }
        : null;
    };

    const move = (e: TouchEvent) => {
      if (!d || d.mode === "scroll") return;
      const t = e.touches[0];
      const dx = t.clientX - d.x;
      const dy = t.clientY - d.y;
      if (d.mode === "pending") {
        if (Math.abs(dx) + Math.abs(dy) < 4) return;
        g = dy > 0 && dy >= Math.abs(dx) ? measure() : null;
        d.mode = g ? "drag" : "scroll";
        if (!g) return;
        d.dist = Math.max(1, g.by - g.ay);
      }
      if (e.cancelable) e.preventDefault();
      // The sheet's header follows the finger exactly; past the card it stops.
      d.p = Math.min(1, Math.max(0, dy / d.dist));
      place(g!, d.p, 1); // solid while held: the card only shows once it lets go
    };

    const end = (e: TouchEvent) => {
      const s = d;
      d = null;
      if (!s || s.mode !== "drag" || !g) return;
      const flick = s.p * s.dist > 50 && e.timeStamp - s.t < 300;
      if (e.type === "touchend" && (s.p > 0.25 || flick)) {
        const ms = Math.round(180 + 200 * (1 - s.p));
        place(g, 1, 0, ms, [140, ms - 140]);
        folded.current = true;
        window.setTimeout(() => dismiss.current(), ms);
      } else {
        place(g, 0, 1, 300);
      }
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted, open]);

  if (!mounted) return null;
  return (
    <div ref={el} className={className} style={{ willChange: "transform, clip-path, opacity", clipPath: "inset(0px round 0px)" }} aria-hidden={!open || undefined}>
      {children}
    </div>
  );
}
