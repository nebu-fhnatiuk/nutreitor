# 0055 — Foto de comida: registro de lo que come el deportista

- **Estado**: aceptada
- **Fecha**: 2026-12-21
- **Jira**: KAN-110

## Contexto

Desde el portal, el deportista sólo marca "cumplí / en parte / no" en cada comida del
plan (adherencia). La **ingesta real** la carga el profesional en la consulta, con el
recordatorio de 24 horas ([ADR 0033](0033-recordatorio-de-24-horas.md)). Queremos que
el deportista registre lo que come sacándole una foto, y que el profesional lo vea al
lado del plan y del requerimiento del día ([ADR 0032](0032-requerimiento-energetico-periodizado.md)).

Es un **registro**, no una sugerencia: los consejos ("comé menos de esto") y las
sugerencias a partir de una foto de carta o heladera quedan para otro ticket.

Restricciones: el provider real de IA sigue detrás de `INFERENCE_PROVIDER` hasta cerrar
el gate legal ([ADR 0014](0014-inferencia-bedrock-y-controles-de-costo.md)), y una foto
es un dato de salud con riesgo extra (puede mostrar la cara, la casa, otra persona).

## Opciones consideradas

1. **A. El modelo reconoce alimentos y porciones; la base pone los nutrientes.** Mismo
   patrón que el borrador de plan de NUTRI ([ADR 0020](0020-borrador-de-plan-nutri.md)):
   el modelo propone `slug` + gramos, la API valida y calcula.
2. **B. El modelo estima las calorías directamente.** Más simple y cubre cualquier
   comida, pero el número es opaco, no auditable, incoherente con el plan y el
   deportista no tiene cómo corregirlo.
3. **C. Un servicio de visión de comida de terceros.** Puede reconocer mejor platos
   puntuales, pero suma otro proveedor con datos de salud, otro contrato y bases de
   alimentos de otro país.

## Decisión

**Opción A**, con estas piezas:

- **El modelo no escribe valores nutricionales.** El servicio de agentes recibe la
  imagen y el catálogo y devuelve una propuesta en JSON (`foodFound` + items con `slug`
  del catálogo o texto libre, más gramos). La API la valida con zod, resuelve los slugs
  contra el catálogo (`foodRefFor` + `macrosForGrams`) y calcula kcal y macros. Un
  alimento que no está en el catálogo queda como item en texto libre, sin macros.
- **La foto no se guarda nunca.** Viaja en el request, se analiza en memoria y se
  descarta: ni en la base, ni en disco, ni en logs, ni en `agent_messages`. Lo único que
  se persiste es el resultado que el deportista revisó y confirmó.
- **El deportista corrige antes de confirmar.** Cambia un alimento (buscador del
  catálogo), ajusta porciones, saca o agrega, elige a qué comida corresponde. Recién al
  confirmar ve **"≈ kcal (±20 %)"** (`FOOD_PHOTO_UNCERTAINTY_PCT = 20`) y los macros. Es
  siempre una estimación, sin comparación con el objetivo ni consejos. Si la foto no
  tiene comida (`foodFound: false`) o no se reconoce nada, se lo dice y no se registra
  nada.
- **Consentimiento versionado.** Se reusa el consentimiento de asistentes del portal
  (`agent_consents`, [ADR 0015](0015-agentes-del-paciente-psico-supervisado.md)), pero
  `AGENT_CONSENT_VERSION` subió a `2026-12-21` porque ahora cubre el uso de fotos: quien
  había aceptado la versión anterior tiene que aceptar de nuevo. El gateway lo exige
  antes de analizar.
- **Mismos controles que los agentes.** Pasa por el tope de uso por tenant
  (`assertWithinBudget`) antes de egresar y deja su fila en `agent_runs`. Para eso
  `agent_kind` suma el valor `food_photo`. A diferencia del chat, **no hay conversación
  ni mensajes**: sólo queda el run (audit).
- **Provider detrás del flag.** Con `stub` (default) el servicio devuelve una propuesta
  fija y ejercita el flujo de punta a punta sin IA ni nube; `bedrock` usa Claude con
  visión vía Converse, en `us-east-1` ([ADR 0048](0048-region-us-east-1.md)).
- **Límites de la imagen.** El portal la reduce en el navegador (lado mayor 1024 px,
  JPEG calidad 0,8). La API acepta `image/jpeg`, `image/png` e `image/webp` y rechaza
  con 400, antes de salir al servicio de agentes, lo que supere los 2 800 000
  caracteres en base64 (el body JSON admite 3 MB).
- **Tabla nueva `food_logs`** (migración `0057`), no `dietary_recalls`: el recordatorio
  lo carga y edita el profesional; el registro lo carga el deportista. Va bajo RLS, con
  la forma de `planMealSchema` en `meal` (jsonb) y los totales calculados al leer. Sin
  UPDATE: se corrige borrando y volviendo a registrar. La migración también agrega
  `food_photo` a `agent_kind`. Detalle en
  [`../architecture/data-model.md`](../architecture/data-model.md).
- **Quién ve qué.** El deportista ve y borra sólo sus registros. El profesional ve los
  de sus asignados (`assertCanAccessPatient`) como **total del día contra `targetKcal`**
  del tipo de día; si algún alimento quedó en texto libre, el total se marca **parcial**
  y no se muestra diferencia con el objetivo.
- **Auditoría.** Crear y borrar un registro quedan auditados (`food_log.created`,
  `food_log.deleted`). La lectura del profesional queda en el registro de lecturas
  ([ADR 0042](0042-registro-de-lecturas-de-datos-de-salud.md)): la migración `0058`
  suma el recurso `food_logs` al CHECK de `data_access_log`.

## Consecuencias

- **A favor**: el número es coherente con el plan y con el recordatorio de 24 horas,
  porque sale de la misma base; el deportista corrige sobre alimentos que conoce.
- **A favor**: no hay foto almacenada, así que no hay nada que filtrar, borrar ni
  retener; el patrón (`slug` + gramos, la API calcula) ya existía.
- **A favor**: se puede probar todo con el `stub`, sin activar la IA real.
- **En contra**: la precisión depende del catálogo (103 alimentos). Lo que no está
  queda en texto libre y el total del día sale parcial, sin comparar con el objetivo.
- **En contra**: el modelo puede equivocarse con porciones y platos mezclados; por eso
  la estimación se muestra con ±20 % y requiere revisión del deportista.
- **En contra**: subir la versión del consentimiento obliga a los deportistas que ya
  aceptaron a aceptar de nuevo antes de usar cualquier asistente del portal.
- **Pendiente**: activar el provider `bedrock` (gate legal de ADR 0014); ampliar el
  catálogo según lo que más quede en texto libre; sugerencias a partir de la foto.
