-- Dados exclusivos da simulação, separados do estado de atendimento futuro.
CREATE TABLE IF NOT EXISTS shadow_sessions (
  channel text NOT NULL CHECK (channel IN ('fixo', 'movel')),
  session_id text NOT NULL,
  contact_id text,
  consultation jsonb NOT NULL DEFAULT '{"etapa":"inicio"}'::jsonb,
  exams jsonb NOT NULL DEFAULT '{"ativo":false,"iniciado_explicitamente":false,"etapa":null}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel, session_id)
);
CREATE TABLE IF NOT EXISTS shadow_results (
  event_id bigint PRIMARY KEY REFERENCES incoming_events(id),
  status text NOT NULL CHECK (status IN ('routed', 'blocked')),
  route text CHECK (route IN ('consulta', 'exames')),
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS incoming_events_session_order_idx ON incoming_events (channel, session_id, id);
