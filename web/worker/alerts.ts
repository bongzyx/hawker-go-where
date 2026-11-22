/**
 * Sending Telegram alerts. The Python bot keeps polling for commands; the
 * Worker only ever calls sendMessage, which works alongside polling.
 *
 * runAlerts() is the cron (8–11am SGT, hourly) and the admin's "Run now":
 *   1. Daily check: every live subscriber not yet checked today gets one
 *      digest of their favourites that are closed today (starting today, or
 *      a closure already under way that they weren't told about).
 *   2. Change check: watched hawkers whose upcoming dates changed since the
 *      last snapshot; watchers get one message listing them.
 * Each run stops at MAX_SENDS_PER_RUN messages (Workers subrequest limits);
 * whatever is left goes out on the next run, never twice.
 */

import { closureKey, describeChanges, dueClosures, signature, signatureChanged, type DatedClosure, type SigEntry } from "../shared/alerts";
import { addDays, daysBetween, formatDay, formatRange, relativeDays, todaySg } from "../shared/dates";
import { ALERT_HOUR, LEAD_DAYS, type AppSettings } from "../shared/settings";
import { closureLabel } from "../shared/status";
import type { AlertRun, Hawker, LogKind, Subscriber } from "../shared/types";
import * as db from "./db";

export type AlertEnv = {
  DB: D1Database;
  HAWKER_BOT_TOKEN?: string;
  /** https://t.me/<bot>/<app>: hawker links in messages open inside Telegram when set. */
  TG_APP_LINK?: string;
  /** Public origin for links and the Mini App button, e.g. https://hawker.bongzy.me. */
  PUBLIC_URL?: string;
  MAX_SENDS_PER_RUN?: string;
  /** "1": log messages instead of sending them (local dev). */
  HAWKER_DRY_RUN?: string;
};

// ----------------------------------------------------------------- telegram

export type TgResult = { ok: boolean; description?: string; error_code?: number; parameters?: { retry_after?: number } };

export async function telegram(env: AlertEnv, method: string, payload: unknown): Promise<TgResult> {
  if (env.HAWKER_DRY_RUN === "1") {
    console.log(`[dry run] ${method}`, JSON.stringify(payload));
    return { ok: true };
  }
  if (!env.HAWKER_BOT_TOKEN) return { ok: false, description: "HAWKER_BOT_TOKEN is not configured" };
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.HAWKER_BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    return (await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }))) as TgResult;
  } catch (e) {
    return { ok: false, description: e instanceof Error ? e.message : "network error" };
  }
}

/** The bot can no longer reach this chat at all (blocked, deleted, never started). */
export function isGone(r: TgResult): boolean {
  return r.error_code === 403 || /bot was blocked|user is deactivated|chat not found|bot can't initiate/i.test(r.description ?? "");
}

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function origin(env: AlertEnv, fallback?: string): string {
  return (env.PUBLIC_URL || fallback || "https://hawker.bongzy.me").replace(/\/+$/, "");
}

function hawkerLink(env: AlertEnv, h: Hawker, base: string): string {
  return env.TG_APP_LINK ? `${env.TG_APP_LINK}?startapp=h_${h.id}` : `${base}/?h=${encodeURIComponent(h.id)}`;
}

/** Button under each message. web_app buttons need HTTPS and only work in private chats (all of ours are). */
function appButton(base: string, label = "Open HawkerGoWhere", query = "alerts=1") {
  if (!base.startsWith("https://")) return {};
  return { reply_markup: { inline_keyboard: [[{ text: label, web_app: { url: `${base}/?${query}` } }]] } };
}

type Send = { ok: boolean; error: string | null; gone: boolean; retryAfter: number | null };

async function sendHtml(env: AlertEnv, chatId: number, html: string, base: string): Promise<Send> {
  const r = await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: html,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...appButton(base),
  });
  return {
    ok: r.ok,
    error: r.ok ? null : (r.description ?? "unknown error"),
    gone: !r.ok && isGone(r),
    retryAfter: r.error_code === 429 ? (r.parameters?.retry_after ?? 30) : null,
  };
}

// ----------------------------------------------------------------- messages

function closureLine(c: DatedClosure, today: string): string {
  const year = Number(today.slice(0, 4));
  const what = escapeHtml(closureLabel(c));
  const back = formatDay(addDays(c.end, 1), year);
  if (c.start <= today) {
    const until = c.end > today ? `, until ${escapeHtml(formatDay(c.end, year))}` : "";
    return `${what} · <b>closed ${c.start === today ? "today" : "now"}</b>${until} · back ${escapeHtml(back)}`;
  }
  const when = relativeDays(today, c.start);
  const days = daysBetween(c.start, c.end) + 1;
  return `${what} · <b>${escapeHtml(formatRange(c.start, c.end, year))}</b> (${when}${days > 1 ? `, ${days} days` : ""})`;
}

export function closureMessage(
  env: AlertEnv,
  base: string,
  items: { hawker: Hawker; closures: DatedClosure[] }[],
  today: string,
): string {
  const n = items.length;
  const first = items[0];
  const soonest = items.flatMap((i) => i.closures).reduce((a, b) => (b.start < a.start ? b : a));
  const head =
    n === 1
      ? soonest.start <= today
        ? `🧹 <b>${escapeHtml(first.hawker.name)}</b> is closed today`
        : `🧹 <b>${escapeHtml(first.hawker.name)}</b> closes ${relativeDays(today, soonest.start)}`
      : soonest.start <= today
        ? `🧹 <b>${n} of your favourites are closed today</b>`
        : `🧹 <b>${n} of your favourites are closing</b>`;
  const body = items.map(
    ({ hawker, closures }) =>
      `📍 <a href="${hawkerLink(env, hawker, base)}">${escapeHtml(hawker.name)}</a>\n` + closures.map((c) => closureLine(c, today)).join("\n"),
  );
  return [head, "", body.join("\n\n")].join("\n");
}

export function changeMessage(env: AlertEnv, base: string, items: { hawker: Hawker; lines: string[] }[]): string {
  const head = items.length === 1 ? `🗓 <b>New dates for ${escapeHtml(items[0].hawker.name)}</b>` : `🗓 <b>NEA updated ${items.length} of your favourites</b>`;
  const body = items.map(
    ({ hawker, lines }) =>
      (items.length > 1 ? `📍 <a href="${hawkerLink(env, hawker, base)}">${escapeHtml(hawker.name)}</a>\n` : "") +
      lines.map((l) => `• ${escapeHtml(l)}`).join("\n"),
  );
  return [head, "", body.join("\n\n")].join("\n");
}

// ---------------------------------------------------------------------- run

export function sgHour(now = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Singapore", hour: "numeric", hourCycle: "h23" }).format(now));
}

const shortHash = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(s)))]
    .slice(0, 6)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

export async function runAlerts(
  env: AlertEnv,
  hawkers: Hawker[],
  settings: AppSettings,
  opts: { trigger: "cron" | "manual"; ignoreHour?: boolean; base?: string; now?: Date },
): Promise<AlertRun> {
  const now = opts.now ?? new Date();
  const today = todaySg(now);
  const hour = sgHour(now);
  const base = origin(env, opts.base);
  const run: AlertRun = {
    at: now.toISOString(),
    trigger: opts.trigger,
    hour,
    paused: settings.alertsPaused,
    error: null,
    checked: 0,
    closureMessages: 0,
    changeMessages: 0,
    failed: 0,
    changedHawkers: 0,
    capped: false,
  };
  if (settings.alertsPaused) return record(env, run);

  const byId = new Map(hawkers.map((h) => [h.id, h]));
  let budget = Math.max(1, Number(env.MAX_SENDS_PER_RUN ?? 40) || 40);
  let halted = false;

  const deliver = async (sub: Subscriber, kind: LogKind, html: string, summary: string, after: D1PreparedStatement[]) => {
    budget--;
    const r = await sendHtml(env, sub.chatId, html, base);
    const stmts = [db.insertLog(env.DB, { chatId: sub.chatId, kind, summary, ok: r.ok, error: r.error })];
    if (r.ok) stmts.push(...after);
    if (r.gone) stmts.push(db.setReachable(env.DB, sub.chatId, false));
    await env.DB.batch(stmts);
    if (!r.ok) run.failed++;
    if (r.retryAfter !== null) halted = true; // Telegram asked us to slow down: stop, the rest go next hour.
    return r;
  };

  // Outside the evening window a cron run has nothing to do (the admin's Run now ignores this).
  if (!opts.ignoreHour && hour < ALERT_HOUR) return record(env, run);

  // 1. Daily closure check.
  const due = await db.dueSubscribers(env.DB, today, 500);
  const sent = await db.sentKeys(env.DB, due.map((s) => s.chatId));
  const nothingDue: D1PreparedStatement[] = [];
  for (const sub of due) {
    if (halted) break;
    const seen = sent.get(sub.chatId) ?? new Set<string>();
    const items = sub.favourites
      .map((id) => byId.get(id))
      .filter((h): h is Hawker => !!h)
      .map((hawker) => ({ hawker, closures: dueClosures(hawker, today, LEAD_DAYS).filter((c) => !seen.has(`${hawker.id}|${closureKey(c)}`)) }))
      .filter((i) => i.closures.length)
      .sort((a, b) => a.closures[0].start.localeCompare(b.closures[0].start));

    if (!items.length) {
      nothingDue.push(db.markChecked(env.DB, sub.chatId, today));
      run.checked++;
      continue;
    }
    if (budget <= 0) {
      run.capped = true;
      break;
    }
    const year = Number(today.slice(0, 4));
    const summary = items.map((i) => `${i.hawker.name}: ${i.closures.map((c) => formatRange(c.start, c.end, year)).join(", ")}`).join("; ");
    const r = await deliver(sub, "closure", closureMessage(env, base, items, today), summary, [
      ...items.flatMap((i) => i.closures.map((c) => db.insertSent(env.DB, sub.chatId, i.hawker.id, closureKey(c)))),
      db.markChecked(env.DB, sub.chatId, today),
    ]);
    run.checked++;
    if (r.ok) run.closureMessages++;
    // A chat that's gone won't come back this hour; anything else is retried next run.
    else if (r.gone) nothingDue.push(db.markChecked(env.DB, sub.chatId, today));
  }
  for (let i = 0; i < nothingDue.length; i += 100) await env.DB.batch(nothingDue.slice(i, i + 100));

  // 2. Schedule changes.
  if (!halted) {
    const [watched, snaps, watchers] = await Promise.all([db.watchedHawkers(env.DB), db.snapshots(env.DB), db.changeWatchers(env.DB)]);
    const seeds: D1PreparedStatement[] = [];
    const changed: { hawker: Hawker; lines: string[]; sig: SigEntry[]; key: string }[] = [];
    for (const id of watched) {
      const hawker = byId.get(id);
      if (!hawker) continue;
      const sig = signature(hawker);
      const prev = snaps.get(id);
      // First sighting is silent: there's nothing to compare against.
      if (!prev) seeds.push(db.upsertSnapshot(env.DB, id, sig));
      else if (signatureChanged(prev, sig)) {
        const lines = describeChanges(prev, sig, today);
        if (lines.length) changed.push({ hawker, lines, sig, key: `change:${await shortHash(JSON.stringify(sig))}` });
        else seeds.push(db.upsertSnapshot(env.DB, id, sig)); // only the past changed
      }
    }
    if (seeds.length) await env.DB.batch(seeds);
    run.changedHawkers = changed.length;

    if (changed.length) {
      // Group per subscriber, skipping anyone already told about this exact version.
      const seen = await db.sentKeys(env.DB, [...new Set(changed.flatMap((c) => (watchers.get(c.hawker.id) ?? []).map((s) => s.chatId)))]);
      const perChat = new Map<number, { sub: Subscriber; items: typeof changed }>();
      for (const c of changed) {
        for (const sub of watchers.get(c.hawker.id) ?? []) {
          if (seen.get(sub.chatId)?.has(`${c.hawker.id}|${c.key}`)) continue;
          const entry = perChat.get(sub.chatId) ?? { sub, items: [] };
          entry.items.push(c);
          perChat.set(sub.chatId, entry);
        }
      }
      let unfinished = false;
      for (const { sub, items } of perChat.values()) {
        if (halted || budget <= 0) {
          unfinished = true;
          run.capped = run.capped || budget <= 0;
          break;
        }
        const r = await deliver(
          sub,
          "change",
          changeMessage(env, base, items),
          items.map((i) => `${i.hawker.name}: ${i.lines.join("; ")}`).join(" | "),
          items.map((i) => db.insertSent(env.DB, sub.chatId, i.hawker.id, i.key)),
        );
        if (r.ok) run.changeMessages++;
        else if (!r.gone) unfinished = true;
      }
      // Move the snapshot on only once every watcher has been dealt with.
      if (!unfinished) await env.DB.batch(changed.map((c) => db.upsertSnapshot(env.DB, c.hawker.id, c.sig)));
    }
  }

  if (hour === ALERT_HOUR && opts.trigger === "cron") await db.prune(env.DB); // once a day
  return record(env, run);
}

async function record(env: AlertEnv, run: AlertRun): Promise<AlertRun> {
  // Quiet cron runs (nothing checked or sent) aren't worth a slot in the history.
  const quiet = run.trigger === "cron" && !run.error && !run.checked && !run.changedHawkers && !run.failed;
  if (!quiet || run.paused) {
    const runs = (await db.getMeta<AlertRun[]>(env.DB, "alertRuns")) ?? [];
    await db.setMeta(env.DB, "alertRuns", [run, ...runs].slice(0, 40)).run();
  }
  await db.setMeta(env.DB, "lastRunAt", run.at).run();
  return run;
}

// --------------------------------------------------------- one-off messages

export async function sendWelcome(env: AlertEnv, sub: Subscriber, hawkers: Hawker[], base: string): Promise<Send> {
  const names = sub.favourites.map((id) => hawkers.find((h) => h.id === id)?.name).filter((n): n is string => !!n);
  const watch = names.length
    ? `Watching ${names.length === 1 ? escapeHtml(names[0]) : `${names.length} hawkers`}.`
    : "Star a hawker in the app to start watching it.";
  const html = [
    "🔔 <b>HawkerGoWhere alerts are on</b>",
    "",
    "I'll message you around 8am on any day one of your favourites is closed, and when NEA changes their dates.",
    "",
    watch,
  ]
    .filter((l): l is string => l !== null)
    .join("\n");
  const r = await sendHtml(env, sub.chatId, html, origin(env, base));
  await db.insertLog(env.DB, { chatId: sub.chatId, kind: "welcome", summary: "Alerts turned on", ok: r.ok, error: r.error }).run();
  return r;
}

export async function sendTest(env: AlertEnv, sub: Subscriber, hawkers: Hawker[], base: string): Promise<Send> {
  const today = todaySg();
  const mine = sub.favourites.map((id) => hawkers.find((h) => h.id === id)).filter((h): h is Hawker => !!h);
  // Show the real format: the next closure of each favourite, as if it were due.
  const items = mine
    .map((hawker) => ({ hawker, closures: hawker.closures.filter((c): c is DatedClosure => !!c.start && !!c.end && c.end >= today).slice(0, 1) }))
    .filter((i) => i.closures.length)
    .sort((a, b) => a.closures[0].start.localeCompare(b.closures[0].start))
    .slice(0, 5);
  const html = items.length
    ? `🔔 <b>Test alert</b>, this is what yours look like:\n\n${closureMessage(env, origin(env, base), items, today)}`
    : `🔔 <b>Test alert from HawkerGoWhere</b>\n\nIt works. ${mine.length ? "None of your favourites has a closure scheduled yet." : "Star some hawkers to start watching them."}`;
  const r = await sendHtml(env, sub.chatId, html, origin(env, base));
  const stmts = [db.insertLog(env.DB, { chatId: sub.chatId, kind: "test", summary: "Test message", ok: r.ok, error: r.error })];
  if (r.gone) stmts.push(db.setReachable(env.DB, sub.chatId, false));
  await env.DB.batch(stmts);
  return r;
}

/** Admin broadcast. `text` is plain text from the admin; it's escaped, newlines kept. */
export async function sendBroadcast(env: AlertEnv, chatIds: number[], text: string, base: string) {
  let sent = 0;
  let failed = 0;
  const html = `📣 ${escapeHtml(text)}`;
  for (const chatId of chatIds) {
    const r = await sendHtml(env, chatId, html, origin(env, base));
    const stmts = [db.insertLog(env.DB, { chatId, kind: "broadcast", summary: text.slice(0, 120), ok: r.ok, error: r.error })];
    if (r.gone) stmts.push(db.setReachable(env.DB, chatId, false));
    await env.DB.batch(stmts);
    if (r.ok) sent++;
    else failed++;
    if (r.retryAfter !== null) return { sent, failed, halted: true };
  }
  return { sent, failed, halted: false };
}
