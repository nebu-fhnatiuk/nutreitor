import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { foodLogs, mealPlans, patients, type TenantTx } from "@nutreitor/db";
import {
  adherenceRangeSchema,
  foodLogDays,
  normalizeMealPlanBody,
  recallTotals,
  type AdherenceRangeDto,
  type FoodLogDayDto,
  type FoodLogDto,
  type MealPlanBody,
  type PlanMeal,
  type SaveFoodLogDto,
} from "@nutreitor/shared";
import { and, asc, eq, gte, lte } from "drizzle-orm";

import { AuditService } from "../../core/audit/audit.service.js";
import { TenantDbService } from "../../core/database/tenant-db.service.js";
import { getAuth } from "../../core/tenant/tenant-context.store.js";
import { assertCanAccessPatient, resolvePatientAccess } from "./patient-access.js";

type Row = typeof foodLogs.$inferSelect;

/**
 * Registro de comidas del deportista (KAN-110). El deportista guarda, lista y borra lo
 * suyo (su ficha sale de la sesión, nunca del cliente); el profesional lo ve en sus
 * asignados contra el objetivo del plan activo. Los totales se derivan al leer.
 */
@Injectable()
export class FoodLogsService {
  constructor(
    private readonly tenantDb: TenantDbService,
    private readonly audit: AuditService,
  ) {}

  async saveMine(dto: SaveFoodLogDto): Promise<FoodLogDto> {
    try {
      return await this.tenantDb.run(async (tx) => {
        const patientId = await resolveMyPatientId(tx);
        const ctx = this.tenantDb.context;
        const [row] = await tx
          .insert(foodLogs)
          .values({ tenantId: ctx.tenantId, region: ctx.region, patientId, loggedDate: dto.loggedDate, meal: dto.meal })
          .returning();
        await this.audit.recordForSession(tx, {
          action: "food_log.created",
          targetType: "patient",
          targetId: patientId,
          metadata: { foodLogId: row!.id, items: dto.meal.items.length },
        });
        return toDto(row!);
      });
    } catch (e) {
      if (isInvalidDate(e)) throw new BadRequestException("Fecha inválida.");
      throw e;
    }
  }

  async listMine(range: AdherenceRangeDto): Promise<FoodLogDayDto[]> {
    const r = parseRange(range);
    return this.tenantDb.run(async (tx) => {
      const patientId = await resolveMyPatientId(tx);
      return this.days(tx, patientId, r);
    });
  }

  deleteMine(id: string): Promise<void> {
    return this.tenantDb.run(async (tx) => {
      const patientId = await resolveMyPatientId(tx);
      const gone = await tx
        .delete(foodLogs)
        .where(and(eq(foodLogs.id, id), eq(foodLogs.patientId, patientId)))
        .returning({ id: foodLogs.id });
      if (gone.length === 0) throw new NotFoundException();
      await this.audit.recordForSession(tx, {
        action: "food_log.deleted",
        targetType: "patient",
        targetId: patientId,
        metadata: { foodLogId: id },
      });
    });
  }

  async listForPatient(patientId: string, range: AdherenceRangeDto): Promise<FoodLogDayDto[]> {
    const r = parseRange(range);
    return this.tenantDb.run(async (tx) => {
      await assertCanAccessPatient(tx, patientId, await resolvePatientAccess(tx));
      const [plan] = await tx
        .select({ body: mealPlans.body })
        .from(mealPlans)
        .where(and(eq(mealPlans.patientId, patientId), eq(mealPlans.status, "active")))
        .limit(1);
      return this.days(tx, patientId, r, plan ? (normalizeMealPlanBody(plan.body) as MealPlanBody) : null);
    });
  }

  private async days(tx: TenantTx, patientId: string, r: AdherenceRangeDto, plan: MealPlanBody | null = null): Promise<FoodLogDayDto[]> {
    const rows = await tx
      .select()
      .from(foodLogs)
      .where(and(eq(foodLogs.patientId, patientId), gte(foodLogs.loggedDate, r.from), lte(foodLogs.loggedDate, r.to)))
      .orderBy(asc(foodLogs.createdAt));
    return foodLogDays(rows.map(toDto), plan);
  }
}

function parseRange(range: AdherenceRangeDto): AdherenceRangeDto {
  const parsed = adherenceRangeSchema.safeParse(range);
  if (!parsed.success) throw new BadRequestException("Rango inválido (máx. 62 días).");
  return parsed.data;
}

async function resolveMyPatientId(tx: TenantTx): Promise<string> {
  const { user } = getAuth();
  const [p] = await tx.select({ id: patients.id }).from(patients).where(eq(patients.userId, user.id)).limit(1);
  if (!p) throw new NotFoundException("No encontramos tu ficha de paciente.");
  return p.id;
}

/** Postgres rechazó la fecha (p. ej. 2026-13-45): 22007/22008 (a veces en `cause`, según el driver). */
function isInvalidDate(e: unknown): boolean {
  const code = (x: unknown) => (x as { code?: string } | null)?.code;
  const c = code(e) ?? code((e as { cause?: unknown } | null)?.cause);
  return c === "22007" || c === "22008";
}

function toDto(row: Row): FoodLogDto {
  const meal = row.meal as PlanMeal;
  return {
    id: row.id,
    patientId: row.patientId,
    loggedDate: row.loggedDate,
    meal,
    createdAt: row.createdAt.toISOString(),
    totals: recallTotals([meal]),
  };
}
