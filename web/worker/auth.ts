/**
 * Who is calling.
 *
 *  * Mini App: `Authorization: tma <initData>`. Telegram signs initData with a
 *    key derived from the bot token, so verifying it here *is* the session.
 *  * Web: the Telegram Login Widget posts a signed user to /api/auth/telegram,
 *    which is exchanged for an HttpOnly session cookie (HMAC-signed, 30 days).
 *  * Local dev: HAWKER_DEV_USER_ID stands in for a Telegram user, only on localhost.
 *
 * Reading hawker data stays anonymous.
 */

import type { TgUser } from "../shared/types";

/** A leaked initData would otherwise be a permanent credential. */
const INIT_DATA_MAX_AGE = 24 * 60 * 60;
/** The login widget's payload only has to survive the round trip to us. */
const LOGIN_MAX_AGE = 24 * 60 * 60;
export const SESSION_DAYS = 30;
export const SESSION_COOKIE = "hgw_session";

const enc = new TextEncoder();

async function hmac(key: ArrayBuffer | Uint8Array, message: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(message));
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** Constant-time string compare. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const checkString = (entries: [string, string][]) =>
  entries
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");

function fresh(authDate: number, maxAge: number, now: number): boolean {
  if (!Number.isFinite(authDate)) return false;
  const age = now / 1000 - authDate;
  return age <= maxAge && age >= -300;
}

/**
 * Mini App initData. Secret = HMAC_SHA256(key="WebAppData", msg=botToken);
 * the literal "WebAppData" is the key.
 */
export async function verifyInitData(
  initData: string,
  botToken: string,
  now = Date.now(),
): Promise<(TgUser & { canWrite: boolean }) | null> {
  if (!initData || !botToken) return null;
  const params = new URLSearchParams(initData);
  const received = params.get("hash");
  if (!received) return null;
  params.delete("hash");
  const secret = await hmac(enc.encode("WebAppData"), botToken);
  const expected = hex(await hmac(secret, checkString([...params.entries()])));
  if (!safeEqual(expected, received)) return null;
  if (!fresh(Number(params.get("auth_date")), INIT_DATA_MAX_AGE, now)) return null;

  try {
    const user = JSON.parse(params.get("user") ?? "null") as {
      id: number;
      first_name?: string;
      username?: string;
      photo_url?: string;
      allows_write_to_pm?: boolean;
    } | null;
    if (!user?.id) return null;
    return {
      id: Number(user.id),
      firstName: user.first_name ?? null,
      username: user.username ?? null,
      photoUrl: user.photo_url ?? null,
      canWrite: user.allows_write_to_pm === true,
    };
  } catch {
    return null;
  }
}

export type LoginWidgetData = Record<string, string | number | undefined> & { id: number | string; hash: string; auth_date: number | string };

/** Telegram Login Widget. Secret = SHA256(botToken); same check string as initData. */
export async function verifyLoginWidget(data: LoginWidgetData, botToken: string, now = Date.now()): Promise<TgUser | null> {
  if (!data || typeof data.hash !== "string" || !botToken) return null;
  const entries = Object.entries(data)
    .filter(([k, v]) => k !== "hash" && v !== undefined && v !== null)
    .map(([k, v]) => [k, String(v)] as [string, string]);
  const secret = await crypto.subtle.digest("SHA-256", enc.encode(botToken));
  const expected = hex(await hmac(secret, checkString(entries)));
  if (!safeEqual(expected, data.hash)) return null;
  if (!fresh(Number(data.auth_date), LOGIN_MAX_AGE, now)) return null;
  const id = Number(data.id);
  if (!Number.isInteger(id) || id <= 0) return null;
  return {
    id,
    firstName: typeof data.first_name === "string" ? data.first_name : null,
    username: typeof data.username === "string" ? data.username : null,
    photoUrl: typeof data.photo_url === "string" ? data.photo_url : null,
  };
}

// ---------------------------------------------------------------- sessions

export type AuthEnv = {
  HAWKER_BOT_TOKEN?: string;
  SESSION_SECRET?: string;
  HAWKER_DEV_USER_ID?: string;
  ADMIN_IDS?: string;
};

/** SESSION_SECRET if set, else a key derived from the bot token (rotating the token signs everyone out). */
async function sessionKey(env: AuthEnv): Promise<ArrayBuffer | null> {
  if (env.SESSION_SECRET) return enc.encode(env.SESSION_SECRET).buffer as ArrayBuffer;
  if (!env.HAWKER_BOT_TOKEN) return null;
  return hmac(enc.encode("hgw-session-v1"), env.HAWKER_BOT_TOKEN);
}

type SessionBody = { id: number; fn: string | null; un: string | null; ph: string | null; exp: number };

export async function createSession(env: AuthEnv, user: TgUser): Promise<string | null> {
  const key = await sessionKey(env);
  if (!key) return null;
  const body: SessionBody = {
    id: user.id,
    fn: user.firstName,
    un: user.username,
    ph: user.photoUrl ?? null,
    exp: Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400,
  };
  const payload = b64url(enc.encode(JSON.stringify(body)));
  const sig = b64url(new Uint8Array(await hmac(key, payload)));
  return `${payload}.${sig}`;
}

async function readSession(env: AuthEnv, token: string): Promise<TgUser | null> {
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const key = await sessionKey(env);
  if (!key) return null;
  const expected = b64url(new Uint8Array(await hmac(key, payload)));
  if (!safeEqual(expected, sig)) return null;
  try {
    const body = JSON.parse(new TextDecoder().decode(fromB64url(payload))) as SessionBody;
    if (!body.id || body.exp < Date.now() / 1000) return null;
    return { id: body.id, firstName: body.fn, username: body.un, photoUrl: body.ph };
  } catch {
    return null;
  }
}

export function cookie(request: Request, name: string): string | null {
  const raw = request.headers.get("cookie") ?? "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

export function sessionCookie(request: Request, value: string | null): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  const age = value ? SESSION_DAYS * 86400 : 0;
  return `${SESSION_COOKIE}=${value ?? ""}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type Caller = { user: TgUser & { canWrite?: boolean }; via: "telegram" | "session" | "dev" };

export async function currentUser(request: Request, env: AuthEnv): Promise<{ caller: Caller | null; reason: string }> {
  const header = request.headers.get("authorization") ?? "";
  if (header.toLowerCase().startsWith("tma ")) {
    if (!env.HAWKER_BOT_TOKEN) return { caller: null, reason: "HAWKER_BOT_TOKEN is not configured" };
    const user = await verifyInitData(header.slice(4), env.HAWKER_BOT_TOKEN);
    if (!user) console.warn("Rejected initData (bad signature or stale)");
    return user
      ? { caller: { user, via: "telegram" }, reason: "" }
      : { caller: null, reason: "Telegram sign-in could not be verified. Reopen the app from the bot." };
  }

  const token = cookie(request, SESSION_COOKIE);
  if (token) {
    const user = await readSession(env, token);
    if (user) return { caller: { user, via: "session" }, reason: "" };
  }

  const host = new URL(request.url).hostname;
  if (env.HAWKER_DEV_USER_ID && (LOCAL_HOSTS.has(host) || host.endsWith(".localhost"))) {
    return {
      caller: { user: { id: Number(env.HAWKER_DEV_USER_ID), firstName: "Dev", username: "dev", canWrite: true }, via: "dev" },
      reason: "",
    };
  }
  return { caller: null, reason: "Sign in with Telegram to get alerts." };
}

/** Cookie-authenticated writes must come from our own pages. */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}

/** Owners: ADMIN_IDS in wrangler.jsonc. Admins added in the app are checked in index.ts. */
export function owners(env: AuthEnv): number[] {
  return (env.ADMIN_IDS ?? "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}
