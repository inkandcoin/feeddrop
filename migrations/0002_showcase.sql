-- Mark permanent public showcase feeds (survive demo cleanup/reset).
ALTER TABLE feeds ADD COLUMN showcase INTEGER NOT NULL DEFAULT 0 CHECK (showcase IN (0, 1));
CREATE INDEX IF NOT EXISTS idx_feeds_showcase ON feeds(showcase);
