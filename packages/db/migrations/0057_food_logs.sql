-- ─────────────────────────────────────────────────────────────────────────────
-- 0057_food_logs — registro de comida desde la foto (KAN-110).
--
-- Lo que el deportista confirma después de sacarle una foto a lo que come: una
-- comida con la forma de las del plan (items vinculados a la base de alimentos).
-- La foto NO se guarda nunca; sólo el resultado confirmado. Sin UPDATE: para
-- corregir se borra y se vuelve a registrar.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TYPE agent_kind ADD VALUE IF NOT EXISTS 'food_photo';

CREATE TABLE IF NOT EXISTS food_logs (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid        NOT NULL,
  region      region      NOT NULL,
  patient_id  uuid        NOT NULL,
  logged_date date        NOT NULL,
  meal        jsonb       NOT NULL CHECK (jsonb_typeof(meal) = 'object'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT food_logs_tenant_id_fk
    FOREIGN KEY (tenant_id) REFERENCES organizations (id) ON DELETE CASCADE,
  CONSTRAINT food_logs_patient_id_fk
    FOREIGN KEY (patient_id) REFERENCES patients (id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS food_logs_patient_idx
  ON food_logs (patient_id, logged_date DESC);

GRANT SELECT, INSERT, DELETE ON food_logs TO nutreitor_app;

ALTER TABLE food_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE food_logs FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON food_logs
  USING      (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
