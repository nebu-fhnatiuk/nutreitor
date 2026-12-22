# KAN-14 MFA de operadores — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** que no se pueda entrar a la consola de plataforma sin un código TOTP.

**Architecture:**
- El login con contraseña deja un pase temporal (JWT con su propio `aud`, 5 min).
- El código TOTP canjea ese pase por la sesión, que lleva `mfa: true`. El guard la exige.
- La clave TOTP se guarda en `users`, cifrada con AES-GCM y `MFA_ENCRYPTION_KEY`.

**Tech Stack:** NestJS, Drizzle, `node:crypto`, `qrcode`, Next.js, Terraform, vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-kan-14-mfa-operadores-design.md`

## Global Constraints

- TOTP según RFC 6238:
  - SHA-1, 6 dígitos, paso de 30 s, ventana de ±1 paso;
  - clave de 20 bytes en base32.
- Pase temporal:
  - cookie `platform_mfa`, `aud` `nutreitor-platform-mfa`, TTL de 300 s.
- Sesión:
  - cookie `platform_token`, `aud` `nutreitor-platform`;
  - claim `mfa: true` obligatorio.
- Cifrado de la clave:
  - formato `v1:<iv>:<tag>:<ct>` en base64url;
  - AAD = id del usuario;
  - llave = SHA-256 de `MFA_ENCRYPTION_KEY`, que tiene `min(32)` y no tiene default.
- Intentos de código: 5 cada 300 s por usuario.
- Columnas: `totp_secret_enc`, `totp_enabled_at`, `totp_last_step` (bigint).
- Errores de autenticación: siempre 401 con mensaje genérico; nunca se dice si el
  email existe.

## Review Focus

1. **Replay:** el mismo código, usado dos veces dentro de su ventana, falla la
   segunda vez, aunque los dos pedidos lleguen a la vez.
2. **Pase usado como sesión:** el pase temporal no abre ningún endpoint de la consola.
3. **Alta ya confirmada:** pedir un alta nueva con el pase no pisa la clave confirmada
   (409).
4. **Contraseña cambiada:** un pase o una sesión emitidos antes del cambio no valen.
5. **Clave de otro usuario:** copiar `totp_secret_enc` a otra fila no se descifra.

---

### Task 1: TOTP y cifrado

**Files:**
- Create: `apps/api/src/modules/onboarding/mfa/totp.ts`
- Create: `apps/api/src/modules/onboarding/mfa/secret-box.ts`
- Test: `apps/api/test/mfa-primitives.spec.ts`

**Produces:**
- `generateSecret(): string` (base32)
- `totpAt(secretB32, step): string`
- `currentStep(nowMs): number`
- `matchStep(secretB32, code, nowMs): number | null` (con ventana de ±1)
- `otpauthUri(secretB32, account): string`
- `sealSecret(key, userId, plain): string`
- `openSecret(key, userId, sealed): string`, que lanza si falla

**Tests:**
- vectores del RFC 6238 en SHA-1 (T = 59, 1111111109, 1234567890 y 2000000000);
- ventana de ±1;
- un código mal formado da `null`;
- seal/open de ida y vuelta;
- con otro userId lanza;
- con otra llave lanza.

### Task 2: Esquema, migración y env

**Files:**
- `packages/db/migrations/0057_platform_mfa.sql`
- `packages/db/src/schema/users.ts`
- `packages/config/src/env.ts`
- `docker-compose.yml`
- `.env.example`
- los env de los tests que arman `ApiEnv`

**Steps:**
- Agregar las tres columnas, que aceptan `NULL`.
- Agregar `MFA_ENCRYPTION_KEY` a `apiEnvSchema`.
- Correr la suite de migraciones (`rls-catalog` y las e2e existentes) en verde.

### Task 3: Login en dos pasos

**Files:**
- `apps/api/src/modules/onboarding/platform-auth.ts`
- `apps/api/src/modules/onboarding/onboarding.controllers.ts`
- `packages/shared` (tipos `PlatformLoginResult` y `PlatformMfaEnrollment`, y el
  schema del código)
- `apps/api/src/core/rate-limit/rate-limit.rules.ts`

**Test:** `apps/api/test/platform-mfa.e2e.spec.ts`
- el login sin alta da `enroll` y no emite sesión;
- el pase no pasa el guard;
- alta → verify da una sesión que pasa el guard;
- un segundo login da `verify`;
- un código incorrecto da 401;
- replay: el mismo paso, usado dos veces, falla la segunda;
- un token de sesión sin `mfa` es rechazado;
- con el alta confirmada, `enroll` da 409;
- después de un cambio de contraseña, el pase ya no vale;
- el sexto intento da 429 (el límite por usuario).

Adaptar los tests existentes que llaman a `platformAuth.login` y esperan un token.

### Task 4: Reset por CLI

**Files:**
- `packages/db/src/reset-platform-mfa.ts`
- export en `packages/db/package.json`

**Test:** `apps/api/test/reset-platform-mfa.e2e.spec.ts`
- deja las tres columnas en `NULL`;
- con un email que no es de un operador, da `"not_found"`.

### Task 5: Web

**File:** `apps/web/src/components/onboarding/platform-console.tsx`
- pantallas de contraseña, alta (QR + clave + código) y código;
- typecheck y lint en verde.

### Task 6: Infra y docs

- **Terraform:**
  - `aws_secretsmanager_secret.mfa` con su versión, con `mfa_key_version`
    (default 1);
  - inyectarlo como `MFA_ENCRYPTION_KEY` en la API;
  - `validate` de staging y prod, y `terraform test`.
- **Docs:**
  - ADR 0059;
  - `flows/onboarding.md` (login de la consola);
  - `data-model.md` (fila de `users`);
  - `infraestructura-aws.md` (tabla de secretos);
  - `infra/terraform/README.md` (reset del MFA);
  - el documento de compliance, si ya está en main (si no, queda nota en la PR).
