CREATE INDEX CONCURRENTLY IF NOT EXISTS reader_snapshot_asset_hash_idx ON reader_snapshot_assets (asset_hash) WHERE asset_hash IS NOT NULL;
