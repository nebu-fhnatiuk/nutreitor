-- ─────────────────────────────────────────────────────────────────────────────
-- 0059_platform_mfa — segundo factor de la consola de plataforma (KAN-14, ADR 0059).
--
-- La clave TOTP se guarda cifrada (AES-GCM con MFA_ENCRYPTION_KEY, que la base no
-- tiene). `totp_enabled_at` NULL = alta sin confirmar; `totp_last_step` evita que un
-- código se use dos veces. El número salta 0057-0058, que usa KAN-110.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret_enc text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step  bigint;
