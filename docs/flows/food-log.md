# Flujo: registro de comidas con foto

El deportista le saca una foto a lo que come desde el portal, corrige lo que reconoció
la IA y confirma. Queda un registro con kcal y macros que el profesional ve frente al
objetivo del día. Decisión y alternativas en el
[ADR 0055](../decisions/0055-foto-de-comida.md); la tabla `food_logs` en
[`../architecture/data-model.md`](../architecture/data-model.md); el servicio de agentes
en [`agents.md`](agents.md); la base de alimentos en [`foods.md`](foods.md).

## De punta a punta

```mermaid
sequenceDiagram
  autonumber
  participant D as Deportista (portal)
  participant G as API (gateway Nest)
  participant A as Servicio de agentes
  participant P as Profesional (ficha)
  D->>D: foto → se reduce en el navegador (1024 px, JPEG 0,8)
  D->>G: POST /portal/me/food-photo {imageBase64, mediaType}
  G->>G: portal:agent · módulo agents · consentimiento vigente · tope por tenant
  G->>A: POST /food-photo (contexto firmado)
  A->>A: RLS · catálogo · inferencia (stub | bedrock) · fila en agent_runs
  A-->>G: propuesta: foodFound + items (slug o texto libre, gramos)
  G->>G: valida (zod) · resuelve slugs en el catálogo · calcula macros
  G-->>D: items con macros + sin resolver
  D->>D: revisa: cambia alimento, ajusta porción, elige la comida
  D->>G: POST /portal/me/food-logs
  G->>G: guarda en food_logs (RLS) · audita food_log.created
  G-->>D: registro confirmado · "≈ kcal (±20 %)"
  P->>G: GET /patients/:id/food-logs
  G->>G: assertCanAccessPatient · registra la lectura (food_logs)
  G-->>P: días con totales frente a targetKcal
```

- **La foto no se guarda.** Existe sólo en el request y en la memoria del servicio de
  agentes. No va a la base, ni a disco, ni a logs, ni a `agent_messages`; de `agent_runs`
  queda el audit (tokens, modelo, estado), sin contenido.
- **El modelo no calcula.** Propone alimentos y gramos; las kcal y los macros salen de
  la base de alimentos en la API.
- **Buscador para corregir.** El deportista no tiene `food:read`, así que el portal usa
  `GET /portal/me/foods` (misma capability `portal:agent`).

## Casos de borde

| Caso | Qué pasa |
|---|---|
| Foto sin comida (una pared, una persona) | `foodFound: false`: el portal dice "No reconocimos comida en la foto" y no se guarda nada. |
| Salida del modelo rota (JSON inválido o con otra forma) | El servicio responde `status: "error"` (la API da 503) o la API no puede validar la propuesta (502). Mensaje claro, no se guarda nada. |
| Alimento fuera del catálogo | Queda como item en texto libre, sin macros; el total del día sale **parcial** y no se compara con el objetivo. |
| Imagen demasiado grande o de un tipo no admitido | 400 antes de salir al servicio de agentes. |
| Sin consentimiento vigente | 403: hay que aceptar la versión `2026-12-21` primero. |
| Tope de uso del tenant excedido | 429, no sale nada. |
| Leer o borrar el registro de otro | 404, sea otro deportista del mismo tenant o de otro tenant. |

## Lo que ve cada uno

- **Deportista**: "≈ {kcal} kcal (±20 %)" y los macros del registro, sin comparación
  con el objetivo ni consejos. Puede ver y borrar sus registros
  (`GET` / `DELETE /portal/me/food-logs`).
- **Profesional asignado**: el registro por día en la ficha del deportista, con el
  total contra `targetKcal` del tipo de día. Si el día es parcial, el total se marca y
  no se muestra diferencia. Cada lectura queda en `data_access_log` (recurso
  `food_logs`, [ADR 0042](../decisions/0042-registro-de-lecturas-de-datos-de-salud.md)).

## Endpoints

| Endpoint | Quién | Qué hace |
|---|---|---|
| `POST /portal/me/food-photo` | deportista (`portal:agent`) | Analiza la foto y devuelve la propuesta resuelta. No persiste nada. |
| `GET /portal/me/foods` | deportista (`portal:agent`) | Busca en el catálogo para corregir un alimento. |
| `POST /portal/me/food-logs` | deportista | Guarda el registro confirmado. |
| `GET /portal/me/food-logs` | deportista | Lista sus registros por rango. |
| `DELETE /portal/me/food-logs/:id` | deportista | Borra un registro propio (auditado). |
| `GET /patients/:patientId/food-logs` | profesional (`plan:read`) | Registros por día de un asignado. |
| `POST /food-photo` | sólo la API (servicio de agentes) | Propone alimentos y gramos; contexto firmado. |
