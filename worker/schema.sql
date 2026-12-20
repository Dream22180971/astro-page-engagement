-- astro-page-engagement schema (Cloudflare D1 / SQLite)
-- One row per page slug plus one row per (slug, visitor) like.
CREATE TABLE IF NOT EXISTS page_stats (
  slug TEXT PRIMARY KEY,
  views INTEGER NOT NULL DEFAULT 0,
  likes_base INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS page_likes (
  slug TEXT NOT NULL,
  visitor_id TEXT NOT NULL,
  PRIMARY KEY (slug, visitor_id)
);
