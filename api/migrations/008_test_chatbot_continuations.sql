CREATE TABLE IF NOT EXISTS test_chatbot_continuations (
  outgoing_id uuid PRIMARY KEY REFERENCES outgoing_messages(id),
  recipient text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','accepted','unknown')),
  attempt_id uuid,
  http_status integer,
  attempted_at timestamptz,
  completed_at timestamptz
);
