-- HawkerGoWhere alerts: Telegram users who want a message before their
-- favourite hawker centres close. Hawker data itself stays in GitHub
-- (data/latest_data.json); only people, their favourites and what was sent
-- live here.

-- One row per Telegram user who turned alerts on. chat_id is their user id,
-- which is also the id of their private chat with the bot.
CREATE TABLE IF NOT EXISTS subscribers (
  chat_id         INTEGER PRIMARY KEY,
  first_name      TEXT,
  username        TEXT,
  enabled         INTEGER NOT NULL DEFAULT 1,          -- the user's own on/off
  reachable       INTEGER NOT NULL DEFAULT 1,          -- 0 once Telegram says the bot was blocked
  blocked         INTEGER NOT NULL DEFAULT 0,          -- admin block: no alerts, can't re-subscribe
  blocked_reason  TEXT,
  last_checked_on TEXT,                                -- SGT date of the last daily check (catch-up guard)
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Hawkers a subscriber watches (their favourites, synced from the app).
CREATE TABLE IF NOT EXISTS favourites (
  chat_id    INTEGER NOT NULL REFERENCES subscribers (chat_id) ON DELETE CASCADE,
  hawker_id  TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (chat_id, hawker_id)
);
CREATE INDEX IF NOT EXISTS idx_favourites_hawker ON favourites (hawker_id);

-- Which closure each chat has already been told about, so a closure is only
-- announced once however many times the cron runs.
CREATE TABLE IF NOT EXISTS sent_alerts (
  chat_id     INTEGER NOT NULL,
  hawker_id   TEXT NOT NULL,
  closure_key TEXT NOT NULL,                           -- kind:start:end
  sent_at     TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (chat_id, hawker_id, closure_key)
);

-- Last closure schedule seen for each watched hawker, to spot NEA changes.
CREATE TABLE IF NOT EXISTS snapshots (
  hawker_id  TEXT PRIMARY KEY,
  closures   TEXT NOT NULL,                            -- JSON, see shared/alerts.ts signature()
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Every message the Worker sent (or failed to send).
CREATE TABLE IF NOT EXISTS message_log (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id  INTEGER NOT NULL,
  kind     TEXT NOT NULL,                              -- closure | change | test | broadcast | welcome
  summary  TEXT,
  ok       INTEGER NOT NULL DEFAULT 1,
  error    TEXT,
  sent_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_message_log_chat ON message_log (chat_id, sent_at);
CREATE INDEX IF NOT EXISTS idx_message_log_sent ON message_log (sent_at);

-- Small key/value bag: admin settings, recent alert runs.
CREATE TABLE IF NOT EXISTS meta (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
