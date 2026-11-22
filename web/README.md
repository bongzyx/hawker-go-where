# HawkerGoWhere Web

Map and list view of NEA hawker-centre closures. It runs as a single Cloudflare Worker that serves both the API and the static frontend. It also works as a Telegram Mini App.

```
web/
├── worker/index.ts      API router (hawker data, sign-in, alerts, admin) + cron entry
├── worker/data.ts       fetches data/latest_data.json from GitHub, normalises it, caches it
├── worker/alerts.ts     the alert run and Telegram messages
├── worker/auth.ts       Telegram Mini App initData, Login Widget, session cookie
├── worker/db.ts         all D1 SQL
├── migrations/          D1 schema
├── shared/              types, normalisation, dates/status and alert rules shared with the frontend
└── src/                 React 19 + Tailwind v4 + MapLibre frontend
```

## API

| Route | Returns |
| --- | --- |
| `GET /api/hawkers` | All hawkers, normalised (`shared/types.ts`). Supports ETag / `If-None-Match`. |
| `GET /api/hawkers/:id` | One hawker by slug, e.g. `hong-lim-food-centre-and-market` |
| `GET /api/closures?date=YYYY-MM-DD` | Hawkers closed on a date (default: today in SGT). Meant for the bot and future notifications. |
| `GET /api/health` | Source timestamps and whether a stale copy is being served |
| `GET /api/settings` | Whether alerts are paused, and the admin's banner |

Signed-in routes (`/api/me…`, `/api/admin…`) are listed at the top of `worker/index.ts`.

## Telegram alerts

People star hawkers (favourites) and turn on alerts from the bell in the app. Everyone gets the same thing, nothing to configure:

- **8am SGT on any day a favourite is closed**: one message listing them, with when each reopens. A closure is only announced once, so a months-long renovation is mentioned the first morning only.
- **When NEA changes a favourite's dates** (added, moved, cancelled), in the same morning run.

How it fits together:

- Subscribers, their favourites, what was already sent and a message log live in **D1** (`hawker-db`, schema in `migrations/`).
- A **cron** (`0 0-3 * * *` = 8–11am SGT) runs the check. The 8am run does the work; later runs only pick up anyone a run didn't reach (each run sends at most `MAX_SENDS_PER_RUN`, 40, to stay inside the Workers subrequest limit).
- The Worker only calls Telegram's `sendMessage` with the bot token, so the Python bot keeps polling for commands as before. `/alerts` in the bot opens the alerts screen.
- **Sign-in**: inside Telegram the Mini App's signed `initData` identifies the user. On the web, the Telegram Login Widget signs them in and leaves a 30-day HttpOnly cookie. Favourites on the device merge into their watch list.
- If Telegram says the bot was blocked, the person is marked unreachable and skipped until they save again in the app.

**Admin** (only the Telegram ids in `ADMIN_IDS`, `wrangler.jsonc`): the bell → Admin, or `?admin=overview`. Overview (counts, last runs, Run now, the week ahead, most-watched hawkers), People (search, turn someone's alerts off, edit their watch list, send a test, block, delete), Announce (one-off message to every subscriber, with a send-to-me test), Settings (pause all alerts, banner), Logs.

Normalisation turns `d/m/yyyy` dates into ISO dates and `TBC`/`NA`/`nil` into `null` or `tbc: true`. It splits names like `Upper Cross Street Blk 531A (Hong Lim Food Centre and Market)` into a common name and a location name, upgrades photo URLs to https, and gives each hawker a stable slug ID.

A few privately run hawker centres (Lau Pa Sat, Seah Im, Timbre+) aren't in NEA's dataset. They live in `shared/private-hawkers.ts`, are added during normalisation with `source: "private"`, and link to their own website and socials instead of showing closure dates. Their photos are in `public/hawkers/`.

Caching works in three layers: isolate memory, then the Cache API, then GitHub. A copy is fresh for `CACHE_TTL_SECONDS` (900 by default). After that, a stale copy is served for up to a day while a refresh runs in the background. If GitHub is down, the last good copy is still served.

## Develop

```bash
cd web
npm install
cp .dev.vars.example .dev.vars   # dev user + dry run (messages are logged, not sent)
npm run db:migrate:local
npm run dev                      # http://localhost:5181, Worker and frontend on one origin
```

Locally, `HAWKER_DEV_USER_ID` signs you in as that Telegram user and `HAWKER_DRY_RUN=1` prints messages instead of sending them. Trigger the cron with `curl "localhost:5181/cdn-cgi/handler/scheduled"` (it only does anything from 8am SGT), or use Admin → Run now.

To test inside Telegram, expose the dev server over HTTPS (for example `cloudflared tunnel --url http://localhost:5181`) and set that URL as the Mini App URL in BotFather.

## Deploy

```bash
cd web
npx wrangler login
npx wrangler secret put HAWKER_BOT_TOKEN   # @HawkerGoWhereBot's token (verifies sign-ins, sends alerts)
npm run db:migrate:remote                  # D1 schema; hawker-db already exists
npm run deploy                             # vite build + wrangler deploy
```

For web sign-in, BotFather → `/setdomain` → `hawker.bongzy.me` (the Login Widget only works on that domain).

This serves the app at https://hawker.bongzy.me (`routes` in `wrangler.jsonc`); wrangler creates the DNS record and certificate on first deploy. Data updates need no redeploy: the Worker re-reads `latest_data.json` every 15 minutes.

The repo is public, so no GitHub token is needed. If it ever goes private, run `npx wrangler secret put GITHUB_TOKEN` (fine-grained PAT, Contents: read-only, this repo only) and copy `.dev.vars.example` to `.dev.vars` for local dev.

### Telegram Mini App

1. BotFather → `/mybots` → HawkerGoWhereBot → **Bot Settings → Configure Mini App**, and set the URL to `https://hawker.bongzy.me`.
2. Optionally, BotFather → `/newapp` to get a `t.me/HawkerGoWhereBot/<short_name>` link, and put it in `.env` as `VITE_TG_APP_LINK` so share links open inside Telegram.
3. Optionally, add a menu button or an inline `web_app` button in `hawker_go_where_bot.py` that opens the URL.

Inside Telegram the app picks up the user's theme colours and uses the native back button and haptics. It disables vertical swipes, so panning the map doesn't close the app. It respects safe-area insets, opens `?startapp=h_<id>` deep links, and syncs favourites through Telegram CloudStorage.
