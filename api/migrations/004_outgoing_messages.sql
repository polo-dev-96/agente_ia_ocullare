-- Fila de saída isolada; nenhum worker é ativado por esta migração.
CREATE TABLE IF NOT EXISTS outgoing_messages (
  id uuid PRIMARY KEY,
  channel text NOT NULL CHECK (channel IN ('fixo', 'movel')),
  session_id text NOT NULL,
  response_key text NOT NULL,
  payload_hash text NOT NULL,
  sender text NOT NULL,
  recipient text NOT NULL,
  message_text text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'accepted', 'unknown')),
  attempt_id uuid,
  http_status integer,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempted_at timestamptz,
  completed_at timestamptz,
  UNIQUE (channel, session_id, response_key)
);
