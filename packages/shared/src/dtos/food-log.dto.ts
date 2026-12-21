import { z } from "zod";

import type { FoodDto } from "./food.dto.js";
import type { RecallTotals } from "./intake.dto.js";
import {
  foodRefFor,
  macrosForGrams,
  planMealSchema,
  weekdays,
  type MealItem,
  type MealPlanBody,
  type PlanMeal,
} from "./meal-plan.dto.js";

/**
 * Foto de comida (KAN-110): el deportista fotografía lo que come, el servicio de
 * agentes PROPONE alimentos por `slug` y gramos, y la API los resuelve contra el
 * catálogo y calcula los macros (el modelo nunca escribe valores nutricionales).
 * La foto no se persiste: solo viaja en el request.
 */

/** Margen de error que se muestra siempre junto a la estimación: "≈ 520 kcal (±20 %)". */
export const FOOD_PHOTO_UNCERTAINTY_PCT = 20;

export const foodPhotoRequestSchema = z.object({
  /** Base64 de la imagen ya reducida en el navegador (el body JSON admite 3 MB). */
  imageBase64: z.string().min(1).max(2_800_000).base64("La imagen no es un base64 válido."),
  mediaType: z.enum(["image/jpeg", "image/png", "image/webp"]),
});
export type FoodPhotoRequestDto = z.infer<typeof foodPhotoRequestSchema>;

/** Lo que devuelve el servicio de agentes (se valida: es salida de un modelo). */
export const foodPhotoProposalSchema = z.object({
  foodFound: z.boolean(),
  items: z
    .array(
      z.object({
        slug: z.string().min(1).max(80).optional(),
        text: z.string().trim().min(1).max(120),
        grams: z.number().positive().max(3000),
      }),
    )
    .max(20),
});
export type FoodPhotoProposal = z.infer<typeof foodPhotoProposalSchema>;

export interface FoodPhotoAnalysisDto {
  foodFound: boolean;
  items: MealItem[];
  /** Slugs propuestos que no existen en el catálogo (quedan en texto libre). */
  unresolved: string[];
  model: string;
}

/**
 * Resuelve la propuesta contra el catálogo. Con slug válido, el item queda vinculado y
 * con macros de la base; sin slug o con uno inexistente queda en texto libre, sin macros.
 */
export function resolveFoodPhoto(
  proposal: FoodPhotoProposal,
  catalog: Map<string, FoodDto>,
): { items: MealItem[]; unresolved: string[] } {
  if (!proposal.foodFound) return { items: [], unresolved: [] };
  const unresolved = new Set<string>();
  const items = proposal.items.map((it): MealItem => {
    const grams = Math.max(1, Math.round(it.grams));
    const food = it.slug ? catalog.get(it.slug) : undefined;
    if (!food) {
      if (it.slug) unresolved.add(it.slug);
      return { text: it.text, qty: grams, unit: "g" };
    }
    const ref = foodRefFor(food, grams);
    return { text: food.name, qty: grams, unit: "g", macros: macrosForGrams(ref.per100g, grams), food: ref };
  });
  return { items, unresolved: [...unresolved] };
}

/** Hoy + 1 día (UTC): holgura por huso horario; más allá es una fecha futura. */
function maxLoggedDate(): string {
  return new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
}

export const saveFoodLogSchema = z.object({
  loggedDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "fecha esperada YYYY-MM-DD")
    .refine((d) => d <= maxLoggedDate(), "La fecha no puede ser futura."),
  meal: planMealSchema.extend({
    items: planMealSchema.shape.items.min(1, "Cargá al menos un alimento.").max(20),
  }),
});
export type SaveFoodLogDto = z.infer<typeof saveFoodLogSchema>;

export interface FoodLogDto {
  id: string;
  patientId: string;
  loggedDate: string;
  meal: PlanMeal;
  createdAt: string;
  totals: RecallTotals;
}

export interface FoodLogDayDto {
  date: string;
  logs: FoodLogDto[];
  /** Suma de kcal de los registros del día; `null` si ninguno tiene macros. */
  kcal: number | null;
  /** Algún item quedó sin macros: el total es parcial y no se compara con el objetivo. */
  partial: boolean;
  targetKcal: number | null;
}

/** Agrupa los registros por día (más reciente primero) y los compara con el objetivo del plan. */
export function foodLogDays(logs: FoodLogDto[], plan: MealPlanBody | null): FoodLogDayDto[] {
  const byDate = new Map<string, FoodLogDto[]>();
  for (const l of logs) byDate.set(l.loggedDate, [...(byDate.get(l.loggedDate) ?? []), l]);
  return [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
    .map(([date, dayLogs]) => {
      const withKcal = dayLogs.map((l) => l.totals.macros?.kcal).filter((k): k is number => k != null);
      return {
        date,
        logs: dayLogs,
        kcal: withKcal.length ? withKcal.reduce((a, b) => a + b, 0) : null,
        partial: dayLogs.some((l) => l.totals.itemsWithoutMacros > 0),
        targetKcal: targetKcalFor(date, plan),
      };
    });
}

function targetKcalFor(date: string, plan: MealPlanBody | null): number | null {
  if (!plan) return null;
  if (plan.layout === "day") return plan.targets?.kcal ?? null;
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay(); // 0 = domingo
  const weekday = weekdays[(dow + 6) % 7]!;
  return plan.dayTargets?.[weekday]?.kcal ?? plan.targets?.kcal ?? null;
}
