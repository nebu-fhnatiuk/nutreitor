-- ─────────────────────────────────────────────────────────────────────────────
-- 0060_platform_mfa_lockout — bloqueo por códigos fallidos (KAN-14, ADR 0059).
--
-- El límite de Redis es fail-open (ADR 0017): con Redis caído, el código TOTP se
-- podría probar sin tope. Este contador vive en la base y no depende de Redis:
-- 5 fallidos seguidos bloquean al operador 5 minutos.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_failed_count integer NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_locked_until timestamptz;
