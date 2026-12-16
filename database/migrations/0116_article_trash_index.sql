CREATE INDEX CONCURRENTLY IF NOT EXISTS articles_deleted_at_idx ON articles (deleted_at, id) WHERE deleted_at IS NOT NULL;
