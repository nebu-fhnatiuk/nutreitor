import { BadRequestException, NotFoundException } from "@nestjs/common";
import { createDb, foodLogs, mealPlans, patients, users, withTenant, type Database } from "@nutreitor/db";
import { runMigrations } from "@nutreitor/db/migrate";
import { runSeed, SEED } from "@nutreitor/db/seed";
import { saveFoodLogSchema, type AuthOrg, type MembershipRole, type SaveFoodLogDto } from "@nutreitor/shared";
import { and, eq, inArray } from "drizzle-orm";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AuditService } from "../src/core/audit/audit.service.js";
import { TenantDbService } from "../src/core/database/tenant-db.service.js";
import { tenantStorage } from "../src/core/tenant/tenant-context.store.js";
import { FoodLogsService } from "../src/modules/patients/food-logs.service.js";

/**
 * Registro de comidas del deportista (KAN-110) contra Postgres real con el rol app:
 * guardar/listar/borrar lo propio, scoping del profesional y RLS.
 */
const APP_URL = process.env.DATABASE_URL!;
const OWNER_URL = process.env.DATABASE_OWNER_URL!;
const T: AuthOrg = { ...SEED.orgDemo };
const PRO_USER = "00000000-0000-0000-0000-0000000000f2";
const ATHLETE_USER = "00000000-0000-0000-0000-0000000000f3"; // ficha D1
const OTHER_USER = "5c0de110-0000-4000-8000-00000000f001"; // ficha D2 (mismo tenant, sin asignar)
const D1 = "00000000-0000-0000-0000-0000000000d1"; // asignado a pro@demo
const D2 = "00000000-0000-0000-0000-0000000000d2"; // sin asignar

let appDb: Database;
let appPool: pg.Pool;
let owner: Database;
let ownerPool: pg.Pool;
let svc: FoodLogsService;
const PLAN_MARKER = "food-logs-e2e";
let originalPlanBody: unknown;
const activePlan = () => and(eq(mealPlans.patientId, D1), eq(mealPlans.status, "active"));

const as = <X>(userId: string, role: MembershipRole, fn: () => Promise<X>) =>
  tenantStorage.run({ context: { tenantId: T.id, orgId: T.id, region: T.region }, org: T, user: { id: userId, role } }, fn);
const asAthlete = <X>(fn: () => Promise<X>) => as(ATHLETE_USER, "patient", fn);
const asOther = <X>(fn: () => Promise<X>) => as(OTHER_USER, "patient", fn);
const asPro = <X>(fn: () => Promise<X>) => as(PRO_USER, "professional", fn);

const DTO: SaveFoodLogDto = {
  loggedDate: "2026-10-19",
  meal: {
    name: "Almuerzo",
    items: [
      { text: "Arroz", qty: 150, unit: "g", macros: { kcal: 195, protein_g: 4, carbs_g: 42, fat_g: 0.5 } },
      { text: "Pollo", qty: 120, unit: "g", macros: { kcal: 198, protein_g: 37, carbs_g: 0, fat_g: 4 } },
    ],
  },
};

beforeAll(async () => {
  await runMigrations(OWNER_URL);
  await runSeed(OWNER_URL);
  ({ db: appDb, pool: appPool } = createDb(APP_URL));
  ({ db: owner, pool: ownerPool } = createDb(OWNER_URL));
  await owner.delete(foodLogs).where(inArray(foodLogs.patientId, [D1, D2]));
  await owner.insert(users).values({ id: OTHER_USER, email: "food-logs-athlete@demo.test", fullName: "Otro Deportista", hashedPassword: "x" }).onConflictDoNothing();
  // Autocuración: D2 se vincula siempre al deportista propio de este spec, venga como venga.
  await owner.update(patients).set({ userId: OTHER_USER }).where(eq(patients.id, D2));
  // El plan activo de D1 lo tocan otros tests: este fija su propio objetivo y lo restaura.
  const [plan] = await owner.select({ body: mealPlans.body }).from(mealPlans).where(activePlan()).limit(1);
  const polluted = (plan?.body as { generalNotes?: string } | undefined)?.generalNotes === PLAN_MARKER;
  originalPlanBody = polluted ? { layout: "day", day: { meals: [] } } : plan?.body;
  if (polluted) await owner.update(mealPlans).set({ body: originalPlanBody as never }).where(activePlan());
  await owner.update(mealPlans).set({ body: { layout: "day", day: { meals: [] }, targets: { kcal: 1900 }, generalNotes: PLAN_MARKER } }).where(activePlan());
  svc = new FoodLogsService(new TenantDbService(appDb), new AuditService());
});

afterAll(async () => {
  if (originalPlanBody) await owner?.update(mealPlans).set({ body: originalPlanBody as never }).where(activePlan());
  await owner?.delete(foodLogs).where(inArray(foodLogs.patientId, [D1, D2]));
  await owner?.update(patients).set({ userId: null }).where(eq(patients.id, D2));
  await appPool?.end();
  await ownerPool?.end();
});

const range = { from: "2026-10-13", to: "2026-10-20" };

describe("registro de comidas", () => {
  let id: string;

  it("valida: al menos un alimento", () => {
    expect(saveFoodLogSchema.safeParse(DTO).success).toBe(true);
    expect(saveFoodLogSchema.safeParse({ ...DTO, meal: { ...DTO.meal, items: [] } }).success).toBe(false);
  });

  it("el deportista guarda y lo ve con los macros calculados", async () => {
    const saved = await asAthlete(() => svc.saveMine(DTO));
    id = saved.id;
    expect(saved).toMatchObject({ patientId: D1, loggedDate: "2026-10-19" });
    expect(saved.totals.macros?.kcal).toBe(393);
    const days = await asAthlete(() => svc.listMine(range));
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ date: "2026-10-19", kcal: 393, partial: false });
    expect(days[0]!.logs[0]!.totals.macros?.kcal).toBe(393);
  });

  it("una fecha que Postgres rechaza responde 400, no 500", async () => {
    await expect(asAthlete(() => svc.saveMine({ ...DTO, loggedDate: "2026-13-45" }))).rejects.toBeInstanceOf(BadRequestException);
    expect(await owner.select().from(foodLogs).where(eq(foodLogs.patientId, D1))).toHaveLength(1);
  });

  it("rechaza rangos de más de 62 días", async () => {
    await expect(asAthlete(() => svc.listMine({ from: "2026-01-01", to: "2026-12-31" }))).rejects.toBeInstanceOf(BadRequestException);
  });

  it("otro deportista del mismo tenant no lo ve ni lo borra", async () => {
    expect(await asOther(() => svc.listMine(range))).toEqual([]);
    await expect(asOther(() => svc.deleteMine(id))).rejects.toBeInstanceOf(NotFoundException);
    expect(await owner.select().from(foodLogs).where(eq(foodLogs.id, id))).toHaveLength(1);
  });

  it("el profesional asignado lo ve con el objetivo del plan; uno no asignado, no", async () => {
    const days = await asPro(() => svc.listForPatient(D1, range));
    expect(days[0]).toMatchObject({ date: "2026-10-19", kcal: 393, targetKcal: 1900 });
    await expect(asPro(() => svc.listForPatient(D2, range))).rejects.toBeInstanceOf(NotFoundException);
  });

  it("RLS: desde otro tenant no se ve", async () => {
    const leaked = await withTenant(appDb, SEED.orgA.id, (tx) => tx.select().from(foodLogs).where(eq(foodLogs.patientId, D1)));
    expect(leaked).toHaveLength(0);
  });

  it("el deportista lo borra; después no queda", async () => {
    await asAthlete(() => svc.deleteMine(id));
    expect(await asAthlete(() => svc.listMine(range))).toEqual([]);
    await expect(asAthlete(() => svc.deleteMine(id))).rejects.toBeInstanceOf(NotFoundException);
  });
});
