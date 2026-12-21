-- KAN-110: el registro de lecturas (ADR 0042) nombra el registro de comidas del deportista.
ALTER TABLE data_access_log DROP CONSTRAINT IF EXISTS data_access_log_resource_check;
ALTER TABLE data_access_log ADD CONSTRAINT data_access_log_resource_check CHECK (resource IN (
  'patient', 'patient_notes', 'assignments', 'metrics', 'anthropometry', 'plan',
  'recalls', 'food_frequency', 'food_logs', 'sweat_tests', 'energy', 'adherence',
  'reports', 'report', 'conversation', 'group_board'
));
