# 0059 — Segundo factor (TOTP) en la consola de plataforma

- **Estado**: aceptada
- **Fecha**: 2026-12-22
- **Jira**: KAN-14 (parte de la Fase 0)

## Contexto

La consola de plataforma (ADR 0025) decide qué organizaciones se activan y, con eso,
quién recibe datos de salud. Hasta ahora se entraba sólo con email y contraseña. Una
contraseña filtrada alcanzaba para aprobar una organización falsa.

El alta del primer operador ya es por CLI y sin contraseña conocida (ADR 0029).

## Decisión

### Login en dos pasos

1. **Contraseña** (`POST /platform/auth/login`).
   - No emite la sesión. Deja un **pase** en la cookie `platform_mfa`: un JWT con
     `aud` `nutreitor-platform-mfa`, válido 5 minutos.
   - Responde qué falta: `{ next: "enroll" }` o `{ next: "verify" }`.
2. **Código TOTP** (`POST /platform/auth/mfa/verify`).
   - Canjea el pase por la sesión (`platform_token`), que ahora lleva `mfa: true`.
   - `PlatformGuard` rechaza una sesión sin esa marca, así que las sesiones emitidas
     antes de este cambio dejan de valer.

El pase no abre ningún endpoint de la consola, y deja de valer si la contraseña cambió
después de emitirse (igual que la sesión, ADR 0029).

### TOTP

- **Formato:** RFC 6238 con HMAC-SHA1, 6 dígitos y paso de 30 s. Es lo que leen todas
  las apps de autenticación.
- **Clave:** 20 bytes al azar, en base32.
- **Implementación:** `node:crypto`, verificada contra los vectores del RFC. No suma
  una dependencia en el camino de autenticación.
- **Ventana:** ±1 paso, por la diferencia de reloj del teléfono.
- **Anti-replay:** se guarda el último paso usado (`totp_last_step`). Un código vale
  si su paso es mayor; el `UPDATE` condicional hace que, con dos pedidos simultáneos,
  entre uno solo.
- **Intentos:** dos capas.
  - **En la base:** 5 códigos fallidos seguidos bloquean al operador 5 minutos
    (`totp_failed_count`, `totp_locked_until`). Un código correcto reinicia la cuenta.
    No depende de Redis, y un pase nuevo no saltea el bloqueo.
  - **En Redis** (ADR 0017): 5 intentos cada 5 minutos por operador, más el límite de
    login por IP.

### Alta y reseteo

- **Alta en el primer ingreso.** Si la cuenta no tiene segundo factor, el paso 2 muestra
  un QR (y la clave en texto). El alta se confirma con el primer código correcto.
  Mientras no se confirma, pedir el alta de nuevo cambia la clave.
- **Reseteo sólo por CLI.** `reset-platform-mfa.js`, en la tarea de migraciones con el
  rol owner, como el alta del operador. No hay endpoint web ni códigos de recuperación:
  son dos operadoras y la CLI ya existe.

### La clave se guarda cifrada

- **Cifrado:** AES-256-GCM en `users.totp_secret_enc`.
- **Llave:** `MFA_ENCRYPTION_KEY`, en Secrets Manager (`<env>/app/mfa`).
- **Atada a la fila:** el id del usuario va como dato autenticado (AAD), así una clave
  copiada a otra fila no se descifra.
- **Para qué sirve:** quien lea la tabla `users` (un backup, un rol con `SELECT`) no
  puede generar códigos.
- **Versión propia.** La llave tiene su propia versión en Terraform
  (`mfa_key_version`), separada de `app_secrets_version`. Si rotara con los demás
  secretos, rotar el JWT borraría el segundo factor de todos.

## Consecuencias

- **Primer login de cada operador:** en staging y en prod pasa por el alta con QR.
- **Si se pierde el teléfono:** se resetea por CLI
  ([comando](../../infra/terraform/README.md)).
- **Rotar `mfa_key_version`:** obliga a resetear a cada operador. Las claves viejas no
  se descifran y el login responde "código incorrecto".
- **Robo de contraseña antes del alta:** quien robe la contraseña de un operador que
  todavía no hizo el alta puede hacerla él. Se acepta porque el alta ocurre apenas se
  crea el operador, que elige su contraseña desde el mail.
- **Redis caído:** los límites de Redis son fail-open (ADR 0017), pero el bloqueo de la
  base sigue: como mucho 5 intentos cada 5 minutos. Con 3 códigos válidos sobre un
  millón, adivinar lleva años.
- **Bloqueo por terceros:** quien tenga la contraseña puede quemar los 5 intentos y
  dejar al operador afuera 5 minutos. Se acepta: ya tiene la contraseña, y el reset
  por CLI limpia el bloqueo.
- **Fuera de alcance:** el MFA opcional para los admins de las organizaciones queda
  para otro ticket.

## Alternativas descartadas

- **Guardar la clave sin cifrar:** más simple, pero leer `users` alcanzaba para
  generar códigos.
- **Usar `otplib`:** sumaba una dependencia para unas 40 líneas, que se verifican con
  los vectores del RFC.
- **Códigos de recuperación:** para dos operadoras, el reseteo por CLI cubre el caso
  sin otra superficie que guardar.
- **WebAuthn o passkeys:** son mejores contra phishing, pero más trabajo, y la consola
  la usan dos personas. Se puede sumar después.
