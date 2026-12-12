CREATE TABLE reader_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question text NOT NULL UNIQUE CHECK (length(question) BETWEEN 1 AND 300),
  memo text NOT NULL DEFAULT '' CHECK (length(memo) <= 20000),
  pins jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(pins) = 'array'),
  tracking boolean NOT NULL DEFAULT true,
  tracking_since timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
