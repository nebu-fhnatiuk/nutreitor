"use client";

import { Camera, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  FOOD_PHOTO_UNCERTAINTY_PCT,
  foodRefFor,
  isoDay,
  macrosForGrams,
  recallTotals,
  type AgentConsentDto,
  type FoodDto,
  type FoodLogDayDto,
  type FoodLogDto,
  type FoodPhotoAnalysisDto,
  type MealItem,
  type RecallTotals,
} from "@nutreitor/shared";

import { Alert, Button, Card, Input, SectionHeading, Select, Spinner, useFeedback } from "@/components/ui";
import { ApiError, api, errorMessage } from "@/lib/api";
import { resizeImage } from "@/lib/image-resize";
import { ConsentGate } from "./portal-assistant";

const MEALS = ["Desayuno", "Almuerzo", "Merienda", "Cena", "Colación", "Otra"] as const;

function mealForNow(): (typeof MEALS)[number] {
  const h = new Date().getHours();
  if (h < 11) return "Desayuno";
  if (h < 15) return "Almuerzo";
  if (h < 19) return "Merienda";
  return "Cena";
}

/** "≈ 520 kcal (±20 %)" — siempre con el margen; sin kcal no hay estimación. */
function kcalLabel(t: RecallTotals): string | null {
  const kcal = t.macros?.kcal;
  return kcal == null ? null : `≈ ${Math.round(kcal)} kcal (±${FOOD_PHOTO_UNCERTAINTY_PCT} %)`;
}

function macrosLine(t: RecallTotals): string | null {
  const m = t.macros;
  if (!m) return null;
  const parts = [
    m.protein_g != null && `P ${Math.round(m.protein_g)} g`,
    m.carbs_g != null && `C ${Math.round(m.carbs_g)} g`,
    m.fat_g != null && `G ${Math.round(m.fat_g)} g`,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** Cambia los gramos; si el item está vinculado a la base, recalcula los macros. */
function withGrams(item: MealItem, grams: number): MealItem {
  if (!item.food) return { ...item, qty: grams, unit: "g" };
  const { portion: _p, count: _c, ...food } = item.food;
  return { ...item, qty: grams, unit: "g", food: { ...food, grams }, macros: macrosForGrams(food.per100g, grams) };
}

function withFood(food: FoodDto, grams: number): MealItem {
  const ref = foodRefFor(food, grams);
  return { text: food.name, qty: grams, unit: "g", macros: macrosForGrams(ref.per100g, grams), food: ref };
}

/**
 * Foto de comida (KAN-110): el deportista fotografía lo que come, corrige lo que
 * reconoció la IA y confirma. La foto se reduce en el navegador, viaja una sola vez
 * en el request y no se guarda en ningún estado ni storage: solo queda el registro
 * confirmado (alimentos + gramos + macros de la base).
 */
export function FoodPhoto() {
  const { toast, confirm } = useFeedback();
  const [consent, setConsent] = useState<AgentConsentDto | null>(null);
  const [consentBusy, setConsentBusy] = useState(false);
  const [phase, setPhase] = useState<"idle" | "analyzing" | "review">("idle");
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<MealItem[]>([]);
  const [mealName, setMealName] = useState<string>(mealForNow());
  const [date, setDate] = useState(() => isoDay(new Date()));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<FoodLogDto | null>(null);
  const [today, setToday] = useState<FoodLogDto[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);

  const todayIso = isoDay(new Date());

  const loadToday = useCallback(async () => {
    try {
      const d = isoDay(new Date());
      const days = await api<FoodLogDayDto[]>(`portal/me/food-logs?from=${d}&to=${d}`);
      setToday(days.find((x) => x.date === d)?.logs ?? []);
    } catch {
      /* la lista es secundaria: sin ella el resto sigue andando */
    }
  }, []);

  useEffect(() => {
    void loadToday();
    api<AgentConsentDto>("portal/agents/consent")
      .then(setConsent)
      .catch(() => {});
  }, [loadToday]);

  async function accept() {
    setConsentBusy(true);
    setError(null);
    try {
      setConsent(await api<AgentConsentDto>("portal/agents/consent", { method: "POST" }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setConsentBusy(false);
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    setSaved(null);
    setPhase("analyzing");
    try {
      const { base64, mediaType } = await resizeImage(file);
      const res = await api<FoodPhotoAnalysisDto>("portal/me/food-photo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageBase64: base64, mediaType }),
      });
      if (!res.foodFound || res.items.length === 0) {
        setError("No reconocimos comida en la foto. Probá con otra.");
        setPhase("idle");
        return;
      }
      setItems(res.items);
      setMealName(mealForNow());
      setDate(isoDay(new Date()));
      setPhase("review");
    } catch (e) {
      // 502/503 traen un mensaje pensado para la persona; errorMessage() lo taparía.
      setError(
        e instanceof ApiError && (e.status === 502 || e.status === 503) && e.message
          ? e.message
          : errorMessage(e),
      );
      setPhase("idle");
    } finally {
      if (fileRef.current) fileRef.current.value = ""; // suelta la referencia a la foto
    }
  }

  async function save() {
    setSaving(true);
    try {
      const log = await api<FoodLogDto>("portal/me/food-logs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loggedDate: date, meal: { name: mealName, items } }),
      });
      setSaved(log);
      setItems([]);
      setPhase("idle");
      void loadToday();
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setSaving(false);
    }
  }

  async function remove(log: FoodLogDto) {
    const ok = await confirm({
      title: `¿Borrar el registro de ${log.meal.name}?`,
      confirmLabel: "Borrar",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api(`portal/me/food-logs/${log.id}`, { method: "DELETE" });
      setToday((l) => l.filter((x) => x.id !== log.id));
      if (saved?.id === log.id) setSaved(null);
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  }

  const accepted = consent?.accepted === true;
  const reviewTotals = recallTotals([{ name: mealName, items }]);

  return (
    <Card>
      <SectionHeading className="mb-1">Tu comida</SectionHeading>
      <p className="mb-4 text-sm text-stone-600">
        Sacale una foto a lo que vas a comer y te armamos el registro. Después lo corregís vos.
      </p>

      {error && <Alert className="mb-3">{error}</Alert>}

      {phase === "analyzing" && (
        <p role="status" className="flex items-center gap-2 text-sm text-stone-600">
          <Spinner /> Analizando la foto…
        </p>
      )}

      {phase === "idle" && consent && !accepted && (
        <div className="rounded-xl border border-stone-200">
          <ConsentGate busy={consentBusy} error={null} onAccept={() => void accept()} />
        </div>
      )}

      {phase === "idle" && accepted && (
        <>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            aria-label="Foto de tu comida"
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
          <Button onClick={() => fileRef.current?.click()}>
            <Camera className="h-4 w-4" aria-hidden /> Sacale una foto a tu comida
          </Button>
        </>
      )}

      {phase === "review" && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-3">
            <label className="text-sm text-stone-600">
              Comida
              <Select value={mealName} onChange={(e) => setMealName(e.target.value)} className="mt-1 w-40">
                {MEALS.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </Select>
            </label>
            <label className="text-sm text-stone-600">
              Fecha
              <Input
                type="date"
                value={date}
                max={todayIso}
                onChange={(e) => e.target.value && setDate(e.target.value)}
                className="mt-1 w-44"
              />
            </label>
          </div>

          <ul className="space-y-2">
            {items.map((it, i) => (
              <ReviewItem
                key={i}
                item={it}
                onChange={(next) => setItems((l) => l.map((x, j) => (j === i ? next : x)))}
                onRemove={() => setItems((l) => l.filter((_, j) => j !== i))}
              />
            ))}
          </ul>

          {items.length < 20 && <FoodSearch label="Agregar un alimento" onPick={(f) => setItems((l) => [...l, withFood(f, 100)])} />}

          {items.length > 0 && (
            <p className="text-sm text-stone-700">
              {kcalLabel(reviewTotals) ?? "Sin datos nutricionales todavía"}
              {reviewTotals.itemsWithoutMacros > 0 && kcalLabel(reviewTotals) && " · estimación parcial"}
            </p>
          )}

          <div className="flex gap-2">
            <Button onClick={() => void save()} disabled={saving || items.length === 0}>
              {saving ? "Guardando…" : "Confirmar"}
            </Button>
            <Button
              variant="ghost"
              disabled={saving}
              onClick={() => {
                setItems([]);
                setPhase("idle");
              }}
            >
              Descartar
            </Button>
          </div>
        </div>
      )}

      {saved && phase === "idle" && (
        <div role="status" className="mt-4 rounded-xl bg-brand/10 px-4 py-3 text-sm text-stone-800">
          <p className="font-medium">Registrado: {saved.meal.name}</p>
          <p>{kcalLabel(saved.totals) ?? "Sin datos nutricionales para estimar kcal"}</p>
          {macrosLine(saved.totals) && <p className="text-stone-600">{macrosLine(saved.totals)}</p>}
          {saved.totals.itemsWithoutMacros > 0 && <p className="text-stone-600">Estimación parcial.</p>}
        </div>
      )}

      {today.length > 0 && (
        <div className="mt-5 border-t border-stone-100 pt-4">
          <p className="mb-2 text-sm font-medium text-stone-900">Registrado hoy</p>
          <ul className="space-y-2">
            {today.map((l) => (
              <li key={l.id} className="flex items-start justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <p className="text-stone-900">
                    {l.meal.name}
                    {kcalLabel(l.totals) && <span className="ml-2 text-stone-600">{kcalLabel(l.totals)}</span>}
                    {l.totals.itemsWithoutMacros > 0 && <span className="ml-2 text-xs text-stone-500">parcial</span>}
                  </p>
                  <p className="text-stone-500">
                    {l.meal.items.map((it) => `${it.text}${it.qty != null ? ` ${it.qty} ${it.unit ?? ""}`.trimEnd() : ""}`).join(", ")}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void remove(l)}
                  aria-label={`Borrar el registro de ${l.meal.name}`}
                  className="rounded-lg p-1.5 text-stone-400 transition hover:bg-red-50 hover:text-red-600"
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

function ReviewItem({
  item,
  onChange,
  onRemove,
}: {
  item: MealItem;
  onChange: (next: MealItem) => void;
  onRemove: () => void;
}) {
  const [swapping, setSwapping] = useState(false);
  const grams = item.qty ?? 100;
  // Borrador de texto: permite vaciar el campo para reescribir sin que el valor salte.
  const [draft, setDraft] = useState(String(grams));
  useEffect(() => setDraft(String(grams)), [grams]);
  return (
    <li className="rounded-xl border border-stone-200 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-stone-900">{item.text}</p>
          {!item.food && <p className="text-xs text-amber-700">sin datos nutricionales</p>}
          {item.macros?.kcal != null && <p className="text-xs text-stone-500">{Math.round(item.macros.kcal)} kcal</p>}
        </div>
        <label className="flex items-center gap-1 text-sm text-stone-600">
          <Input
            type="number"
            min={1}
            max={3000}
            value={draft}
            aria-label={`Gramos de ${item.text}`}
            onChange={(e) => {
              setDraft(e.target.value);
              const g = Math.round(Number(e.target.value));
              if (e.target.value !== "" && g >= 1 && g <= 3000) onChange(withGrams(item, g));
            }}
            onBlur={() => setDraft(String(grams))}
            className="w-20"
          />
          g
        </label>
        <Button variant="ghost" size="sm" onClick={() => setSwapping((s) => !s)}>
          Cambiar
        </Button>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Sacar ${item.text}`}
          className="rounded-lg p-1.5 text-stone-400 transition hover:bg-red-50 hover:text-red-600"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      {swapping && (
        <div className="mt-2">
          <FoodSearch
            label="Buscar otro alimento"
            onPick={(f) => {
              onChange(withFood(f, grams));
              setSwapping(false);
            }}
          />
        </div>
      )}
    </li>
  );
}

/** Buscador del catálogo del portal (`portal/me/foods`), con debounce. */
function FoodSearch({ label, onPick }: { label: string; onPick: (f: FoodDto) => void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<FoodDto[]>([]);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setResults([]);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      api<FoodDto[]>(`portal/me/foods?q=${encodeURIComponent(term)}&limit=8`)
        .then((r) => alive && (setResults(r), setFailed(null)))
        .catch((e) => alive && setFailed(errorMessage(e)));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q]);

  return (
    <div>
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`${label}…`} aria-label={label} maxLength={60} />
      {failed && <p className="mt-1 text-xs text-red-600">{failed}</p>}
      {results.length > 0 && (
        <ul className="mt-1 max-h-48 overflow-y-auto rounded-lg border border-stone-200 bg-surface text-sm">
          {results.map((f) => (
            <li key={`${f.source}:${f.id}`}>
              <button
                type="button"
                onClick={() => {
                  onPick(f);
                  setQ("");
                  setResults([]);
                }}
                className="flex w-full justify-between gap-2 px-3 py-1.5 text-left hover:bg-brand/10"
              >
                <span>{f.name}</span>
                <span className="text-xs text-stone-500">{Math.round(f.per100g.energyKcal)} kcal/100 g</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
