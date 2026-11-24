CREATE TABLE IF NOT EXISTS test_delivery_sessions (LIKE test_agent_sessions INCLUDING ALL);
CREATE TABLE IF NOT EXISTS test_delivery_results (
  event_id bigint PRIMARY KEY REFERENCES incoming_events(id),
  status text NOT NULL CHECK (status IN ('simulated', 'blocked')),
  route text, reason text, response text,
  outgoing_id uuid REFERENCES outgoing_messages(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
