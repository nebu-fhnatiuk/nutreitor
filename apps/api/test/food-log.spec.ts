import {
  foodLogDays,
  foodPhotoProposalSchema,
  foodPhotoRequestSchema,
  resolveFoodPhoto,
  saveFoodLogSchema,
  type FoodDto,
  type FoodLogDto,
} from "@nutreitor/shared";
import { describe, expect, it } from "vitest";

/** Foto de comida (KAN-110): la API resuelve la propuesta del modelo contra el catálogo. */
const food = (slug: string, kcal: number, p: number, c: number, g: number): FoodDto => ({
  id: `00000000-0000-4000-8000-${String(slug.length).padStart(12, "0")}`,
  slug,
  source: "catalog",
  name: slug.replace(/-/g, " "),
  group: "Cereales",
  per100g: { energyKcal: kcal, proteinG: p, carbsG: c, fatG: g, fiberG: null, sugarsG: null, satFatG: null, sodiumMg: null },
  portions: [],
  extra: {},
  allergens: [],
  attribution: "USDA FoodData Central",
  archived: false,
});
const catalog = new Map([
  ["pan-blanco", food("pan-blanco", 265, 9, 49, 3.2)],
  ["huevo-duro", food("huevo-duro", 155, 12.6, 1.1, 10.6)],
]);

const log = (date: string, kcal: number, totals: Partial<FoodLogDto["totals"]> = {}): FoodLogDto => ({
  id: "00000000-0000-4000-8000-000000000001",
  patientId: "00000000-0000-4000-8000-000000000002",
  loggedDate: date,
  meal: { name: "Almuerzo", items: [] },
  createdAt: `${date}T12:00:00.000Z`,
  totals: { macros: { kcal }, items: 1, itemsWithoutMacros: 0, byMeal: [], ...totals },
});

describe("resolveFoodPhoto", () => {
  it("vincula al catálogo y calcula los macros de la base, no del modelo", () => {
    const { items, unresolved } = resolveFoodPhoto(
      { foodFound: true, items: [{ slug: "pan-blanco", text: "pan", grams: 60.4 }] }, catalog);
    expect(items[0]).toMatchObject({ text: catalog.get("pan-blanco")!.name, qty: 60, unit: "g" });
    expect(items[0]!.macros?.kcal).toBeCloseTo(catalog.get("pan-blanco")!.per100g.energyKcal * 0.6, 0);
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

describe("resolveFoodPhoto: bordes", () => {
  it("con foodFound false ignora los items que mande el modelo", () => {
    const r = resolveFoodPhoto({ foodFound: false, items: [{ slug: "pan-blanco", text: "pan", grams: 60 }, { slug: "x", text: "y", grams: 5 }] }, catalog);
    expect(r).toEqual({ items: [], unresolved: [] });
  });
  it("nunca devuelve qty 0 al redondear", () => {
    const { items } = resolveFoodPhoto(
      { foodFound: true, items: [{ slug: "pan-blanco", text: "pan", grams: 0.4 }, { text: "sal", grams: 0.3 }] }, catalog);
    expect(items.map((i) => i.qty)).toEqual([1, 1]);
  });
});

describe("foodPhotoRequestSchema", () => {
  it("rechaza una imagen demasiado grande", () => {
    expect(foodPhotoRequestSchema.safeParse({ imageBase64: "a".repeat(2_800_004), mediaType: "image/jpeg" }).success).toBe(false);
  });
  it("rechaza un string que no es base64", () => {
    expect(foodPhotoRequestSchema.safeParse({ imageBase64: "no es base64 !!", mediaType: "image/jpeg" }).success).toBe(false);
    expect(foodPhotoRequestSchema.safeParse({ imageBase64: "aGk=", mediaType: "image/jpeg" }).success).toBe(true);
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
  it("con plan de layout day usa targets.kcal", () => {
    const days = foodLogDays([log("2026-12-19", 500)], { layout: "day", day: { meals: [] }, targets: { kcal: 2100 } });
    expect(days[0]!.targetKcal).toBe(2100);
  });
  it("en un domingo sin dayTargets cae a targets.kcal", () => {
    // 2026-12-20 es domingo
    const days = foodLogDays([log("2026-12-20", 500)],
      { layout: "week", days: {}, targets: { kcal: 2500 }, dayTargets: { sat: { kcal: 3200 } } });
    expect(days[0]!.targetKcal).toBe(2500);
  });
  it("ordena los días de más reciente a más antiguo", () => {
    const days = foodLogDays([log("2026-12-18", 100), log("2026-12-20", 200)], null);
    expect(days.map((d) => d.date)).toEqual(["2026-12-20", "2026-12-18"]);
  });
});

describe("saveFoodLogSchema.loggedDate", () => {
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const body = (loggedDate: string) => ({ loggedDate, meal: { name: "Almuerzo", items: [{ text: "Pan" }] } });
  it("acepta hoy y mañana (holgura de huso horario)", () => {
    expect(saveFoodLogSchema.safeParse(body(day(0))).success).toBe(true);
    expect(saveFoodLogSchema.safeParse(body(day(1))).success).toBe(true);
  });
  it("rechaza pasado mañana con un mensaje en español", () => {
    const r = saveFoodLogSchema.safeParse(body(day(2)));
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain("La fecha no puede ser futura.");
  });
});
