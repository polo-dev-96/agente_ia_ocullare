-- Estado isolado de simulação; não representa mensagem entregue ao paciente.
CREATE TABLE IF NOT EXISTS test_agent_sessions (
  channel text NOT NULL, session_id text NOT NULL, contact_id text,
  consultation jsonb NOT NULL DEFAULT '{}', exams jsonb NOT NULL DEFAULT '{}',
  history jsonb NOT NULL DEFAULT '[]', last_message_id text, last_message_created_at timestamptz,
  PRIMARY KEY (channel, session_id)
);
CREATE TABLE IF NOT EXISTS test_agent_results (
  event_id bigint PRIMARY KEY REFERENCES incoming_events(id),
  status text NOT NULL CHECK (status IN ('simulated', 'blocked')),
  route text, reason text, response text, created_at timestamptz NOT NULL DEFAULT now()
);
