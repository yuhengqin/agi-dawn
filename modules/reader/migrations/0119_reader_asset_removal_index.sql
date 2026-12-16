CREATE INDEX CONCURRENTLY IF NOT EXISTS reader_assets_removal_idx ON reader_assets (hash) WHERE pending_removal;
