-- Intenções de efeitos externos: uma tentativa por chave operacional.
CREATE TABLE IF NOT EXISTS clinic_effects (
  effect_key text PRIMARY KEY,
  payload_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('sending', 'received', 'unknown')),
  response_status integer,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
