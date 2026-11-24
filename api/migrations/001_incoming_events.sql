CREATE TABLE IF NOT EXISTS incoming_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  channel text NOT NULL CHECK (channel IN ('fixo', 'movel')),
  session_id text NOT NULL,
  message_id text NOT NULL,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  UNIQUE (channel, session_id, message_id)
);
CREATE INDEX IF NOT EXISTS incoming_events_pending_idx ON incoming_events (received_at, id) WHERE status = 'pending';
