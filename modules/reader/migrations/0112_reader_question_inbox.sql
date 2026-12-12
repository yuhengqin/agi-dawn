CREATE TABLE reader_question_inbox (
  question_id uuid NOT NULL REFERENCES reader_questions(id),
  snapshot_id text NOT NULL REFERENCES reader_snapshots(id),
  passage integer NOT NULL CHECK (passage >= 0),
  seen_at timestamptz,
  PRIMARY KEY (question_id,snapshot_id)
);
