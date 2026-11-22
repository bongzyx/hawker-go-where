/**
 * Hawker data: the JSON that check_for_updates.py commits to GitHub, fetched
 * with an optional token (private repo), normalised once, and cached in three
 * layers: isolate memory → Cache API → GitHub. Stale copies are served
 * immediately while a refresh runs in the background, and served on upstream
 * failure, so a GitHub blip never takes the page (or the alert cron) down.
 */

import { normalize, type RawPayload } from "../shared/normalize";
import type { HawkersPayload } from "../shared/types";

export type DataEnv = { DATA_URL: string; GITHUB_TOKEN?: string; CACHE_TTL_SECONDS?: string };

/** Stale copies are usable for this long after they stop being fresh. */
const MAX_STALE_SECONDS = 24 * 60 * 60;
/** Bump when the normalised shape changes so old cache entries are ignored. */
const CACHE_KEY = "https://hawker-go-where.internal/cache/hawkers/v1";

export type Cached = { payload: HawkersPayload; body: string; etag: string; storedAt: number };

let memory: Cached | null = null;
let inflight: Promise<Cached> | null = null;

function ttlMs(env: DataEnv): number {
  const seconds = Number(env.CACHE_TTL_SECONDS ?? "900");
  return (Number.isFinite(seconds) && seconds > 0 ? seconds : 900) * 1000;
}

async function hash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)]
    .slice(0, 10)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function fetchUpstream(env: DataEnv): Promise<Cached> {
  const headers: Record<string, string> = {
    "User-Agent": "hawker-go-where-worker",
    Accept: "application/json",
  };
  if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;

  const response = await fetch(env.DATA_URL, { headers, cf: { cacheTtl: 0 } });
  if (!response.ok) throw new Error(`Upstream ${response.status} ${response.statusText}`);

  const raw = (await response.json()) as RawPayload;
  if (!raw || !Array.isArray(raw.records)) throw new Error("Upstream payload has no records");

  const payload = normalize(raw);
  // The ETag ignores fetchedAt so clients keep their copy until the data changes.
  const etag = `"${await hash(JSON.stringify(payload.hawkers) + payload.lastModified)}"`;
  return { payload, body: JSON.stringify(payload), etag, storedAt: Date.now() };
}

async function readCacheApi(): Promise<Cached | null> {
  try {
    const hit = await caches.default.match(CACHE_KEY);
    if (!hit) return null;
    const body = await hit.text();
    return {
      payload: JSON.parse(body) as HawkersPayload,
      body,
      etag: hit.headers.get("x-etag") ?? "",
      storedAt: Number(hit.headers.get("x-stored-at") ?? 0),
    };
  } catch {
    return null;
  }
}

async function writeCacheApi(entry: Cached): Promise<void> {
  try {
    await caches.default.put(
      CACHE_KEY,
      new Response(entry.body, {
        headers: {
          "content-type": "application/json",
          "cache-control": `public, max-age=${MAX_STALE_SECONDS}`,
          "x-etag": entry.etag,
          "x-stored-at": String(entry.storedAt),
        },
      }),
    );
  } catch {
    // Cache API is unavailable on some hosts (e.g. *.workers.dev). Memory still works.
  }
}

function refresh(env: DataEnv): Promise<Cached> {
  inflight ??= fetchUpstream(env)
    .then(async (entry) => {
      memory = entry;
      await writeCacheApi(entry);
      return entry;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export async function getData(env: DataEnv, ctx: { waitUntil(p: Promise<unknown>): void }, force = false): Promise<{ entry: Cached; stale: boolean }> {
  if (force) return { entry: await refresh(env), stale: false };

  const now = Date.now();
  let entry = memory;
  if (!entry || now - entry.storedAt > ttlMs(env)) {
    const fromCache = await readCacheApi();
    if (fromCache && (!entry || fromCache.storedAt > entry.storedAt)) entry = memory = fromCache;
  }

  if (entry) {
    const age = now - entry.storedAt;
    if (age <= ttlMs(env)) return { entry, stale: false };
    if (age <= ttlMs(env) + MAX_STALE_SECONDS * 1000) {
      ctx.waitUntil(refresh(env).catch((error) => console.error("background refresh failed", error)));
      return { entry, stale: true };
    }
  }

  try {
    return { entry: await refresh(env), stale: false };
  } catch (error) {
    if (entry) {
      console.error("refresh failed, serving stale copy", error);
      return { entry, stale: true };
    }
    throw error;
  }
}

