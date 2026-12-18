-- One immutable snapshot per confirmed transition. The primary key is the
-- write fence for simultaneous requests. Deleting the thread drops its copies.
CREATE TABLE IF NOT EXISTS review_snapshot (
  thread_id TEXT NOT NULL REFERENCES thread(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  review_id TEXT NOT NULL,
  reviewer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  record TEXT NOT NULL,
  events TEXT NOT NULL,
  PRIMARY KEY (thread_id, sequence),
  UNIQUE (review_id, sequence)
);
CREATE INDEX IF NOT EXISTS review_inbox ON review_snapshot(reviewer_id, sequence);
