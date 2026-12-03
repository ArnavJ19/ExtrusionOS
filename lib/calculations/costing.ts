// FS-12 / FS-74 / FS-133: the arithmetic the costing and MIS screens show beside the database figures. The database
// (private.fs12_job_costs, private.kpi_values) computes every stored number; these helpers only derive ratios for
// display, in one place, with the shared half-up rounding. Unknown inputs stay unknown: nothing becomes zero.
import { roundMoney, roundPercent, roundWeight } from "./pcda/rounding.ts";

export type Maybe = number | string | null | undefined;

/** A finite number, or null for blank, missing or non-numeric input. */
export function known(value: Maybe): number | null {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Amount per kg (2 decimals); null without a positive kg. */
export function perKg(amount: Maybe, kg: Maybe): number | null {
  const a = known(amount), k = known(kg);
  return a === null || k === null || k <= 0 ? null : roundMoney(a / k);
}

/** Amount per tonne of kg (2 decimals). */
export function perTonne(amount: Maybe, kg: Maybe): number | null {
  const a = known(amount), k = known(kg);
  return a === null || k === null || k <= 0 ? null : roundMoney(a / (k / 1000));
}

/** kg as tonnes (3 decimals). */
export function tonnes(kg: Maybe): number | null {
  const k = known(kg);
  return k === null ? null : roundWeight(k / 1000);
}

/** Margin = revenue - cost; null unless both are known. */
export function margin(revenue: Maybe, cost: Maybe): number | null {
  const r = known(revenue), c = known(cost);
  return r === null || c === null ? null : roundMoney(r - c);
}

/** Margin % of revenue (2 decimals); null without positive revenue. */
export function marginPercent(revenue: Maybe, cost: Maybe): number | null {
  const r = known(revenue), c = known(cost);
  return r === null || c === null || r <= 0 ? null : roundPercent((r - c) * 100 / r);
}

/** a as a % of b (2 decimals); null without a positive b. */
export function ratioPercent(a: Maybe, b: Maybe): number | null {
  const x = known(a), y = known(b);
  return x === null || y === null || y <= 0 ? null : roundPercent(x * 100 / y);
}

/** Change of actual against a reference, in % of the reference (budget or last year). */
export function changePercent(actual: Maybe, reference: Maybe): number | null {
  const a = known(actual), b = known(reference);
  return a === null || b === null || b === 0 ? null : roundPercent((a - b) * 100 / Math.abs(b));
}

/** a - b rounded to 2 decimals; null unless both are known. */
export function difference(a: Maybe, b: Maybe): number | null {
  const x = known(a), y = known(b);
  return x === null || y === null ? null : roundMoney(x - y);
}

/** Measures where a lower actual is the better result. */
export const LOWER_IS_BETTER = new Set(["conversion_cost_per_tonne", "process_scrap_percent", "dso_days", "receivables_overdue", "qc_rejected_kg", "cost_per_kg"]);

/** "better", "worse" or "level" for an actual against a reference; null when either is unknown. */
export function direction(measure: string, actual: Maybe, reference: Maybe): "better" | "worse" | "level" | null {
  const a = known(actual), b = known(reference);
  if (a === null || b === null) return null;
  if (Math.abs(a - b) < 1e-9) return "level";
  const up = a > b;
  return (LOWER_IS_BETTER.has(measure) ? !up : up) ? "better" : "worse";
}

/** The budget measures (public.budget_targets.metric) and the KPI each is compared with in the MIS pack. */
export const BUDGET_MEASURES = {
  production_tonnes: { label: "Production (t)", kpi: "production_completed_kg", unit: "t" },
  recovery_percent: { label: "Recovery %", kpi: "recovery", unit: "%" },
  conversion_cost_per_tonne: { label: "Conversion cost (INR/t)", kpi: "conversion_cost_per_tonne", unit: "INR/t" },
  sales_value: { label: "Net invoicing (INR)", kpi: "invoiced_value", unit: "INR" },
  collections: { label: "Collections (INR)", kpi: "collections", unit: "INR" }
} as const;
export type BudgetMeasure = keyof typeof BUDGET_MEASURES;
export const BUDGET_METRICS = Object.keys(BUDGET_MEASURES) as BudgetMeasure[];

type KpiLike = { value?: Maybe; status?: string } | null | undefined;

/** The actual for a budget measure from a kpi_values result: production in tonnes, the rest as measured; null if not measured. */
export function budgetActual(measure: BudgetMeasure, kpis: Record<string, KpiLike> | null | undefined): number | null {
  const item = kpis?.[BUDGET_MEASURES[measure].kpi];
  if (!item || (item.status && item.status !== "measured")) return null;
  return measure === "production_tonnes" ? tonnes(item.value) : known(item.value);
}

/** Sum of the receivables ageing buckets (matches the stored total when the pack is consistent). */
export function ageingTotal(buckets: Record<string, Maybe> | null | undefined): number | null {
  if (!buckets) return null;
  const parts = ["current", "d1_30", "d31_60", "d61_90", "d90_plus"].map(k => known(buckets[k]));
  return parts.some(p => p === null) ? null : roundMoney(parts.reduce<number>((t, p) => t + (p as number), 0));
}
