CREATE TABLE IF NOT EXISTS agent_worker_heartbeat (
  worker_id uuid PRIMARY KEY,
  heartbeat_at timestamptz NOT NULL DEFAULT now()
);
