-- FeedDrop initial schema (SQLite / Cloudflare D1)
-- Append-only entry history + materialized latest row per (source, id) for fast feed reads.

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL,
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  created TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tokens (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  created TEXT NOT NULL,
  last_used TEXT,
  revoked INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE
    CHECK (length(name) > 0 AND length(name) <= 60),
  token_id TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clients_token_id ON clients(token_id);

CREATE TABLE IF NOT EXISTS feeds (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE
    CHECK (length(name) > 0 AND length(name) <= 60),
  client TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1)),
  last_push TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_feeds_client ON feeds(client);
CREATE INDEX IF NOT EXISTS idx_feeds_last_push ON feeds(last_push);

-- Append-only history: the same id may have multiple rows (content updates).
CREATE TABLE IF NOT EXISTS entries (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL,
  source TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  lang TEXT NOT NULL,
  published TEXT NOT NULL,
  fetched TEXT NOT NULL,
  fetched_day TEXT NOT NULL,
  author TEXT NOT NULL,
  guid TEXT NOT NULL,
  kind TEXT NOT NULL,
  updated TEXT,
  content_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_entries_source_id_fetched
  ON entries(source, id, fetched DESC, seq DESC);
CREATE INDEX IF NOT EXISTS idx_entries_id_fetched
  ON entries(id, fetched DESC, seq DESC);
CREATE INDEX IF NOT EXISTS idx_entries_source_day ON entries(source, fetched_day);
CREATE INDEX IF NOT EXISTS idx_entries_day ON entries(fetched_day);

-- Materialized latest row per (source, id): same id keeps its id while content updates.
CREATE TABLE IF NOT EXISTS latest_entries (
  source TEXT NOT NULL,
  id TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  lang TEXT NOT NULL,
  published TEXT NOT NULL,
  fetched TEXT NOT NULL,
  fetched_day TEXT NOT NULL,
  author TEXT NOT NULL,
  guid TEXT NOT NULL,
  kind TEXT NOT NULL,
  updated TEXT,
  content_hash TEXT NOT NULL,
  PRIMARY KEY (source, id)
);
CREATE INDEX IF NOT EXISTS idx_latest_source_published
  ON latest_entries(source, published DESC);
CREATE INDEX IF NOT EXISTS idx_latest_published ON latest_entries(published DESC);
CREATE INDEX IF NOT EXISTS idx_latest_id ON latest_entries(id);

-- Pre-rendered / cached Atom and JSON Feed bodies (ETag + conditional GET ready).
CREATE TABLE IF NOT EXISTS feed_cache (
  feed_key TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('atom', 'json')),
  body TEXT NOT NULL,
  etag TEXT NOT NULL,
  base_url TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (feed_key, format)
);
