-- 0.9.x — Sources IPTV persistantes (listes M3U distantes/locales),
-- en-têtes HTTP par chaîne (#EXTVLCOPT) et favoris TV.
CREATE TABLE IF NOT EXISTS tv_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    source TEXT NOT NULL UNIQUE,
    country TEXT,
    channel_count INTEGER NOT NULL DEFAULT 0,
    auto_update INTEGER NOT NULL DEFAULT 1,
    last_checked_at INTEGER NOT NULL DEFAULT 0,
    last_updated_at INTEGER NOT NULL DEFAULT 0
);

ALTER TABLE tv_channels ADD COLUMN http_user_agent TEXT;
ALTER TABLE tv_channels ADD COLUMN http_referrer TEXT;
ALTER TABLE tv_channels ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0;
