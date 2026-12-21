# Flujo: agentes de IA (NUTRI / CHEF / PSICO)

Asistentes que viven en un **servicio Python separado** (`apps/agents`) — la decisión
de sacarlos del monolito y su contrato están en el ADR
[`../decisions/0013-agentes-servicio-ia.md`](../decisions/0013-agentes-servicio-ia.md)
(seam de servicios: [`0012`](../decisions/0012-modular-monolith-evolucion-a-servicios.md)).
El front nunca habla directo con el servicio: pasa por el **gateway** Nest, que valida
sesión + acceso y reenvía con un **contexto de tenant firmado**.

Hay **dos caras** (ver ADR [`0015`](../decisions/0015-agentes-del-paciente-psico-supervisado.md)):

**Lado profesional** (`agent:use`, `POST /agents/chat`):
- **NUTRI** — asiste sobre la **evolución** del paciente e ideas de **ajuste del plan**.
  Su output es un **borrador** que el profesional revisa; nunca se aplica solo.

**Lado paciente** (`portal:agent`, `POST /portal/agents/chat`, sobre la PROPIA ficha):
- **CHEF** — traduce el **plan activo** a **recetas**, respetando preferencias,
  restricciones y **alergias**.
- **PSICO** — acompañamiento emocional. **Supervisado**: requiere profesional asignado,
  las charlas le quedan visibles, y tiene **guardrail de crisis**.

Ambos lados requieren **consentimiento** del paciente (ver más abajo).

> **Complemento instalable**: los agentes son un módulo **apagado por default**. La org
> debe **instalarlo** (admin → Configuración → Complementos: plan + términos) para que
> cualquiera de estos endpoints funcione. El `ModuleGuard` corta con **403** si el
> módulo `agents` no está activo — además de la capability del rol. Ver
> [ADR 0016](../decisions/0016-modulos-instalables-por-organizacion.md).

Modelo (`agent_conversations`, `agent_messages`, `agent_runs`, `agent_consents`) y los
GRANT del rol `nutreitor_agents` en
[`../architecture/data-model.md`](../architecture/data-model.md).

## De punta a punta

```mermaid
flowchart TD
  A["pro (NUTRI) o paciente (CHEF/PSICO) escribe"] --> B{"Gateway Nest"}
  B --> G1["pro: capability agent:use + scoping assigned-only<br/>paciente: capability portal:agent + resuelve SU ficha"]
  G1 --> CO{"consentimiento del paciente vigente"}
  CO -->|falta| CO0["403 — aceptar primero"]
  CO -->|ok| PS{"PSICO y sin profesional asignado"}
  PS -->|sí| PS0["403 — PSICO necesita profesional"]
  PS -->|no| BUD{"tope de costo por tenant"}
  BUD -->|excedido| BUD0["429"]
  BUD -->|ok| S["firma contexto HMAC+TTL y reenvía"]
  S --> V{"servicio Python verifica la firma"}
  V -->|inválida| V0["401 — fail-closed"]
  V -->|ok| CR{"PSICO y detección de crisis"}
  CR -->|sí| CRR["status=crisis: contención + recursos de emergencia"]
  CR -->|no| T["tx como nutreitor_agents bajo RLS<br/>lee contexto + infiere (stub | bedrock)"]
  CRR --> W["persiste conversación + mensajes + run (audit)"]
  T --> W
  W --> R["responde conversationId + reply (+ crisis)"]
```

- **Defensa en profundidad**: el gateway chequea acceso/consentimiento/tope *antes* de
  salir del proceso; el servicio igual opera bajo **RLS** con un rol propio (sin
  BYPASSRLS). Sin contexto firmado válido **no hay tenant** y no abre nada.
- **Rotación del secreto de firma** (dual-secret, sin downtime): ambos lados leen una
  lista `AGENTS_SHARED_SECRETS` (primero=primary, se firma con ése; el resto se aceptan
  al verificar). Procedimiento de rotación en el
  [ADR 0013](../decisions/0013-agentes-servicio-ia.md#rotación-del-secreto-de-firma-dual-secret-sin-downtime).
- **Hilo**: cada conversación se continúa con su `conversationId`. El paciente nunca
  manda un `patientId`: el gateway resuelve "mi ficha" por la sesión.

## Contexto clínico por agente

El servicio carga sólo lo que cada agente necesita (todo bajo RLS, vía el rol
`nutreitor_agents` que tiene `SELECT` acotado):

- **NUTRI**: nombre/objetivo del paciente, plan activo (título + versión), y las
  últimas mediciones (peso/fecha).
- **CHEF**: además del paciente y el plan, **lee el cuerpo del plan** (`body` jsonb,
  layouts `day`/`week`) para derivar las **comidas**, más `dietary_preferences`,
  `allergies` y las casillas `allergy_flags` (KAN-105) para respetarlas en las recetas.
- **PSICO**: contexto **MÍNIMO** (sólo nombre + objetivo general). NO recibe plan,
  alergias, métricas ni motivo crudo (minimización de datos; "a ratificar" en ADR 0015).

- **NUTRI · borrador de plan** (`nutri_draft`): nombre, objetivo, **preferencias y
  alergias** (texto y casillas `allergy_flags`) y mediciones; además lee el **catálogo
  de alimentos** con sus alérgenos (referencia, sin PHI). Excluye primero por las
  casillas contra los alérgenos validados (ADR 0052); la heurística sobre el texto
  libre queda como red de seguridad que solo excluye de más.

Cada agente declara una **allow-list** de campos (`_AGENT_CONTEXT_FIELDS` en el
servicio): no se le inyecta el contexto crudo completo, sólo lo que su función necesita.

## Consentimiento, crisis y supervisión (lado paciente)

- **Consentimiento** (opt-in): antes del primer uso, el paciente acepta un
  consentimiento informado (no es terapia / no es emergencia / su profesional puede
  ver las charlas). Se registra en `agent_consents` (versión + fecha). El gateway lo
  exige (`GET/POST /portal/agents/consent`).
- **Crisis (PSICO) — doble capa**: una heurística normalizada (sin acentos/variantes)
  evalúa el **input del paciente** *antes* de inferir y también el **output del modelo**
  *antes* de devolverlo. En crisis no se sigue la charla: **contención + recursos de
  emergencia** (AR: 135 / 0800-345-1435 / 911 / SAME 107) y el run queda
  `status = 'crisis'`. El corte heurístico va primero; queda un gancho para sumar un
  clasificador del modelo con Bedrock activo.
- **Supervisión**: el profesional asignado ve las charlas del paciente
  (`GET /agents/conversations`), con las de crisis **marcadas**. La notificación activa
  (email/push) queda pendiente; hoy se asienta y se hace visible en la ficha.

## Provider de inferencia

Detrás de `INFERENCE_PROVIDER` (`inference.py`):

- **`stub`** (default): respuesta determinística para dev/tests, **sin API key ni PHI
  a la nube**. Ejercita todo el pipeline (firma, RLS, contexto, historial,
  persistencia, audit, tope) y **estima tokens** (~4 chars/token) para que el tope sea
  probable end-to-end.
- **`bedrock`**: Claude vía **AWS Bedrock** (Converse API), con **prompt caching** del
  bloque estable (system + contexto del paciente), system prompt **por agente** y
  tokens reales en el audit. El PHI no sale de la cuenta AWS — ver
  [ADR 0014](../decisions/0014-inferencia-bedrock-y-controles-de-costo.md).

El provider real queda **detrás del flag** hasta cerrar el lado legal (BAA de AWS +
**consentimiento** del paciente; en AR aplica la **Ley 25.326**, no HIPAA, y hay
**transferencia internacional** porque Bedrock/Claude vive en US).

## Tope de costo / abuso (por tenant)

El **gateway** corta *antes* de egresar: si el tenant superó el **rate por minuto**
(`AGENTS_RATELIMIT_PER_MIN`) o el **tope mensual de tokens**
(`AGENTS_MONTHLY_TOKEN_CAP`, 0 = sin límite), responde **429** y no sale nada. El uso
se deriva del audit `agent_runs` (input+output tokens) leído bajo RLS.

## Borrador de plan (NUTRI)

Ver [ADR 0020](../decisions/0020-borrador-de-plan-nutri.md).

```mermaid
sequenceDiagram
  autonumber
  participant P as Profesional
  participant E as Editor del plan
  participant G as Gateway Nest
  participant A as Servicio de agentes
  P->>E: "Borrador con NUTRI" (+ indicaciones)
  E->>G: POST /agents/plan-draft {patientId, targets?, instructions?}
  G->>G: acceso al paciente + tope · objetivo = editor o plan activo
  G->>A: POST /plan-draft (contexto firmado)
  A->>A: RLS · contexto nutri_draft · catálogo menos excluidos por alergias
  A->>A: propone comidas → slug + gramos (stub | bedrock)
  A-->>G: propuesta (+ conversación y run asentados)
  G->>G: valida (Zod) · resuelve slugs en el catálogo · calcula macros
  G-->>E: MealPlanBody + notas + slugs descartados
  E->>P: borrador cargado SIN guardar → revisa → Guardar
```

- El modelo **nunca escribe valores nutricionales**: sólo elige alimentos y gramos.
- Con el provider `stub` el armado es determinístico (día tipo base escalado a las
  kcal objetivo, excluyendo por alergias/preferencias).

## Foto de comida (deportista)

El deportista sube la foto de lo que come desde el portal (`portal:agent`,
`POST /portal/me/food-photo`, más `GET /portal/me/foods` para corregir con el catálogo).
El gateway exige el módulo `agents`, el consentimiento vigente y el tope por tenant, y
reenvía a `POST /food-photo` del servicio de agentes con el contexto firmado. Mismo
patrón que el borrador de plan: el modelo propone slugs + gramos y la API calcula los
macros; a diferencia del chat no hay conversación ni mensajes, sólo la fila en
`agent_runs` (`kind = food_photo`), y la foto no se guarda. Flujo completo en
[`food-log.md`](food-log.md).

## Autorización y UI

- **Módulo `agents` instalado** (entitlement por org, ADR 0016) — condición previa a
  todo lo de abajo; sin él, 403 en el back y los docks no aparecen en la UI.
- **`agent:use`** (admin + profesional) → NUTRI + supervisión de charlas del paciente.
- **`portal:agent`** (paciente) → CHEF + PSICO sobre la propia ficha, y la foto de comida.
- UI profesional: **dock flotante** ("✨ Asistentes") en la ficha con **NUTRI**
  (borrador · revisá vos), **"Borrador con NUTRI"** en el editor del plan + sección **"Charlas con asistentes"** (supervisión, con flag
  de crisis). UI paciente: dock en el portal con **CHEF / PSICO**, pantalla de
  consentimiento previa, y la respuesta de crisis resaltada con recursos.

## Pendiente

**Activar** el provider `bedrock` (gate legal: BAA AWS + consentimiento), pool de
conexiones en el servicio Python + CI del toolchain, override de tope **por tenant**
(hoy global por env), **notificación activa** de crisis al profesional (necesita
worker), y recursos de emergencia **configurables por región** (hoy AR hardcodeado).
