/**
 * The alert rules, shared by the Worker's cron (which sends) and the app
 * (which previews what will be sent).
 *
 *  * Closure alerts: once a day, at the subscriber's chosen hour, every dated
 *    closure of a favourite that hasn't ended and starts within `leadDays` is
 *    announced, once per closure (keyed kind:start:end, so moved dates count
 *    as a new closure).
 *  * Change alerts: when NEA changes a watched hawker's upcoming dates.
 */

import { addDays, formatRange } from "./dates";
import { closureLabel } from "./status";
import type { Closure, Hawker } from "./types";

export type DatedClosure = Closure & { start: string; end: string };

export const dated = (c: Closure): c is DatedClosure => !!c.start && !!c.end;

export function closureKey(c: DatedClosure): string {
  return `${c.kind}:${c.start}:${c.end}`;
}

/** Closures to announce today for a subscriber with this lead time. */
export function dueClosures(h: Hawker, today: string, leadDays: number): DatedClosure[] {
  const horizon = addDays(today, leadDays);
  return h.closures.filter(dated).filter((c) => c.end >= today && c.start <= horizon);
}

/** The day an alert for this closure goes out: `leadDays` before it starts, but never in the past. */
export function alertDay(c: DatedClosure, leadDays: number, today: string): string {
  const day = addDays(c.start, -leadDays);
  return day < today ? today : day;
}

export type UpcomingAlert = { hawker: Hawker; closure: DatedClosure; on: string };

/** Alerts a subscriber can expect for these hawkers over the next `horizon` days. */
export function upcomingAlerts(hawkers: Hawker[], today: string, leadDays: number, horizon = 60): UpcomingAlert[] {
  const until = addDays(today, horizon);
  const out: UpcomingAlert[] = [];
  for (const hawker of hawkers) {
    for (const closure of hawker.closures.filter(dated)) {
      if (closure.end < today || closure.start > until) continue;
      out.push({ hawker, closure, on: alertDay(closure, leadDays, today) });
    }
  }
  return out.sort((a, b) => a.closure.start.localeCompare(b.closure.start) || a.hawker.name.localeCompare(b.hawker.name));
}

// ------------------------------------------------------------ change alerts

/** One closure slot as remembered between runs. `l` is a label only; it never counts as a change. */
export type SigEntry = { k: Closure["kind"]; q: number | null; s: string | null; e: string | null; t: boolean; l: string };

export function signature(h: Hawker): SigEntry[] {
  return h.closures
    .filter((c) => c.start || c.tbc)
    .map((c) => ({ k: c.kind, q: c.quarter, s: c.start, e: c.end, t: c.tbc, l: closureLabel(c) }));
}

const slot = (x: SigEntry) => `${x.k}:${x.q ?? ""}`;
const sameDates = (a: SigEntry, b: SigEntry) => a.s === b.s && a.e === b.e && a.t === b.t;

/** True when two signatures differ in anything but labels. */
export function signatureChanged(before: SigEntry[], after: SigEntry[]): boolean {
  const strip = (xs: SigEntry[]) => JSON.stringify(xs.map((x) => [slot(x), x.s, x.e, x.t]).sort());
  return strip(before) !== strip(after);
}

/**
 * What changed, in words, counting only closures that still matter from
 * `today` on. Empty when the only differences are in the past.
 */
export function describeChanges(before: SigEntry[], after: SigEntry[], today: string): string[] {
  const year = Number(today.slice(0, 4));
  const range = (x: SigEntry) => (x.s && x.e ? formatRange(x.s, x.e, year) : "TBC");
  const live = (x: SigEntry) => x.t || (x.e ?? x.s ?? "") >= today;
  const prev = new Map(before.map((x) => [slot(x), x]));
  const next = new Map(after.map((x) => [slot(x), x]));
  const lines: string[] = [];

  for (const [key, a] of next) {
    if (!live(a)) continue;
    const b = prev.get(key);
    if (b && sameDates(a, b)) continue;
    if (!b || (!b.s && a.s)) lines.push(a.s ? `New dates: ${a.l} ${range(a)}` : `${a.l} announced, dates TBC`);
    else if (!a.s) lines.push(`${a.l} is now TBC (was ${range(b)})`);
    else lines.push(`${a.l} moved to ${range(a)} (was ${range(b)})`);
  }
  for (const [key, b] of prev) {
    if (!next.has(key) && b.s && live(b)) lines.push(`${b.l} ${range(b)} is no longer listed`);
  }
  return lines;
}
