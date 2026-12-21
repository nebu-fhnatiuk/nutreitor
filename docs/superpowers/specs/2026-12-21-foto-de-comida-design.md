# Foto de comida: estimar calorías desde el portal — diseño

- **Ticket:** KAN-110 (épica KAN-57, producto deportivo). Depende de KAN-49 (Bedrock)
  para el provider real.
- **Fecha:** 2026-12-21
- **Estado:** aprobado por Florencia Hnatiuk (2026-12-21)

## Para qué

El deportista le saca una foto a lo que come o toma, con el teléfono y desde el
portal, y ve una estimación de las calorías. Hoy, desde el portal, solo marca
"cumplí / en parte / no" en cada comida del plan (adherencia). La **ingesta real**
la carga el profesional en la consulta, con el recordatorio de 24 horas (ADR 0033).
Con la foto, el deportista registra lo que come sin escribir, y el profesional ve
esa ingesta al lado del plan y del requerimiento del día.

El roadmap (4.4) tenía "foto de carta / heladera / plato → sugerencias según el
plan". Esto es otra cosa: un registro, no una sugerencia. Las sugerencias quedan
para otro ticket.

## Objetivos

- Foto → alimentos reconocidos con porción → el deportista corrige → confirma →
  queda registrado, con kcal y macros.
- El profesional asignado ve el registro en la evolución del deportista, por día,
  frente al objetivo del tipo de día (ADR 0032) y junto con la adherencia.
- Las kcal y los macros salen de la **base de alimentos** (ADR 0018), no del modelo,
  para que el número sea coherente con el plan y el recordatorio de 24 horas.

## No objetivos

- Sugerencias o consejos al deportista ("comé menos de esto"). La lectura clínica
  es del profesional.
- Escaneo de códigos de barras o de etiquetas de envases.
- Micronutrientes (la base guarda energía y macros).
- Que el registro reemplace al recordatorio de 24 horas: siguen siendo cosas
  distintas.

## Anti-objetivos (sería un fracaso aunque funcione)

- Mostrar un número como si fuera exacto: **siempre es una estimación** (±20 %).
- Guardar la foto: es un dato más (puede mostrar la cara, la casa, otra persona) y
  no hace falta después de analizarla.
- Que funcione sin el consentimiento del deportista, o con la IA real antes de
  cerrar lo legal (ADR 0014).
- Que una foto sin comida, o una ambigua, termine en un registro inventado.

## Restricciones

- **Gate legal de Bedrock (ADR 0014):** el provider real queda detrás de
  `INFERENCE_PROVIDER`. Mientras no se active, el `stub` tiene que ejercitar el flujo
  completo con una respuesta determinística.
- **Consentimiento:** el que ya existe para los agentes del portal (`agent_consents`,
  ADR 0015) se extiende o versiona para cubrir el análisis de fotos. El gateway lo
  exige antes de analizar.
- **Topes de uso:** el mismo rate limit y el mismo tope mensual de tokens por tenant
  que los agentes (`agent_runs`, ADR 0014). Cada análisis deja su fila de audit.
- **Tamaño:** el body JSON de la API acepta hasta 3 MB. El portal reduce la foto en
  el navegador antes de mandarla (lado mayor de unos 1024 px, JPEG).
- **RLS:** el registro es un dato del tenant y vive bajo RLS, con el scoping del
  portal (el deportista solo ve lo suyo) y del profesional (solo sus asignados).
- **Región y datos de salud:** Bedrock vive en `us-east-1` (ADR 0048). La
  transferencia internacional ya está contemplada en el gate de ADR 0014.

## Enfoques considerados

| Enfoque | Qué da | Contra |
|---|---|---|
| **A. El modelo reconoce alimentos y porciones; la base pone los nutrientes (elegido)** | Número coherente con el plan; el deportista corrige sobre alimentos que conoce; mismo patrón que el borrador de plan de NUTRI (ADR 0020: el modelo propone slugs + gramos y la API calcula) | Si un alimento no está en la base, queda en texto libre y el total sale parcial |
| B. El modelo estima las calorías directamente | Más simple; cubre cualquier comida | Número opaco, no auditable, incoherente con la base; el deportista no tiene cómo corregirlo |
| C. Un servicio de visión de comida especializado (de terceros) | Puede reconocer mejor platos puntuales | Otro proveedor más con datos de salud, otro contrato, bases de alimentos de otro país |

Se eligió **A**: es el patrón que ya usa la app, y deja el número bajo control de la
base de alimentos.

## Cómo funciona (lo decidido)

### Lo que ve el deportista (portal)

1. En el portal hay un botón **"Sacale una foto a tu comida"**. Abre la cámara
   del teléfono (o la galería).
2. Si todavía no aceptó el consentimiento, se le muestra antes de la primera foto.
3. La app muestra lo que reconoció: cada alimento con su porción en medida casera
   cuando hay ("milanesa de carne, ~150 g"; "puré, 1 taza"; "agua con gas, 500 ml").
4. Puede cambiar un alimento (buscador de la base), ajustar la porción, sacar o
   agregar uno, y elegir a qué comida corresponde (desayuno, almuerzo…).
5. Confirma. Recién ahí ve **"≈ 620 kcal (±20 %)"** y los macros.
6. Si la foto no muestra comida o no se reconoce nada, se lo dice y no se registra
   nada.

### Lo que ve el profesional

En la evolución del deportista, una vista del **registro de comidas** por día: lo
que registró, las kcal y los macros del día, frente al objetivo del tipo de día. Si
algún alimento quedó en texto libre, el total se marca **parcial** y no se compara,
como en el recordatorio de 24 horas.

### Datos

- La **foto** no se guarda en ningún lado: viaja en el request, se analiza y se
  descarta.
- El **registro** guarda las comidas con la misma forma que las del plan y las del
  recordatorio (`planMealSchema`): items vinculados a la base, con cantidad y copia
  de los nutrientes por 100 g. Los totales se calculan al leer.
- El deportista puede borrar un registro suyo. Queda auditado.

### IA

- Se suma un endpoint al servicio de agentes, como `/plan-draft`: recibe la imagen
  y el catálogo, y devuelve una propuesta en JSON (alimento del catálogo o texto
  libre, más gramos). No devuelve calorías.
- La API valida la propuesta con zod, resuelve los slugs contra el catálogo y
  calcula los nutrientes.
- El `stub` devuelve una propuesta fija (por ejemplo, un plato con dos alimentos del
  catálogo), para probar el flujo de punta a punta sin IA.

## Lo que queda para el builder

- El nombre de la tabla y de los endpoints, y si el registro es una tabla nueva o
  reusa `dietary_recalls` con un origen distinto. La propuesta es tabla nueva
  (`food_logs`): el recordatorio lo carga el profesional y es editable por él; el
  registro lo carga el deportista.
- Cómo se versiona o extiende el consentimiento (nueva versión del de agentes, o
  uno propio).
- Dónde va el botón en el portal y cómo se ve la vista del profesional, siguiendo
  el tema Estadio.
- El prompt de visión y el formato exacto del JSON.
- Documentación: ADR nuevo, flujo en `docs/flows/` y tabla en
  `docs/architecture/data-model.md`.
