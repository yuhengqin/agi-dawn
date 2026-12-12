CREATE TABLE reader_research_index (
  document_key text PRIMARY KEY,
  fingerprint text NOT NULL,
  passages jsonb,
  vectors bytea
);
