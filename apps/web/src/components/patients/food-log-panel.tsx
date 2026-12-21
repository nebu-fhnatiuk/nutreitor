"use client";

import { useEffect, useMemo, useState } from "react";
import { FOOD_PHOTO_UNCERTAINTY_PCT, isoDay, type FoodLogDayDto } from "@nutreitor/shared";

import { Alert, Card, EmptyState, Loading, SectionHeading } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";

import { fmt, fmtMeasured } from "./anthro-format";

const DAYS = 14;

/**
 * Comidas que el deportista registró con foto (KAN-110), de solo lectura: últimos 14 días,
 * con el total estimado frente al objetivo del día. La estimación lleva su margen de error.
 */
export function FoodLogPanel({ patientId }: { patientId: string }) {
  const [days, setDays] = useState<FoodLogDayDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Fecha local del navegador: toISOString() corre el día en Argentina a la noche.
  const range = useMemo(() => ({ from: isoDay(new Date(), -(DAYS - 1)), to: isoDay(new Date()) }), []);

  useEffect(() => {
    api<FoodLogDayDto[]>(`patients/${patientId}/food-logs?from=${range.from}&to=${range.to}`)
      .then(setDays)
      .catch((e) => setError(errorMessage(e)));
  }, [patientId, range]);

  return (
    <div className="space-y-3">
      <div>
        <SectionHeading>Comidas registradas con foto</SectionHeading>
        <p className="mt-1 text-sm text-stone-500">Últimos {DAYS} días. Son estimaciones a partir de la foto (±{FOOD_PHOTO_UNCERTAINTY_PCT} %).</p>
      </div>
      {error ? (
        <Alert>{error}</Alert>
      ) : !days ? (
        <Loading />
      ) : days.length === 0 ? (
        <EmptyState>El deportista todavía no registró comidas con foto.</EmptyState>
      ) : (
        days.map((d) => <DayCard key={d.date} day={d} />)
      )}
    </div>
  );
}

function DayCard({ day }: { day: FoodLogDayDto }) {
  const diff =
    day.kcal != null && day.targetKcal != null && !day.partial && day.targetKcal > 0
      ? Math.round(((day.kcal - day.targetKcal) / day.targetKcal) * 100)
      : null;
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-medium">{fmtMeasured(day.date)}</h3>
        <p className="text-sm text-stone-600">
          {day.kcal != null && <span className="font-medium text-stone-900">≈ {fmt(day.kcal, 0)} kcal</span>}
          {day.kcal != null && day.targetKcal != null && " · "}
          {day.targetKcal != null && <span>objetivo {fmt(day.targetKcal, 0)}</span>}
          {diff != null && (
            <span className="ml-1">
              ({diff > 0 ? "+" : ""}
              {diff} %)
            </span>
          )}
        </p>
      </div>
      {day.partial && <p className="text-xs text-amber-700">parcial: hay alimentos sin datos</p>}
      <ul className="space-y-2 text-sm">
        {day.logs.map((l) => (
          <li key={l.id}>
            <p className="font-medium">{l.meal.name}</p>
            <p className="text-stone-600">
              {l.meal.items.map((it) => (it.qty != null ? `${it.text} (${it.qty} ${it.unit ?? ""})`.replace(" )", ")") : it.text)).join(", ")}
            </p>
          </li>
        ))}
      </ul>
    </Card>
  );
}
