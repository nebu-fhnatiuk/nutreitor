# KAN-14 — Segundo factor (TOTP) en la consola de plataforma

## Por qué

La consola de plataforma aprueba organizaciones y revisa matrículas. Hoy se entra
con email y contraseña. KAN-14 pide que no se pueda entrar a `/plataforma` sin
segundo factor, con un test e2e que lo cubra. El alta del operador por CLI ya está
hecha (ADR 0029, `create-platform-operator`).

## Objetivos

- Login de la consola en dos pasos: contraseña y código TOTP de 6 dígitos.
- Alta del segundo factor en el primer ingreso, con QR.
- Reseteo del segundo factor sólo por CLI, en la tarea `migrate`.
- La clave TOTP se guarda cifrada, con una llave que no rota junto con los demás
  secretos de la app.

## No objetivos

- El MFA opcional para los admins de las organizaciones. Va en un ticket aparte.
- Códigos de recuperación: son dos operadoras y existe la CLI.
- WebAuthn o passkeys.

## Enfoques considerados

- **Dónde guardar la clave TOTP.** Decidió la usuaria: **cifrada con una llave
  aparte (A)**, en lugar de en texto plano en la base (B).
  - Con A, leer la tabla `users` no alcanza para generar códigos.
  - El costo es un secreto nuevo en Terraform, con su propia versión.
- **Implementación de TOTP.** Elegí implementar RFC 6238 con `node:crypto`, en
  unas 40 líneas, verificado con los vectores del RFC. La alternativa era una
  librería (`otplib`). Se cubre con tests y no suma una dependencia en el camino
  de autenticación.
- **QR.** Lo genera la API como SVG con `qrcode`, junto con la clave en texto para
  cargarla a mano.

## Diseño

### Datos

Tres columnas nuevas en `users` (migración 0057):

- `totp_secret_enc`: la clave cifrada.
- `totp_enabled_at`: `NULL` mientras el alta no está confirmada.
- `totp_last_step`: el último paso de 30 s usado, para no aceptar dos veces el mismo
  código.

### Cifrado

- Algoritmo: AES-256-GCM.
- Llave: `MFA_ENCRYPTION_KEY`, de al menos 32 caracteres. Se deriva con SHA-256.
- Formato: `v1:<iv>:<tag>:<ct>` en base64url.
- AAD: el id del usuario, así una clave cifrada no sirve copiada a otra fila.

### Sesiones

- **Pase temporal** (cookie `platform_mfa`):
  - JWT con `aud` `nutreitor-platform-mfa`, válido 5 minutos;
  - mismas opciones de cookie que la sesión;
  - vale sólo para los endpoints de MFA;
  - se invalida si la contraseña cambió después de emitirse.
- **Sesión** (`platform_token`): lleva `mfa: true`. El guard rechaza un token sin
  esa marca, así que las sesiones emitidas antes del cambio dejan de valer.

### Endpoints (`platform/auth`)

- `POST login`:
  - Si la contraseña es correcta, setea el pase temporal y responde
    `{ next: "verify" }` o `{ next: "enroll" }`.
  - **Ya no setea la sesión.**
- `POST mfa/enroll` (con pase y sin alta confirmada):
  - genera una clave nueva y la guarda cifrada, sin confirmar;
  - responde `{ secret, otpauthUri, qrSvg }`;
  - con el alta ya confirmada responde 409.
- `POST mfa/verify { code }` (con pase):
  - verifica con ventana de ±1 paso;
  - en el alta, confirma (`totp_enabled_at`);
  - después del alta, exige un paso mayor a `totp_last_step`, actualizado de forma
    atómica;
  - si sale bien, emite la sesión, borra el pase y responde `PlatformMe`;
  - límite de intentos: 5 cada 5 minutos por usuario, más el límite de login por IP.

### CLI

`reset-platform-mfa.ts` (rol owner, variable `OPERATOR_EMAIL`): pone las tres
columnas en `NULL`. En el próximo login el operador vuelve al alta.

### Web

`PlatformLogin` pasa a tener tres pantallas:

1. contraseña;
2. alta: QR, clave en texto y código;
3. código.

El campo de código usa `inputmode=numeric` y `autocomplete=one-time-code`.

### Infra

- Secreto `${name}/app/mfa` con su propia variable `mfa_key_version`. **No** está
  en `app_secret_names`: rotarlo invalida todas las altas.
- Se inyecta como `MFA_ENCRYPTION_KEY` sólo en la API.

## Riesgos aceptados

- Quien robe la contraseña de un operador que todavía no hizo el alta puede hacerla
  él. Se mitiga porque el alta ocurre apenas se crea el operador.
- Rotar `mfa_key_version` obliga a resetear a todos los operadores por CLI. Queda
  documentado.

## Lo que queda al builder

Textos de la UI, la forma exacta de los tests, y la ubicación de los helpers dentro
de `modules/onboarding`.
