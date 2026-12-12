CREATE TABLE publication_reading (
  article_id text PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
  input_hash text NOT NULL,
  metrics jsonb NOT NULL,
  original_text text NOT NULL,
  translated_text text
);
