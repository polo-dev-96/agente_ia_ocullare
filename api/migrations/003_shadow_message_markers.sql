ALTER TABLE shadow_sessions ADD COLUMN IF NOT EXISTS last_message_id text;
ALTER TABLE shadow_sessions ADD COLUMN IF NOT EXISTS last_message_created_at timestamptz;
ALTER TABLE shadow_results DROP CONSTRAINT IF EXISTS shadow_results_status_check;
ALTER TABLE shadow_results ADD CONSTRAINT shadow_results_status_check CHECK (status IN ('routed', 'blocked', 'ignored'));
CREATE TABLE IF NOT EXISTS shadow_processed_messages (
  channel text NOT NULL,
  session_id text NOT NULL,
  message_id text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (channel, session_id, message_id),
  FOREIGN KEY (channel, session_id) REFERENCES shadow_sessions(channel, session_id)
);
