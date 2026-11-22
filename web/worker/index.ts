/**
 * HawkerGoWhere API + static frontend, one Worker. Alerts live in D1.
 *
 * Public (anonymous)
 *   GET  /api/hawkers              all hawkers, normalised (see shared/types.ts)
 *   GET  /api/hawkers/:id          one hawker
 *   GET  /api/closures?date=…      hawkers closed on a date (YYYY-MM-DD, default today SGT)
 *   GET  /api/health               source freshness
 *   GET  /api/settings             alert choices + banner
 *
 * Sign-in
 *   POST /api/auth/telegram        Telegram Login Widget payload → session cookie
 *   POST /api/auth/logout
 *
 * Signed-in user (Mini App initData, or the session cookie)
 *   GET    /api/me                 the caller, their alert settings and favourites, recent messages
 *   PUT    /api/me/subscription    {enabled, favourites?} turn alerts on or off
 *   DELETE /api/me/subscription    turn alerts off and forget everything
 *   PUT    /api/me/favourites      {ids} replace the watch list
 *   POST   /api/me/test            send a test message
 *
 * Admin (ADMIN_IDS only)
 *   GET    /api/admin                       everything for the admin screen
 *   PUT    /api/admin/settings
 *   POST   /api/admin/run                   run the alert pass now, ignoring people's hours
 *   POST   /api/admin/broadcast             {text, offset, test?} one page of a broadcast
 *   PUT    /api/admin/subscribers/:id       {enabled, favourites?}
 *   DELETE /api/admin/subscribers/:id
 *   POST   /api/admin/subscribers/:id/block {blocked, reason}
 *   POST   /api/admin/subscribers/:id/test
 *   GET    /api/admin/subscribers/:id/log
 */

import { mergeSettings, publicSettings, validateSettings, MAX_FAVOURITES, type AppSettings } from "../shared/settings";
import type { AdminPayload, AlertRun, Hawker, Me, SubscriptionInput } from "../shared/types";
import { todaySg } from "../shared/dates";
import { runAlerts, sendBroadcast, sendTest, sendWelcome } from "./alerts";
import { createSession, currentUser, owners, sameOrigin, sessionCookie, verifyLoginWidget, type Caller, type LoginWidgetData } from "./auth";
import { getData, type Cached } from "./data";
import * as db from "./db";

export interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  DATA_URL: string;
  GITHUB_TOKEN?: string;
  CACHE_TTL_SECONDS?: string;
  ADMIN_IDS?: string;
  HAWKER_BOT_TOKEN?: string;
  SESSION_SECRET?: string;
  HAWKER_DEV_USER_ID?: string;
  TG_APP_LINK?: string;
  PUBLIC_URL?: string;
  MAX_SENDS_PER_RUN?: string;
  HAWKER_DRY_RUN?: string;
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

function closedOn(hawker: Hawker, date: string) {
  return hawker.closures.filter((c) => c.start && c.end && c.start <= date && date <= c.end);
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
  "access-control-allow-headers": "content-type, if-none-match",
  "access-control-expose-headers": "etag, x-data-stale",
};

function json(body: unknown, init: ResponseInit & { etag?: string; stale?: boolean } = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  if (init.etag) headers.set("etag", init.etag);
  if (init.stale) headers.set("x-data-stale", "1");
  if (!headers.has("cache-control")) {
    headers.set("cache-control", "public, max-age=300, stale-while-revalidate=86400");
  }
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { ...init, headers });
}

/** Personal responses: never cached, never shared cross-origin. */
function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(body), { ...init, headers });
}

function error(status: number, message: string): Response {
  return json({ error: message }, { status, headers: { "cache-control": "no-store" } });
}

async function body<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new HttpError(400, "Body must be JSON");
  }
}

const int = (v: unknown, name: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n)) throw new HttpError(400, `${name} must be an integer`);
  return n;
};

// ------------------------------------------------------------------ helpers

async function getSettings(env: Env): Promise<AppSettings> {
  return mergeSettings(await db.getMeta<Partial<AppSettings>>(env.DB, "settings"));
}

async function hawkers(env: Env, ctx: ExecutionContext): Promise<Hawker[]> {
  try {
    return (await getData(env, ctx)).entry.payload.hawkers;
  } catch {
    throw new HttpError(502, "Hawker data is temporarily unavailable");
  }
}

function parseInput(raw: Partial<SubscriptionInput>): SubscriptionInput {
  return {
    enabled: raw?.enabled !== false,
    favourites: Array.isArray(raw?.favourites) ? raw.favourites.map(String) : undefined,
  };
}

/** Known hawker ids only, de-duplicated, capped. */
function cleanFavourites(input: unknown, all: Hawker[], max = MAX_FAVOURITES): string[] {
  if (!Array.isArray(input)) throw new HttpError(400, "ids must be a list");
  const known = new Set(all.map((h) => h.id));
  const out = [...new Set(input.map(String))].filter((id) => known.has(id));
  if (out.length > max) throw new HttpError(400, `You can watch up to ${max} hawkers`);
  return out;
}

const baseUrl = (request: Request) => new URL(request.url).origin;

function telegramError(why: string | null): HttpError {
  const reason = why ?? "unknown error";
  if (/unauthorized/i.test(reason)) return new HttpError(502, "The bot token is invalid. Check the HAWKER_BOT_TOKEN secret.");
  if (/blocked|deactivated|chat not found|can't initiate|forbidden/i.test(reason)) {
    return new HttpError(409, "The bot can't message you yet. Open @HawkerGoWhereBot and press Start, then try again.");
  }
  return new HttpError(502, `Telegram refused: ${reason}`);
}

async function testAllowed(env: Env, chatId: number) {
  const last = await db.lastTestAt(env.DB, chatId);
  if (last && Date.now() - Date.parse(`${last.replace(" ", "T")}Z`) < 60_000) throw new HttpError(429, "One test a minute, please.");
}

// --------------------------------------------------------------------- auth

async function handleAuth(request: Request, env: Env, path: string): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");
  if (!sameOrigin(request)) throw new HttpError(403, "Cross-site request");

  if (path === "/api/auth/logout") {
    return privateJson({ ok: true }, { headers: { "set-cookie": sessionCookie(request, null) } });
  }
  if (path === "/api/auth/telegram") {
    if (!env.HAWKER_BOT_TOKEN) throw new HttpError(500, "HAWKER_BOT_TOKEN is not configured");
    const user = await verifyLoginWidget(await body<LoginWidgetData>(request), env.HAWKER_BOT_TOKEN);
    if (!user) throw new HttpError(401, "Telegram sign-in could not be verified. Try again.");
    const token = await createSession(env, user);
    if (!token) throw new HttpError(500, "Sessions are not configured");
    return privateJson({ ok: true }, { headers: { "set-cookie": sessionCookie(request, token) } });
  }
  throw new HttpError(404, "Not found");
}

// --------------------------------------------------------------------- user

/** The only admins are the ids in ADMIN_IDS (wrangler.jsonc). */
async function roleOf(env: Env, userId: number) {
  const admin = owners(env).includes(userId);
  return { owner: admin, admin, settings: await getSettings(env) };
}

async function me(env: Env, caller: Caller, role: { owner: boolean; admin: boolean }): Promise<Me> {
  const subscriber = await db.getSubscriber(env.DB, caller.user.id);
  const log = subscriber ? await db.logFor(env.DB, caller.user.id, 15) : [];
  const { canWrite: _, ...user } = caller.user;
  return { user, via: caller.via, isAdmin: role.admin, isOwner: role.owner, subscriber, log };
}

async function handleUser(request: Request, env: Env, ctx: ExecutionContext, path: string): Promise<Response> {
  const { caller, reason } = await currentUser(request, env);
  if (!caller) throw new HttpError(401, reason);
  if (caller.via === "session" && request.method !== "GET" && !sameOrigin(request)) throw new HttpError(403, "Cross-site request");
  const role = await roleOf(env, caller.user.id);
  const self = caller.user.id;

  if (path === "/api/me" && request.method === "GET") return privateJson(await me(env, caller, role));

  if (path.startsWith("/api/admin")) {
    if (!role.admin) throw new HttpError(403, "Admins only");
    return handleAdmin(request, env, ctx, path, { ...role, userId: self });
  }

  const existing = await db.getSubscriber(env.DB, self);
  if (existing?.blocked && !role.admin) {
    throw new HttpError(403, existing.blockedReason ? `Alerts were turned off by an admin: ${existing.blockedReason}` : "Alerts were turned off by an admin.");
  }

  if (path === "/api/me/subscription") {
    if (request.method === "DELETE") {
      await db.deleteSubscriber(env.DB, self);
      return privateJson(await me(env, caller, role));
    }
    if (request.method === "PUT") {
      const input = parseInput(await body<Partial<SubscriptionInput>>(request));
      const all = input.favourites || !existing ? await hawkers(env, ctx) : [];
      const stmts = [
        db.upsertSubscriber(env.DB, {
          chatId: self,
          firstName: caller.user.firstName,
          username: caller.user.username,
          enabled: input.enabled,
        }),
      ];
      if (input.favourites) stmts.push(...db.setFavourites(env.DB, self, cleanFavourites(input.favourites, all)));
      await env.DB.batch(stmts);
      const saved = (await db.getSubscriber(env.DB, self))!;
      // First time on: say hello, which also proves the bot can reach them.
      if (!existing) {
        const r = await sendWelcome(env, saved, all, baseUrl(request));
        if (!r.ok) {
          await db.deleteSubscriber(env.DB, self);
          throw telegramError(r.error);
        }
      }
      return privateJson(await me(env, caller, role));
    }
  }

  if (path === "/api/me/favourites" && request.method === "PUT") {
    if (!existing) throw new HttpError(404, "Turn alerts on first");
    const { ids } = await body<{ ids: unknown }>(request);
    await env.DB.batch(db.setFavourites(env.DB, self, cleanFavourites(ids, await hawkers(env, ctx))));
    return privateJson({ favourites: (await db.getSubscriber(env.DB, self))?.favourites ?? [] });
  }

  if (path === "/api/me/test" && request.method === "POST") {
    if (!existing) throw new HttpError(404, "Turn alerts on first");
    if (!role.admin) await testAllowed(env, self);
    const r = await sendTest(env, existing, await hawkers(env, ctx), baseUrl(request));
    if (!r.ok) throw telegramError(r.error);
    return privateJson(await me(env, caller, role));
  }

  throw new HttpError(404, "Not found");
}

// -------------------------------------------------------------------- admin

async function handleAdmin(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  path: string,
  role: { settings: AppSettings; userId: number },
): Promise<Response> {
  if (path === "/api/admin" && request.method === "GET") {
    const [subscribers, log, runs, stats, lastRunAt] = await Promise.all([
      db.allSubscribers(env.DB),
      db.recentLog(env.DB, 150),
      db.getMeta<AlertRun[]>(env.DB, "alertRuns"),
      db.stats(env.DB),
      db.getMeta<string>(env.DB, "lastRunAt"),
    ]);
    return privateJson({
      subscribers,
      log,
      runs: runs ?? [],
      settings: role.settings,
      owners: owners(env),
      stats,
      lastRunAt,
    } satisfies AdminPayload & { lastRunAt: string | null });
  }

  if (path === "/api/admin/settings" && request.method === "PUT") {
    const next = validateSettings(await body<AppSettings>(request));
    await db.setMeta(env.DB, "settings", next).run();
    return privateJson({ settings: next });
  }

  if (path === "/api/admin/run" && request.method === "POST") {
    const run = await runAlerts(env, await hawkers(env, ctx), role.settings, { trigger: "manual", ignoreHour: true, base: baseUrl(request) });
    return privateJson({ run });
  }

  if (path === "/api/admin/broadcast" && request.method === "POST") {
    const { text, offset = 0, test } = await body<{ text: string; offset?: number; test?: boolean }>(request);
    const message = String(text ?? "").trim();
    if (!message) throw new HttpError(400, "Write a message first");
    if (message.length > 2000) throw new HttpError(400, "Keep it under 2,000 characters");
    if (test) {
      const r = await sendBroadcast(env, [role.userId], message, baseUrl(request));
      if (!r.sent) throw new HttpError(502, "Couldn't send the test to you. Have you started the bot?");
      return privateJson({ sent: 1, failed: 0, total: 1, nextOffset: null });
    }
    // One page per request keeps each call well inside the Workers subrequest limit.
    const page = Math.max(1, Number(env.MAX_SENDS_PER_RUN ?? 40) || 40);
    const { chatIds, total } = await db.broadcastTargets(env.DB, int(offset, "offset"), page);
    const r = await sendBroadcast(env, chatIds, message, baseUrl(request));
    const done = int(offset, "offset") + r.sent + r.failed;
    return privateJson({ sent: r.sent, failed: r.failed, total, halted: r.halted, nextOffset: done < total && chatIds.length ? done : null });
  }

  const m = /^\/api\/admin\/subscribers\/(\d+)(?:\/(block|test|log))?$/.exec(path);
  if (m) {
    const chatId = int(m[1], "chatId");
    const existing = await db.getSubscriber(env.DB, chatId);
    if (!existing) throw new HttpError(404, "No such subscriber");
    const action = m[2];

    if (!action && request.method === "PUT") {
      const input = parseInput(await body<Partial<SubscriptionInput>>(request));
      const stmts = [db.upsertSubscriber(env.DB, { ...existing, enabled: input.enabled, chatId })];
      if (input.favourites) stmts.push(...db.setFavourites(env.DB, chatId, cleanFavourites(input.favourites, await hawkers(env, ctx), 200)));
      await env.DB.batch(stmts);
      return privateJson({ subscriber: await db.getSubscriber(env.DB, chatId) });
    }
    if (!action && request.method === "DELETE") {
      await db.deleteSubscriber(env.DB, chatId);
      return privateJson({ ok: true });
    }
    if (action === "block" && request.method === "POST") {
      const { blocked, reason } = await body<{ blocked: boolean; reason?: string | null }>(request);
      await db.setBlocked(env.DB, chatId, Boolean(blocked), reason ? String(reason).slice(0, 200) : null);
      return privateJson({ subscriber: await db.getSubscriber(env.DB, chatId) });
    }
    if (action === "test" && request.method === "POST") {
      const r = await sendTest(env, existing, await hawkers(env, ctx), baseUrl(request));
      if (!r.ok) throw new HttpError(502, `Telegram refused: ${r.error}`);
      return privateJson({ subscriber: await db.getSubscriber(env.DB, chatId) });
    }
    if (action === "log" && request.method === "GET") {
      return privateJson({ log: await db.logFor(env.DB, chatId, 60) });
    }
  }

  throw new HttpError(404, "Not found");
}

// ------------------------------------------------------------------- public

async function handlePublic(request: Request, env: Env, ctx: ExecutionContext, url: URL, path: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return error(405, "Method not allowed");

  if (path === "/api/settings") {
    return json(publicSettings(await getSettings(env)), { headers: { "cache-control": "public, max-age=30" } });
  }

  let data: { entry: Cached; stale: boolean };
  try {
    data = await getData(env, ctx);
  } catch (e) {
    console.error("no data available", e);
    return error(502, "Hawker data is temporarily unavailable");
  }
  const { entry, stale } = data;

  if (path === "/api/health") {
    return json(
      { ok: true, count: entry.payload.count, lastModified: entry.payload.lastModified, fetchedAt: entry.payload.fetchedAt, stale },
      { headers: { "cache-control": "no-store" } },
    );
  }

  if (path === "/api/hawkers") {
    if (request.headers.get("if-none-match") === entry.etag) {
      return new Response(null, { status: 304, headers: { ...CORS, etag: entry.etag } });
    }
    return json(entry.body, { etag: entry.etag, stale });
  }

  const one = /^\/api\/hawkers\/([a-z0-9-]+)$/.exec(path);
  if (one) {
    const hawker = entry.payload.hawkers.find((h) => h.id === one[1]);
    if (!hawker) return error(404, "Hawker not found");
    return json({ lastModified: entry.payload.lastModified, hawker }, { stale });
  }

  if (path === "/api/closures") {
    const date = url.searchParams.get("date") ?? todaySg();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return error(400, "date must be YYYY-MM-DD");
    const closed = entry.payload.hawkers
      .map((h) => ({ hawker: h, closures: closedOn(h, date) }))
      .filter((x) => x.closures.length)
      .map(({ hawker, closures }) => ({ id: hawker.id, name: hawker.name, address: hawker.address, closures }));
    return json({ date, lastModified: entry.payload.lastModified, count: closed.length, closed }, { stale });
  }

  return error(404, "Not found");
}

async function handleApi(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  try {
    if (path.startsWith("/api/auth/")) return await handleAuth(request, env, path);
    if (path === "/api/me" || path.startsWith("/api/me/") || path === "/api/admin" || path.startsWith("/api/admin/")) {
      return await handleUser(request, env, ctx, path);
    }
    return await handlePublic(request, env, ctx, url, path);
  } catch (e) {
    if (e instanceof HttpError) return privateJson({ error: e.message }, { status: e.status });
    console.error("unhandled", e);
    return privateJson({ error: "Something went wrong" }, { status: 500 });
  }
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) return handleApi(request, env, ctx);
    return env.ASSETS.fetch(request);
  },

  /** Hourly (wrangler.jsonc triggers): send whatever alerts are due. */
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(
      (async () => {
        const settings = await getSettings(env);
        try {
          const { entry } = await getData(env, ctx);
          const run = await runAlerts(env, entry.payload.hawkers, settings, { trigger: "cron" });
          // Every run, so each trigger shows up in Workers Logs even when nothing was due.
          console.log(
            `cron ${controller.cron}: ${run.paused ? "paused" : `checked ${run.checked}, closures ${run.closureMessages}, changes ${run.changeMessages}, failed ${run.failed}${run.capped ? ", capped" : ""}`}`,
          );
        } catch (e) {
          console.error("alert run failed", e);
          const runs = (await db.getMeta<AlertRun[]>(env.DB, "alertRuns")) ?? [];
          const failed: AlertRun = {
            at: new Date().toISOString(),
            trigger: "cron",
            hour: -1,
            paused: false,
            error: e instanceof Error ? e.message : String(e),
            checked: 0,
            closureMessages: 0,
            changeMessages: 0,
            failed: 0,
            changedHawkers: 0,
            capped: false,
          };
          await db.setMeta(env.DB, "alertRuns", [failed, ...runs].slice(0, 40)).run();
        }
      })(),
    );
  },
} satisfies ExportedHandler<Env>;

