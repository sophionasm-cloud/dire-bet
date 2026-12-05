-- Ads & Content: banners, news, prize items and leaderboard notices.
-- Images live in D1 so no R2 binding is required; the Worker serves them with
-- a long-lived public cache header.

CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg','image/webp','image/png')),
  bytes BLOB NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0 AND byte_size <= 450000),
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS content_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('banner','news','prize','notice')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  image_media_id TEXT REFERENCES media_assets(id),
  link_url TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  starts_at TEXT,
  ends_at TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS content_items_public ON content_items(kind, enabled, deleted_at, sort_order, created_at DESC);
CREATE INDEX IF NOT EXISTS content_items_admin ON content_items(kind, deleted_at, created_at DESC);
