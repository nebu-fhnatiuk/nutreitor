# Foto de comida (KAN-110) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** El deportista saca una foto de lo que come desde el portal, corrige lo que reconoció la IA, confirma y queda un registro con kcal y macros que el profesional ve frente al objetivo del día.

**Architecture:** Mismo patrón que el borrador de plan de NUTRI (ADR 0020): el servicio de agentes (Python) recibe la imagen y el catálogo y **propone** alimentos por `slug` + gramos; la API valida con zod, resuelve contra el catálogo y calcula los macros. La foto no se persiste. Lo confirmado se guarda en una tabla nueva `food_logs` bajo RLS, con la forma de `planMealSchema`.

**Tech Stack:** NestJS + Drizzle + Postgres (RLS), zod en `@nutreitor/shared`, FastAPI + psycopg + boto3 (Bedrock Converse) en `apps/agents`, Next.js (App Router) en `apps/web`, vitest.

**Spec:** `docs/superpowers/specs/2026-12-21-foto-de-comida-design.md`

## Global Constraints

- La foto **nunca se guarda**: ni en DB, ni en disco, ni en logs, ni en `agent_messages`. Solo viaja en el request y se descarta.
- Las kcal y los macros salen de la base de alimentos (`foodRefFor` + `macrosForGrams`), **nunca** del modelo.
- La estimación se muestra siempre como "≈ {kcal} kcal (±20 %)". Constante `FOOD_PHOTO_UNCERTAINTY_PCT = 20`.
- Requiere el consentimiento de asistentes vigente (`AGENT_CONSENT_VERSION`) y pasa por el tope de uso por tenant (`assertWithinBudget`) antes de egresar.
- Provider real detrás de `INFERENCE_PROVIDER`; default `stub` (ADR 0014). Nada de PHI a la nube con `stub`.
- La foto se reduce en el navegador: lado mayor 1024 px, JPEG calidad 0,8. La API rechaza imágenes en base64 de más de 2 800 000 caracteres (el body JSON admite 3 MB).
- Tipos de imagen aceptados: `image/jpeg`, `image/png`, `image/webp`.
- Textos en español rioplatense; identificadores en inglés.
- El deportista solo ve y borra sus registros; el profesional ve los de sus asignados (`assertCanAccessPatient`).
- Docs vivas (CLAUDE.md): ADR nuevo, `docs/architecture/data-model.md`, flujo en `docs/flows/`.

## Review Focus

1. **Foto sin comida** (una pared, una persona): el modelo responde `foodFound: false` → la UI dice "No reconocimos comida en la foto" y no se guarda nada. Test en Task 1 (`resolveFoodPhoto` con `foodFound: false`) y en Task 3 (stub/parseo).
2. **Salida del modelo rota** (JSON inválido o con otra forma): Python devuelve `status: "error"` y la API responde 503 (error del proveedor); si el JSON llega pero no cumple el schema de la propuesta, la API responde 502 — en ambos casos con un mensaje claro, sin guardar nada. Tests en Task 3 (`parse_proposal`) y Task 1 (schema rechaza).
3. **Alimento fuera del catálogo** (slug inventado o plato que no está): queda como item en texto libre, sin macros; el total del día sale **parcial** y no se compara con el objetivo. Tests en Task 1.
4. **Imagen demasiado grande o de un tipo no admitido:** 400 antes de salir al servicio de agentes. Test en Task 1 (schema).
5. **Borrar o leer el registro de otro:** otro deportista del mismo tenant o de otro tenant → 404. Test e2e en Task 5.

---

### Task 1: Contrato compartido: análisis de foto y registro de comidas

**Files:**
- Create: `packages/shared/src/dtos/food-log.dto.ts`
- Modify: `packages/shared/src/index.ts` (exportar el módulo nuevo)
- Test: `apps/api/test/food-log.spec.ts`

**Interfaces:**
- Consumes: `planMealSchema`, `foodRefFor`, `macrosForGrams`, `dayMacros`, `type MealItem`, `type PlanMeal`, `type MealPlanBody`, `weekdays` (`meal-plan.dto.ts`); `recallTotals`, `type RecallTotals` (`intake.dto.ts`); `type FoodDto` (`food.dto.ts`).
- Produces:
  - `FOOD_PHOTO_UNCERTAINTY_PCT = 20`
  - `foodPhotoRequestSchema` = `{ imageBase64: string (1..2_800_000), mediaType: "image/jpeg" | "image/png" | "image/webp" }`, tipo `FoodPhotoRequestDto`.
  - `foodPhotoProposalSchema` = `{ foodFound: boolean, items: Array<{ slug?: string (1..80), text: string (1..120), grams: number (>0, ≤3000) }> (max 20) }`, tipo `FoodPhotoProposal`. Es salida de un modelo: se valida siempre.
  - `resolveFoodPhoto(proposal: FoodPhotoProposal, catalog: Map<string, FoodDto>): { items: MealItem[]; unresolved: string[] }`. Con slug en el catálogo → item vinculado (`text` = nombre del catálogo, `qty` gramos redondeados, `unit: "g"`, `macros`, `food`). Sin slug o slug inexistente → item en texto libre `{ text, qty, unit: "g" }` sin `macros` ni `food`; el slug inexistente va a `unresolved`.
  - `interface FoodPhotoAnalysisDto { foodFound: boolean; items: MealItem[]; unresolved: string[]; model: string }`.
  - `saveFoodLogSchema` = `{ loggedDate: "YYYY-MM-DD", meal: planMealSchema con items .min(1).max(20) }`, tipo `SaveFoodLogDto`.
  - `interface FoodLogDto { id: string; patientId: string; loggedDate: string; meal: PlanMeal; createdAt: string; totals: RecallTotals }`.
  - `interface FoodLogDayDto { date: string; logs: FoodLogDto[]; kcal: number | null; partial: boolean; targetKcal: number | null }`.
  - `foodLogDays(logs: FoodLogDto[], plan: MealPlanBody | null): FoodLogDayDto[]`: agrupa por `loggedDate` (descendente). `kcal` = suma de `totals.macros?.kcal`; `partial` = algún log con `totals.itemsWithoutMacros > 0`; `targetKcal`: layout `week` → `dayTargets[weekday]?.kcal ?? targets?.kcal`; layout `day` → `targets?.kcal`; sin plan → `null`. El día de la semana sale de `new Date(date + "T12:00:00Z").getUTCDay()` mapeado al orden de `weekdays` (lunes primero).

- [ ] **Step 1: Escribir los tests que fallan** en `apps/api/test/food-log.spec.ts`, con un catálogo de prueba con `pan-blanco` y `huevo-duro` armado como en `apps/api/test/plan-draft.spec.ts`:

```ts
describe("resolveFoodPhoto", () => {
  it("vincula al catálogo y calcula los macros de la base, no del modelo", () => {
    const { items, unresolved } = resolveFoodPhoto(
      { foodFound: true, items: [{ slug: "pan-blanco", text: "pan", grams: 60.4 }] }, catalog);
    expect(items[0]).toMatchObject({ text: catalog.get("pan-blanco")!.name, qty: 60, unit: "g" });
    expect(items[0].macros?.kcal).toBeCloseTo(catalog.get("pan-blanco")!.per100g.energyKcal * 0.6, 0);
    expect(unresolved).toEqual([]);
  });
  it("deja en texto libre, sin macros, lo que no está en el catálogo", () => {
    const { items, unresolved } = resolveFoodPhoto(
      { foodFound: true, items: [{ slug: "no-existe", text: "guiso de lentejas", grams: 300 }, { text: "mate", grams: 250 }] }, catalog);
    expect(items).toEqual([
      { text: "guiso de lentejas", qty: 300, unit: "g" },
      { text: "mate", qty: 250, unit: "g" },
    ]);
    expect(unresolved).toEqual(["no-existe"]);
  });
  it("sin comida no devuelve items", () => {
    expect(resolveFoodPhoto({ foodFound: false, items: [] }, catalog).items).toEqual([]);
  });
});

describe("foodPhotoRequestSchema", () => {
  it("rechaza una imagen demasiado grande", () => {
    expect(foodPhotoRequestSchema.safeParse({ imageBase64: "a".repeat(2_800_001), mediaType: "image/jpeg" }).success).toBe(false);
  });
  it("rechaza un tipo no admitido", () => {
    expect(foodPhotoRequestSchema.safeParse({ imageBase64: "aGk=", mediaType: "image/gif" }).success).toBe(false);
  });
});

describe("foodPhotoProposalSchema", () => {
  it("rechaza una salida de modelo con otra forma", () => {
    expect(foodPhotoProposalSchema.safeParse({ items: [{ slug: "pan-blanco", grams: -1 }] }).success).toBe(false);
  });
});

describe("foodLogDays", () => {
  it("suma por día y compara contra el objetivo del día de la semana", () => {
    // 2026-12-19 es sábado
    const days = foodLogDays([log("2026-12-19", 500), log("2026-12-19", 700)],
      { layout: "week", days: {}, targets: { kcal: 2500 }, dayTargets: { sat: { kcal: 3200 } } });
    expect(days).toEqual([expect.objectContaining({ date: "2026-12-19", kcal: 1200, partial: false, targetKcal: 3200 })]);
  });
  it("marca el día como parcial si algún item no tiene macros", () => {
    const days = foodLogDays([log("2026-12-20", 500, { itemsWithoutMacros: 1 })], null);
    expect(days[0]).toMatchObject({ partial: true, targetKcal: null });
  });
});
```

`log(date, kcal, overrides?)` es un helper local del test que arma un `FoodLogDto` con `totals.macros.kcal = kcal`.

- [ ] **Step 2: Correr y verificar que falla**

Run: `cd apps/api && npx vitest run test/food-log.spec.ts`
Expected: FAIL, `resolveFoodPhoto` no está exportado.

- [ ] **Step 3: Implementar `food-log.dto.ts`** con las firmas de Interfaces. `resolveFoodPhoto` sigue el modelo de `resolvePlanDraft` (`plan-draft.dto.ts`), con la diferencia de que no descarta los items sin catálogo: los deja en texto libre.

- [ ] **Step 4: Correr y verificar que pasa**

Run: `cd apps/api && npx vitest run test/food-log.spec.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/dtos/food-log.dto.ts packages/shared/src/index.ts apps/api/test/food-log.spec.ts
git commit -m "KAN-110 feat(shared): contrato de la foto de comida y del registro"
```

---

### Task 2: Tabla `food_logs` y tipo de agente `food_photo`

**Files:**
- Create: `packages/db/migrations/0057_food_logs.sql`
- Create: `packages/db/src/schema/food-logs.ts`
- Modify: `packages/db/src/schema/index.ts`, `packages/db/src/schema/agents.ts` (sumar `"food_photo"` a `agentKind`)
- Modify: `docs/architecture/data-model.md` (tabla nueva en el `erDiagram` y en la tabla de RLS)
- Test: `apps/api/test/rls-catalog.e2e.spec.ts` (ya descubre las tablas solas; no se edita) y `apps/api/test/rls-isolation.e2e.spec.ts`

**Interfaces:**
- Produces: tabla `food_logs` (`id`, `tenant_id`, `region`, `patient_id` → `patients` ON DELETE CASCADE, `logged_date date NOT NULL`, `meal jsonb NOT NULL CHECK (jsonb_typeof(meal) = 'object')`, `created_at`); índice `(patient_id, logged_date DESC)`; `GRANT SELECT, INSERT, DELETE ... TO nutreitor_app` (sin UPDATE: se corrige borrando y volviendo a registrar); RLS `tenant_isolation` con `FORCE`, copiado de `0045_dietary_recalls.sql`. Drizzle: `export const foodLogs`. Enum: `ALTER TYPE agent_kind ADD VALUE IF NOT EXISTS 'food_photo';`.

- [ ] **Step 1: Escribir el test que falla:** en `rls-isolation.e2e.spec.ts`, sumar `food_logs` a los casos de aislamiento entre tenants, igual que `dietary_recalls`: insertado con el owner en el tenant A, no se ve desde el tenant B.
- [ ] **Step 2: Levantar la DB de prueba** (ver la nota de pruebas locales: Postgres 17 en `127.0.0.1:55432`) y correr: `cd apps/api && npx vitest run test/rls-isolation.e2e.spec.ts test/rls-catalog.e2e.spec.ts`. Expected: FAIL (la tabla no existe).
- [ ] **Step 3: Escribir la migración y el esquema Drizzle** con lo de Interfaces.
- [ ] **Step 4: Correr de nuevo los dos tests.** Expected: PASS. `rls-catalog` confirma que `food_logs` tiene RLS forzado.
- [ ] **Step 5: Actualizar `docs/architecture/data-model.md`** con `food_logs` (tenant-scoped, RLS, sin UPDATE, la foto no se guarda) y el valor `food_photo` de `agent_kind`.
- [ ] **Step 6: Commit**

```bash
git add packages/db docs/architecture/data-model.md apps/api/test/rls-isolation.e2e.spec.ts
git commit -m "KAN-110 feat(db): tabla food_logs y agente food_photo"
```

---

### Task 3: Servicio de agentes: endpoint `/food-photo`

**Files:**
- Create: `apps/agents/app/food_photo.py`
- Modify: `apps/agents/app/main.py` (endpoint)
- Create: `apps/agents/requirements-dev.txt` (`pytest`)
- Test: `apps/agents/tests/test_food_photo.py`

**Interfaces:**
- Consumes: `load_catalog(cur)` (`plan_draft.py`), `INFERENCE_PROVIDER`, `BEDROCK_MODEL_ID`, `BEDROCK_REGION`, `MAX_OUTPUT_TOKENS`, `InferenceResult`, `_estimate_tokens` (`inference.py`), `_check_budget`, `_insert_run`, `verify_agent_context` (`main.py`).
- Produces:
  - `parse_proposal(text: str) -> dict | None`: extrae el primer objeto JSON del texto; devuelve `None` si no parsea o si no tiene `foodFound` (bool) e `items` (lista).
  - `analyze(image_b64: str, media_type: str, catalog: list[dict]) -> tuple[dict | None, InferenceResult]`. Con `stub`: devuelve siempre `{"foodFound": True, "items": [{"slug": "pan-blanco", "text": "Pan blanco", "grams": 60}, {"slug": "huevo-duro", "text": "Huevo duro", "grams": 50}]}` y tokens estimados. Con `bedrock`: `converse` con un bloque `image` (bytes decodificados del base64, formato según `media_type`) y un bloque de texto con el catálogo (`slug`, `name`, `food_group`) y la instrucción de responder **solo** el JSON de `foodPhotoProposalSchema`; usar `slug` solo si el alimento está en la lista, si no `text` libre; estimar gramos de lo visible; `foodFound: false` si no hay comida o bebida.
  - `POST /food-photo` con body `{ imageBase64: str, mediaType: str }` → `{ "model": str, "status": "ok" | "error", "proposal": dict | None }`. Mismo pipeline que `/plan-draft`: verificar el contexto firmado (401 si falta), `set_config('app.current_tenant_id', …)`, `_check_budget`, `load_catalog`, `analyze`, `_insert_run(cur, ctx, None, "food_photo", result, latency_ms)`. **No** crea conversación ni mensajes y **no** loguea la imagen.

- [ ] **Step 1: Escribir los tests que fallan** en `apps/agents/tests/test_food_photo.py`:

```python
def test_parse_proposal_valido():
    assert parse_proposal('bla {"foodFound": true, "items": []} bla') == {"foodFound": True, "items": []}

def test_parse_proposal_roto_devuelve_none():
    assert parse_proposal("no es json") is None
    assert parse_proposal('{"items": []}') is None

def test_stub_propone_slugs_del_catalogo(monkeypatch):
    proposal, result = analyze("aGk=", "image/jpeg", [{"slug": "pan-blanco", "name": "Pan blanco", "food_group": "cereales"}])
    assert proposal["foodFound"] is True
    assert [i["slug"] for i in proposal["items"]] == ["pan-blanco", "huevo-duro"]
    assert result.status == "ok"
```

- [ ] **Step 2: Correr y verificar que falla**

Run: `cd apps/agents && python3 -m pip install -q -r requirements.txt -r requirements-dev.txt && INFERENCE_PROVIDER=stub python3 -m pytest tests/test_food_photo.py -q`
Expected: FAIL (`food_photo` no existe).

- [ ] **Step 3: Implementar `food_photo.py` y el endpoint en `main.py`** con lo de Interfaces.
- [ ] **Step 4: Correr de nuevo.** Expected: PASS. Además: `docker build -t nutreitor-agents:dev apps/agents` termina bien.
- [ ] **Step 5: Commit**

```bash
git add apps/agents
git commit -m "KAN-110 feat(agents): análisis de foto de comida (stub y Bedrock)"
```

---

### Task 4: Gateway: analizar la foto desde el portal

**Files:**
- Modify: `apps/api/src/modules/agents/agents.service.ts` (método nuevo), `apps/api/src/modules/portal/portal.controller.ts` (rutas), `packages/shared/src/dtos/agent.dto.ts` (`AGENT_CONSENT_VERSION = "2026-12-21"`)
- Modify: `apps/web/src/components/portal/portal-assistant.tsx` (texto del consentimiento: sumar que las fotos de comida se analizan con IA y no se guardan)
- Test: `apps/api/test/agents-authz.e2e.spec.ts`

**Interfaces:**
- Consumes: `foodPhotoRequestSchema`, `foodPhotoProposalSchema`, `resolveFoodPhoto`, `type FoodPhotoAnalysisDto` (Task 1); `FoodsService.catalogBySlugs`, `FoodsService.search`.
- Produces:
  - `AgentsService.analyzeFoodPhoto(dto: FoodPhotoRequestDto): Promise<FoodPhotoAnalysisDto>`: dentro de `tenantDb.run`, `resolveMyPatient` + `hasConsent` (sin consentimiento → `ForbiddenException("Necesitás aceptar el uso de asistentes primero.")`); después `assertWithinBudget()`; `post("/food-photo", dto)`; `status !== "ok"` → `ServiceUnavailableException("No pudimos analizar la foto. Probá de nuevo en un rato.")`; propuesta inválida → `BadGatewayException("No pudimos leer el análisis de la foto.")`; resuelve con `catalogBySlugs` + `resolveFoodPhoto`.
  - `POST portal/me/food-photo` (`@RequireCapability("portal:agent")`, body validado con `foodPhotoRequestSchema`) → `FoodPhotoAnalysisDto`.
  - `GET portal/me/foods?q=` (`@RequireCapability("portal:agent")`, `foodSearchSchema`) → `FoodDto[]` vía `FoodsService.search`. El deportista no tiene `food:read`; esta ruta le da el buscador solo para corregir la foto.

- [ ] **Step 1: Escribir los tests que fallan** en `agents-authz.e2e.spec.ts`, con el mismo `ENV_STUB` (cortan antes de egresar):
  - `analyzeFoodPhoto` sin consentimiento vigente → `ForbiddenException`.
  - Con un consentimiento de la versión vieja (`"2026-06-05"`) también → `ForbiddenException`, porque cambió el texto.
  - Llamado por un usuario sin ficha de paciente → `NotFoundException`.
- [ ] **Step 2: Correr** `cd apps/api && npx vitest run test/agents-authz.e2e.spec.ts`. Expected: FAIL (`analyzeFoodPhoto` no existe).
- [ ] **Step 3: Implementar** el método, las dos rutas, el cambio de versión y el texto del consentimiento.
- [ ] **Step 4: Correr de nuevo.** Expected: PASS. También `npx -y pnpm@9.12.3 -w turbo run typecheck lint`. Expected: sin errores.
- [ ] **Step 5: Commit**

```bash
git add apps/api packages/shared apps/web/src/components/portal/portal-assistant.tsx
git commit -m "KAN-110 feat(api): analizar la foto de comida desde el portal"
```

---

### Task 5: Registro de comidas: guardar, listar y borrar

**Files:**
- Create: `apps/api/src/modules/patients/food-logs.service.ts`, `apps/api/src/modules/patients/food-logs.controller.ts`
- Modify: `apps/api/src/modules/patients/patients.module.ts`, `apps/api/src/modules/portal/portal.controller.ts`, `apps/api/src/modules/portal/portal.module.ts`
- Test: `apps/api/test/food-logs.e2e.spec.ts`

**Interfaces:**
- Consumes: `foodLogs` (Task 2), `saveFoodLogSchema`, `recallTotals`, `foodLogDays`, `type FoodLogDto`, `type FoodLogDayDto` (Task 1), `normalizeMealPlanBody`, `resolvePatientAccess`, `assertCanAccessPatient`, `AuditService.recordForSession` (como en `recalls.service.ts`).
- Produces (`FoodLogsService`):
  - `saveMine(dto: SaveFoodLogDto): Promise<FoodLogDto>`: resuelve la propia ficha por la sesión (como `AgentsService.resolveMyPatient`), inserta, audita `food_log.created`.
  - `listMine(range: { from: string; to: string }): Promise<FoodLogDayDto[]>`: rango máximo 62 días (`adherenceRangeSchema`).
  - `deleteMine(id: string): Promise<void>`: solo si el registro es de su ficha; si no, `NotFoundException`. Audita `food_log.deleted`.
  - `listForPatient(patientId: string, range): Promise<FoodLogDayDto[]>`: exige `assertCanAccessPatient`; carga el plan activo para `targetKcal`.
  - Rutas: `POST portal/me/food-logs`, `GET portal/me/food-logs?from&to`, `DELETE portal/me/food-logs/:id` (`portal:self_report`); `GET patients/:patientId/food-logs?from&to` (`plan:read`).

- [ ] **Step 1: Escribir los tests e2e que fallan** en `food-logs.e2e.spec.ts`, con el seed y el helper `as(...)` de `recalls.e2e.spec.ts`:
  - El deportista guarda un registro y lo ve en `listMine` con `totals.macros.kcal` calculado.
  - `saveMine` con `meal.items` vacío → error de validación (no se guarda nada).
  - Otro deportista del mismo tenant: `deleteMine(id)` → `NotFoundException`, y no lo ve en su `listMine`.
  - El profesional asignado lo ve en `listForPatient` con `targetKcal` del plan activo; uno no asignado → `ForbiddenException` o `NotFoundException`, como en `recalls.e2e`.
  - Desde otro tenant no se ve (RLS).
- [ ] **Step 2: Correr** `cd apps/api && npx vitest run test/food-logs.e2e.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implementar** el servicio, el controller del profesional y las rutas del portal.
- [ ] **Step 4: Correr de nuevo.** Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add apps/api
git commit -m "KAN-110 feat(api): registro de comidas del deportista"
```

---

### Task 6: Portal: sacar la foto, corregir y confirmar

**Files:**
- Create: `apps/web/src/components/portal/food-photo.tsx`
- Create: `apps/web/src/lib/image-resize.ts`
- Modify: `apps/web/src/components/portal/portal-view.tsx` (botón "Sacale una foto a tu comida")

**Interfaces:**
- Consumes: `POST portal/me/food-photo`, `GET portal/me/foods`, `POST/GET/DELETE portal/me/food-logs`, `GET/POST agents consent` del portal (el mismo que usa `portal-assistant.tsx`); `FOOD_PHOTO_UNCERTAINTY_PCT`, `recallTotals`, `foodRefFor`, `macrosForGrams` (shared).
- Produces: `resizeImage(file: File, maxSide = 1024, quality = 0.8): Promise<{ base64: string; mediaType: "image/jpeg" }>` (canvas, sin el prefijo `data:`); componente `FoodPhoto`.

Comportamiento (sale del spec):
1. Botón → `<input type="file" accept="image/*" capture="environment">`.
2. Sin consentimiento vigente → se muestra el consentimiento antes de mandar la foto.
3. Mientras analiza: estado de carga. `foodFound: false` → "No reconocimos comida en la foto. Probá con otra." 429/502/503 → el mensaje de la API.
4. Revisión: lista de items con nombre y porción; cambiar el alimento (buscador `portal/me/foods`), editar los gramos, sacar o agregar uno; selector de comida (Desayuno, Almuerzo, Merienda, Cena, Colación, Otra) y fecha (hoy por defecto). Los items sin catálogo se ven marcados "sin datos nutricionales".
5. Recién al tocar **Confirmar** se guarda y se muestra "≈ {kcal} kcal (±20 %)" y los macros; si hay items sin datos, "estimación parcial".
6. Debajo, la lista de lo registrado hoy, con opción de borrar.

- [ ] **Step 1: Implementar `resizeImage` y `FoodPhoto`**, siguiendo los componentes del portal (`portal-adherence.tsx`, `api`, `useFeedback`) y el tema Estadio.
- [ ] **Step 2: Verificar** `npx -y pnpm@9.12.3 -w turbo run typecheck lint --filter=@nutreitor/web`. Expected: sin errores.
- [ ] **Step 3: Probar en la app** (API en 3011, web en 3005, `INFERENCE_PROVIDER=stub` en agentes) entrando con un deportista del seed: subir una foto → aparecen "Pan blanco 60 g" y "Huevo duro 50 g" → cambiar los gramos → confirmar → se ve "≈ … kcal (±20 %)" y el registro del día. Captura con Playwright.
- [ ] **Step 4: Commit**

```bash
git add apps/web
git commit -m "KAN-110 feat(web): foto de comida en el portal"
```

---

### Task 7: Profesional: registro de comidas en la ficha

**Files:**
- Create: `apps/web/src/components/patients/food-log-panel.tsx`
- Modify: `apps/web/src/components/patients/intake-tab.tsx` (sumar el panel debajo de `IntakePanel`)

**Interfaces:**
- Consumes: `GET patients/:patientId/food-logs?from&to` → `FoodLogDayDto[]` (Task 5).

Comportamiento: últimos 14 días; por día, las comidas registradas con sus items, el total "≈ {kcal} kcal" frente a `targetKcal` ("objetivo 3200") y la diferencia en %. Si `partial`, "parcial: hay alimentos sin datos" y no se muestra la diferencia. Sin registros: "El deportista todavía no registró comidas con foto."

- [ ] **Step 1: Implementar `FoodLogPanel`** con el estilo de `IntakePanel`.
- [ ] **Step 2: Verificar** typecheck y lint de `@nutreitor/web`. Expected: sin errores.
- [ ] **Step 3: Probar en la app** con `pro@demo.test`: la ficha del deportista de la Task 6 muestra el registro con el objetivo del día.
- [ ] **Step 4: Commit**

```bash
git add apps/web
git commit -m "KAN-110 feat(web): registro de comidas en la ficha del deportista"
```

---

### Task 8: Documentación

**Files:**
- Create: `docs/decisions/0055-foto-de-comida.md`
- Create: `docs/flows/food-log.md`
- Modify: `ROADMAP.md` (4.4: sumar el ítem del registro con foto, con KAN-110)

- [ ] **Step 1: ADR 0055** con contexto, decisión (los enfoques A/B/C del spec, la foto que no se guarda, el consentimiento versionado, `food_photo` en `agent_runs` sin conversación) y consecuencias (la precisión depende del catálogo de 103 alimentos; lo que falta queda parcial).
- [ ] **Step 2: Flujo** en `docs/flows/food-log.md` con un `sequenceDiagram` Mermaid: portal → API (consentimiento, tope) → agentes (catálogo, inferencia, `agent_runs`) → API (zod, catálogo, macros) → portal (revisión) → `food_logs` → ficha del profesional. Usar la skill `nutreitor-docs`.
- [ ] **Step 3: Commit**

```bash
git add docs ROADMAP.md
git commit -m "KAN-110 docs: ADR 0055 y flujo de la foto de comida"
```
