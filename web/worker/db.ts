/** D1 access. Every SQL statement in the Worker lives here. */

import type { AdminStats, LogEntry, LogKind, Subscriber } from "../shared/types";
import type { SigEntry } from "../shared/alerts";

type Row = Record<string, unknown>;

const parse = <T>(v: unknown, fallback: T): T => {
  try {
    return typeof v === "string" ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};

const LOG_KINDS: LogKind[] = ["closure", "change", "test", "broadcast", "welcome"];

function subscriberFromRow(r: Row, favourites: string[] = []): Subscriber {
  return {
    chatId: Number(r.chat_id),
    firstName: (r.first_name as string | null) ?? null,
    username: (r.username as string | null) ?? null,
    enabled: Boolean(r.enabled),
    reachable: Boolean(r.reachable),
    blocked: Boolean(r.blocked),
    blockedReason: (r.blocked_reason as string | null) ?? null,
    lastCheckedOn: (r.last_checked_on as string | null) ?? null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    favourites,
  };
}

function logFromRow(r: Row): LogEntry {
  const kind = String(r.kind) as LogKind;
  return {
    id: Number(r.id),
    chatId: Number(r.chat_id),
    kind: LOG_KINDS.includes(kind) ? kind : "closure",
    summary: (r.summary as string | null) ?? null,
    ok: Boolean(r.ok),
    error: (r.error as string | null) ?? null,
    sentAt: String(r.sent_at),
  };
}

const ids = (xs: (number | string)[]) => JSON.stringify(xs);

// ---------------------------------------------------------------- subscribers

export async function getSubscriber(db: D1Database, chatId: number): Promise<Subscriber | null> {
  const [sub, favs] = await db.batch([
    db.prepare("SELECT * FROM subscribers WHERE chat_id = ?1").bind(chatId),
    db.prepare("SELECT hawker_id FROM favourites WHERE chat_id = ?1 ORDER BY created_at, hawker_id").bind(chatId),
  ]);
  const row = (sub.results as Row[])[0];
  return row ? subscriberFromRow(row, (favs.results as Row[]).map((f) => String(f.hawker_id))) : null;
}

export async function allSubscribers(db: D1Database): Promise<Subscriber[]> {
  const [subs, favs] = await db.batch([
    db.prepare("SELECT * FROM subscribers ORDER BY created_at DESC"),
    db.prepare("SELECT chat_id, hawker_id FROM favourites ORDER BY created_at, hawker_id"),
  ]);
  const byChat = new Map<number, string[]>();
  for (const f of favs.results as Row[]) {
    const id = Number(f.chat_id);
    byChat.set(id, [...(byChat.get(id) ?? []), String(f.hawker_id)]);
  }
  return (subs.results as Row[]).map((r) => subscriberFromRow(r, byChat.get(Number(r.chat_id)) ?? []));
}

export type SubscriberWrite = {
  chatId: number;
  firstName: string | null;
  username: string | null;
  enabled: boolean;
};

/** Saving settings also marks the chat reachable again: the user is clearly around. */
export function upsertSubscriber(db: D1Database, s: SubscriberWrite): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO subscribers (chat_id, first_name, username, enabled, reachable)
       VALUES (?1, ?2, ?3, ?4, 1)
       ON CONFLICT(chat_id) DO UPDATE SET
         first_name = COALESCE(excluded.first_name, subscribers.first_name),
         username = COALESCE(excluded.username, subscribers.username),
         enabled = excluded.enabled, reachable = 1, updated_at = datetime('now')`,
    )
    .bind(s.chatId, s.firstName, s.username, s.enabled ? 1 : 0);
}

/** Replace a chat's watch list. */
export function setFavourites(db: D1Database, chatId: number, hawkerIds: string[]): D1PreparedStatement[] {
  return [
    db.prepare("DELETE FROM favourites WHERE chat_id = ?1 AND hawker_id NOT IN (SELECT value FROM json_each(?2))").bind(chatId, ids(hawkerIds)),
    db
      .prepare("INSERT OR IGNORE INTO favourites (chat_id, hawker_id) SELECT ?1, value FROM json_each(?2)")
      .bind(chatId, ids(hawkerIds)),
  ];
}

export async function deleteSubscriber(db: D1Database, chatId: number) {
  await db.batch([
    db.prepare("DELETE FROM favourites WHERE chat_id = ?1").bind(chatId),
    db.prepare("DELETE FROM sent_alerts WHERE chat_id = ?1").bind(chatId),
    db.prepare("DELETE FROM subscribers WHERE chat_id = ?1").bind(chatId),
  ]);
}

export function setBlocked(db: D1Database, chatId: number, blocked: boolean, reason: string | null) {
  return db
    .prepare("UPDATE subscribers SET blocked = ?2, blocked_reason = ?3, updated_at = datetime('now') WHERE chat_id = ?1")
    .bind(chatId, blocked ? 1 : 0, blocked ? reason : null)
    .run();
}

export function setReachable(db: D1Database, chatId: number, reachable: boolean): D1PreparedStatement {
  return db.prepare("UPDATE subscribers SET reachable = ?2 WHERE chat_id = ?1").bind(chatId, reachable ? 1 : 0);
}

export function markChecked(db: D1Database, chatId: number, day: string): D1PreparedStatement {
  return db.prepare("UPDATE subscribers SET last_checked_on = ?2 WHERE chat_id = ?1").bind(chatId, day);
}

// ------------------------------------------------------------- alert runs

const LIVE = "s.enabled = 1 AND s.blocked = 0 AND s.reachable = 1";

/** Subscribers not yet checked today, oldest check first. */
export async function dueSubscribers(db: D1Database, today: string, limit: number): Promise<Subscriber[]> {
  const where = `${LIVE} AND (s.last_checked_on IS NULL OR s.last_checked_on < ?1)`;
  const [subs, favs] = await db.batch([
    db.prepare(`SELECT s.* FROM subscribers s WHERE ${where} ORDER BY s.last_checked_on, s.chat_id LIMIT ?2`).bind(today, limit),
    db
      .prepare(
        `SELECT f.chat_id, f.hawker_id FROM favourites f WHERE f.chat_id IN
           (SELECT s.chat_id FROM subscribers s WHERE ${where} ORDER BY s.last_checked_on, s.chat_id LIMIT ?2)`,
      )
      .bind(today, limit),
  ]);
  const byChat = new Map<number, string[]>();
  for (const f of favs.results as Row[]) {
    const id = Number(f.chat_id);
    byChat.set(id, [...(byChat.get(id) ?? []), String(f.hawker_id)]);
  }
  return (subs.results as Row[]).map((r) => subscriberFromRow(r, byChat.get(Number(r.chat_id)) ?? []));
}

/** chatId → set of "hawkerId|closureKey" already announced. */
export async function sentKeys(db: D1Database, chatIds: number[]): Promise<Map<number, Set<string>>> {
  const out = new Map<number, Set<string>>();
  if (!chatIds.length) return out;
  const { results } = await db
    .prepare("SELECT chat_id, hawker_id, closure_key FROM sent_alerts WHERE chat_id IN (SELECT value FROM json_each(?1))")
    .bind(ids(chatIds))
    .all<Row>();
  for (const r of results) {
    const id = Number(r.chat_id);
    if (!out.has(id)) out.set(id, new Set());
    out.get(id)!.add(`${r.hawker_id}|${r.closure_key}`);
  }
  return out;
}

export function insertSent(db: D1Database, chatId: number, hawkerId: string, key: string): D1PreparedStatement {
  return db.prepare("INSERT OR IGNORE INTO sent_alerts (chat_id, hawker_id, closure_key) VALUES (?1, ?2, ?3)").bind(chatId, hawkerId, key);
}

/** Hawkers on at least one live subscriber's list, with who watches them. */
export async function changeWatchers(db: D1Database): Promise<Map<string, Subscriber[]>> {
  const { results } = await db
    .prepare(`SELECT f.hawker_id, s.* FROM favourites f JOIN subscribers s ON s.chat_id = f.chat_id WHERE ${LIVE}`)
    .all<Row>();
  const out = new Map<string, Subscriber[]>();
  for (const r of results) {
    const id = String(r.hawker_id);
    out.set(id, [...(out.get(id) ?? []), subscriberFromRow(r)]);
  }
  return out;
}

/** Every hawker someone watches (for seeding snapshots), regardless of their settings. */
export async function watchedHawkers(db: D1Database): Promise<string[]> {
  const { results } = await db.prepare("SELECT DISTINCT hawker_id FROM favourites").all<Row>();
  return results.map((r) => String(r.hawker_id));
}

export async function snapshots(db: D1Database): Promise<Map<string, SigEntry[]>> {
  const { results } = await db.prepare("SELECT hawker_id, closures FROM snapshots").all<Row>();
  return new Map(results.map((r) => [String(r.hawker_id), parse<SigEntry[]>(r.closures, [])]));
}

export function upsertSnapshot(db: D1Database, hawkerId: string, sig: SigEntry[]): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO snapshots (hawker_id, closures) VALUES (?1, ?2)
       ON CONFLICT(hawker_id) DO UPDATE SET closures = excluded.closures, updated_at = datetime('now')`,
    )
    .bind(hawkerId, JSON.stringify(sig));
}

/** Live subscribers for a broadcast, in a stable order so the client can page through. */
export async function broadcastTargets(db: D1Database, offset: number, limit: number): Promise<{ chatIds: number[]; total: number }> {
  const [page, count] = await db.batch([
    db.prepare(`SELECT s.chat_id FROM subscribers s WHERE ${LIVE} ORDER BY s.chat_id LIMIT ?1 OFFSET ?2`).bind(limit, offset),
    db.prepare(`SELECT COUNT(*) AS n FROM subscribers s WHERE ${LIVE}`),
  ]);
  return { chatIds: (page.results as Row[]).map((r) => Number(r.chat_id)), total: Number((count.results as Row[])[0]?.n ?? 0) };
}

// --------------------------------------------------------------------- log

export function insertLog(
  db: D1Database,
  e: { chatId: number; kind: LogKind; summary: string | null; ok: boolean; error: string | null },
): D1PreparedStatement {
  return db
    .prepare("INSERT INTO message_log (chat_id, kind, summary, ok, error) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(e.chatId, e.kind, e.summary?.slice(0, 300) ?? null, e.ok ? 1 : 0, e.error?.slice(0, 300) ?? null);
}

export async function logFor(db: D1Database, chatId: number, limit: number): Promise<LogEntry[]> {
  const { results } = await db.prepare("SELECT * FROM message_log WHERE chat_id = ?1 ORDER BY id DESC LIMIT ?2").bind(chatId, limit).all<Row>();
  return results.map(logFromRow);
}

export async function recentLog(db: D1Database, limit: number): Promise<LogEntry[]> {
  const { results } = await db.prepare("SELECT * FROM message_log ORDER BY id DESC LIMIT ?1").bind(limit).all<Row>();
  return results.map(logFromRow);
}

export async function lastTestAt(db: D1Database, chatId: number): Promise<string | null> {
  const row = await db
    .prepare("SELECT sent_at FROM message_log WHERE chat_id = ?1 AND kind = 'test' ORDER BY id DESC LIMIT 1")
    .bind(chatId)
    .first<Row>();
  return row ? String(row.sent_at) : null;
}

export async function stats(db: D1Database): Promise<AdminStats> {
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM subscribers) AS total,
         (SELECT COUNT(*) FROM subscribers s WHERE ${LIVE}) AS active,
         (SELECT COUNT(*) FROM subscribers WHERE enabled = 0 AND blocked = 0) AS paused,
         (SELECT COUNT(*) FROM subscribers WHERE reachable = 0 AND blocked = 0) AS unreachable,
         (SELECT COUNT(*) FROM subscribers WHERE blocked = 1) AS blocked,
         (SELECT COUNT(DISTINCT hawker_id) FROM favourites) AS watched,
         (SELECT COUNT(*) FROM message_log WHERE ok = 1 AND sent_at >= datetime('now', '-7 days')) AS sent7d,
         (SELECT COUNT(*) FROM message_log WHERE ok = 0 AND sent_at >= datetime('now', '-7 days')) AS failed7d`,
    )
    .first<Row>();
  const n = (k: string) => Number(row?.[k] ?? 0);
  return {
    total: n("total"),
    active: n("active"),
    paused: n("paused"),
    unreachable: n("unreachable"),
    blocked: n("blocked"),
    watched: n("watched"),
    sent7d: n("sent7d"),
    failed7d: n("failed7d"),
  };
}

/** Old log rows and alerts for closures long over, so tables stay small. */
export function prune(db: D1Database) {
  return db.batch([
    db.prepare("DELETE FROM message_log WHERE sent_at < datetime('now', '-90 days')"),
    // Closure keys end in the closure's last day (kind:start:end); change keys don't.
    db.prepare(
      `DELETE FROM sent_alerts WHERE
         (closure_key LIKE 'change:%' AND sent_at < datetime('now', '-120 days'))
         OR (closure_key NOT LIKE 'change:%' AND substr(closure_key, -10) < date('now', '-30 days'))`,
    ),
  ]);
}

// -------------------------------------------------------------------- meta

export async function getMeta<T>(db: D1Database, key: string): Promise<T | null> {
  const row = await db.prepare("SELECT value FROM meta WHERE key = ?1").bind(key).first<Row>();
  return row ? parse<T | null>(row.value, null) : null;
}

export function setMeta(db: D1Database, key: string, value: unknown): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO meta (key, value) VALUES (?1, ?2)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
    )
    .bind(key, JSON.stringify(value));
}
