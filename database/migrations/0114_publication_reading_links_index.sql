CREATE INDEX CONCURRENTLY IF NOT EXISTS publication_reading_links_idx
  ON publication_reading USING gin ((link_index->'targets') jsonb_path_ops);
