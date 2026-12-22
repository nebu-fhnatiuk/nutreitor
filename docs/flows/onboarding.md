# Flujo: alta de organizaciones y consola de plataforma

Un consultorio (equipo) o un profesional independiente se registra solo en
`nutreitor.com/registro`. La org nace **en revisión** y la plataforma la aprueba
desde `nutreitor.com/plataforma`. Decisión y alternativas en
[ADR 0025](../decisions/0025-alta-de-organizaciones-y-consola-de-plataforma.md).

Código: `apps/api/src/modules/onboarding/` (API) y
`apps/web/src/components/onboarding/` + `app/registro`, `app/plataforma` (web).

## Endpoints

| Acción | Método y path | Auth | Rate-limit |
|---|---|---|---|
| ¿Dirección libre? | `GET /signup/slug?slug=` | — | 60/min por IP |
| Registrarse | `POST /signup` → 202 | — | 10/h por IP, 3/h por email |
| Preview del link | `GET /signup/lookup?token=` | — | 30/min por IP |
| Confirmar | `POST /signup/confirm` | — | 10/min por IP |
| Login de consola (contraseña → pase) | `POST /platform/auth/login` | — | como el login |
| Alta del segundo factor (QR) | `POST /platform/auth/mfa/enroll` | pase | por IP |
| Código del segundo factor → sesión | `POST /platform/auth/mfa/verify` | pase | por IP; 5 fallidos bloquean 5 min (en la base) |
| Sesión / salir | `GET /platform/auth/me`, `POST /platform/auth/logout` | consola | — |
| Orgs | `GET /platform/orgs?status=` | consola | — |
| Decidir sobre una org | `POST /platform/orgs/{id}/decision` | consola | — |
| Matrículas por revisar | `GET /platform/licenses` | consola | — |
| Decidir una matrícula | `POST /platform/licenses/{profileId}/decision` | consola | — |
| Primeros pasos | `GET /organizations/current/onboarding` | admin de la org | — |

## Registro → confirmación

```mermaid
sequenceDiagram
  autonumber
  participant P as Persona
  participant W as Web (dominio raíz)
  participant API as SignupService
  participant DB as Postgres (owner)
  participant M as MailSender

  P->>W: /registro (tipo, nombre, dirección, matrícula)
  W->>API: POST /signup
  API->>DB: ¿slug tomado? (409 si sí)
  API->>DB: INSERT org_signups (token_hash, vence en 48 h)
  API->>M: link /registro/confirmar?token=…
  API-->>W: 202 (igual haya o no cuenta con ese email)
  P->>W: abre el link
  W->>API: GET /signup/lookup → needsAccount
  P->>W: contraseña (sólo si no tiene cuenta)
  W->>API: POST /signup/confirm
  Note over API,DB: una transacción
  API->>DB: reclama la solicitud (CAS: un solo uso)
  API->>DB: crea o reusa el usuario
  API->>DB: org (pending_review) + membresía admin + perfil
  API->>DB: matrícula declarada + audit org.signed_up
  API->>M: aviso a los operadores de plataforma
  API-->>W: loginUrl del subdominio con el email puesto
  W->>P: {slug}.nutreitor.com/login?email=…&nueva=1
```

Dos confirmaciones con el mismo slug: la segunda choca con el UNIQUE y recibe 409
("otra organización tomó esa dirección").

## Estados de la org

```mermaid
stateDiagram-v2
  [*] --> pending_review: confirmar el alta
  pending_review --> active: approve
  pending_review --> rejected: reject (con motivo)
  pending_review --> suspended: suspend (con motivo)
  rejected --> active: approve
  active --> suspended: suspend (con motivo)
  suspended --> active: reactivate
```

| Estado | Entrar al workspace | Vidriera, slots y reserva | Invitar pacientes |
|---|---|---|---|
| `pending_review` | sí | 404 | no (403 con mensaje) |
| `active` | sí | sí | sí |
| `rejected` / `suspended` | no (403 tras validar la contraseña) | 404 | — |

El corte vive en la API: `TenantResolverService.publicBySlug` (rutas públicas),
`assertOrgUsable` (login, refresh y `JwtAuthGuard`) e `InvitationsService.create`.
Las transiciones son CAS sobre el estado (dos operadores no se pisan; transición
inválida → 409). Cada decisión queda en el audit de la org (`org.approved`,
`org.rejected`, `org.suspended`, `org.reactivated`) y se avisa por mail a sus admins.

## Matrícula

```mermaid
stateDiagram-v2
  [*] --> missing
  missing --> declared: cargar número (trigger)
  declared --> reviewed: la plataforma la revisa / aprueba la org
  declared --> rejected: la plataforma la rechaza (con motivo)
  reviewed --> declared: cambiar número o jurisdicción (trigger)
  rejected --> declared: corregirla (trigger)
```

- Sólo `reviewed` es pública: filtro en SQL del roster, del perfil y de la reserva.
  La vidriera muestra "Matrícula MN 1234 · Nacional".
- El rol app no tiene UPDATE sobre `license_status`: lo mueven el trigger
  `professional_profiles_license_reset` (al cambiar la matrícula) y la consola
  (conexión owner).

## Consola de plataforma

- **Primer operador:** en un entorno real el seed no corre. Se crea con
  `packages/db/src/create-platform-operator.ts`, sin endpoint web, usando el rol owner
  y la tarea de migración ([comando](../../infra/terraform/README.md)). No recibe
  contraseña: el operador elige la suya en `/olvide`
  ([ADR 0029](../decisions/0029-recuperar-la-contrasena.md)). Si el email ya tiene
  cuenta, sólo le da el permiso.
- Sesión propia: cookie `platform_token` host-only del dominio raíz, JWT con `aud`
  `nutreitor-platform`, 2 h sin refresh. `PlatformGuard` re-chequea
  `users.is_platform_admin` en cada request y rechaza si llega `x-tenant-slug`.
- **Segundo factor obligatorio** ([ADR 0059](../decisions/0059-segundo-factor-consola.md)):
  la contraseña sólo deja un pase de 5 minutos (cookie `platform_mfa`); la sesión la
  emite el código TOTP y lleva `mfa: true`, que el guard exige. El primer ingreso da
  de alta el TOTP con un QR. Si se pierde el teléfono, se resetea por CLI
  (`reset-platform-mfa.js`, [comando](../../infra/terraform/README.md)).

```mermaid
sequenceDiagram
  autonumber
  actor Op as Operador
  participant W as Consola (web)
  participant A as API
  participant DB as users
  Op->>W: email + contraseña
  W->>A: POST /platform/auth/login
  A->>DB: verifica la contraseña
  A-->>W: cookie platform_mfa (5 min) + next
  alt primer ingreso (next = enroll)
    W->>A: POST /platform/auth/mfa/enroll
    A->>DB: clave nueva, cifrada, sin confirmar
    A-->>W: QR + clave
    Op->>Op: escanea con la app
  end
  Op->>W: código de 6 dígitos
  W->>A: POST /platform/auth/mfa/verify
  A->>DB: UPDATE si el paso es nuevo (anti-replay)<br/>y confirma el alta
  A-->>W: cookie platform_token (mfa: true)
```
- Lee con la conexión owner, a propósito y con alcance mínimo: org, admins (nombre y
  email) y matrículas. Ningún dato de pacientes.
- La web proxya las decisiones por `app/api/platform/.../decision` para invalidar el
  ISR de la vidriera afectada (si no, una org recién aprobada seguiría en 404 hasta
  que venza el caché).

## Primeros pasos en el workspace

`GET /organizations/current/onboarding` arma la checklist con datos reales (nada se
tilda a mano): perfil con titular o bio, estado de la matrícula, branding,
horarios cargados y (en equipos) al menos otro miembro. La tarjeta del inicio de la
admin muestra además el aviso "Estamos revisando tu alta" y desaparece cuando la org
está activa y todo está hecho. La admin puede editar su perfil y su agenda
(`/pro/profile`, `/pro/agenda`), porque también puede atender.

## Tipo de cuenta: independiente ⇄ equipo

Un independiente es una org `individual` con una sola admin que atiende
([ADR 0026](../decisions/0026-profesional-independiente-org-de-una-persona.md)): entra
a `/pro`, tiene el menú del profesional más Página pública y Configuración, y sus
pacientes quedan asignados a ella.

```mermaid
stateDiagram-v2
  individual --> team: "Sumar colegas" (Configuración)
  team --> individual: sólo si no hay colegas activos ni invitaciones de equipo pendientes
```

`PUT /organizations/current/kind` (admin). En una org individual, invitar a un
colega responde 409 con la indicación de pasar a equipo. El rol app puede escribir
`kind` (GRANT por columna, migración 0039), pero no `status`.

## Consultas comerciales: "Hablemos para tu club" (KAN-80)

Antes de registrarse, un club puede dejar una consulta desde la landing. Decisión en
[ADR 0041](../decisions/0041-consultas-comerciales-desde-la-landing.md).

```mermaid
sequenceDiagram
  autonumber
  participant V as Visitante (landing /clubes)
  participant W as Web (Next) /api/form/leads
  participant API as LeadsService
  participant DB as Postgres (owner)
  participant Op as Operador (consola)
  V->>W: POST form (sin JS)
  W->>API: POST /public/leads (JSON, x-client-ip)
  API->>API: zod + rate limit (IP, email) + campo trampa
  API->>DB: INSERT sales_leads (consent_at)
  API-->>V: mail de acuse (sin el mensaje)
  API-->>Op: mail "Nueva consulta comercial" (sin el mensaje)
  W-->>V: 303 → /clubes?consulta=enviada#contacto
  Op->>API: GET /platform/leads · POST /platform/leads/{id}/status
```

| Acción | Método y path | Quién |
|---|---|---|
| Dejar una consulta | `POST /public/leads` (o el form en `/api/form/leads`) | público: 5 cada 10 min por IP, 3/h por email |
| Listar | `GET /platform/leads?status=new\|contacted\|closed` | operador de plataforma |
| Cambiar el estado | `POST /platform/leads/{id}/status` `{status}` | operador de plataforma |
