// FS-74: the monthly MIS pack as sections of rows, built from the stored, immutable pack (public.mis_packs.data, made by
// private.fs74_pack_data from private.kpi_values). The screen and the PDF both print these rows, so they cannot differ.
// No figure is computed from raw records here: only ratios of stored figures, through lib/calculations/costing.
import { formatMoney } from "../utils/format.ts";
import { BUDGET_MEASURES, changePercent, direction, known, marginPercent, ratioPercent, tonnes, type BudgetMeasure } from "../calculations/costing.ts";

export type KpiItem = { value?: number | string | null; status?: string; note?: string | null; numerator?: number | string | null; denominator?: number | string | null };
export type MisPackData = {
  month: string; from: string; to: string; last_year?: { from: string; to: string };
  company?: { name?: string };
  kpis: Record<string, KpiItem>; kpis_last_year?: Record<string, KpiItem>; budget?: Partial<Record<BudgetMeasure, number | string>>;
  production?: { completed_t?: number | string; planned_t?: number | string; completed_t_ly?: number | string };
  metal?: { input_kg?: number | string | null; good_kg?: number | string | null; qc_rejected_kg?: number | string | null; process_scrap_kg?: number | string | null; unaccounted_kg?: number | string | null; status?: string; note?: string | null };
  cost?: { jobs?: number; complete_jobs?: number; good_kg?: number | string | null; complete_cost?: number | string | null; cost_per_kg?: number | string | null; revenue?: number | string | null; margin?: number | string | null };
  receivables?: Record<string, number | string | null> & { as_of?: string };
  order_book?: { open_t?: number | string | null; as_of?: string };
  stock?: { as_of?: string; billet_free_kg?: number | string | null; billet_days?: number | string | null; finished_kg?: number | string | null; held_kg?: number | string | null };
  exceptions?: { key: string; label: string; count: number; kg?: number | string; href?: string }[];
  definitions?: string; generated_at?: string;
};

export type MisUnit = "t" | "kg" | "%" | "INR" | "INR/t" | "INR/kg" | "days" | "count";
export type MisRow = {
  key: string; label: string; unit: MisUnit; measure: string;
  actual: number | null; actualText?: string;
  budget?: number | null; lastYear?: number | null;
  vsBudget?: number | null; vsLastYear?: number | null; trend?: "better" | "worse" | "level" | null;
  note?: string | null;
};
export type MisSection = { key: string; title: string; note?: string; rows: MisRow[] };

const STATUS_TEXT: Record<string, string> = { not_measurable: "Not measurable yet", not_captured: "Not captured" };

function kpiValue(item: KpiItem | undefined, unit: MisUnit): number | null {
  if (!item || (item.status && item.status !== "measured")) return null;
  return unit === "t" ? tonnes(item.value) : known(item.value);
}

function row(pack: MisPackData, key: string, label: string, unit: MisUnit, opts: { budget?: BudgetMeasure; lastYear?: boolean; note?: string } = {}): MisRow {
  const item = pack.kpis?.[key];
  const actual = kpiValue(item, unit);
  const lastYear = opts.lastYear === false ? undefined : kpiValue(pack.kpis_last_year?.[key], unit);
  const budget = opts.budget ? known(pack.budget?.[opts.budget]) : undefined;
  const reference = budget ?? lastYear ?? null;
  return {
    key, label, unit, measure: key, actual,
    actualText: actual === null ? (STATUS_TEXT[item?.status ?? ""] ?? "Not captured") : undefined,
    budget, lastYear,
    vsBudget: budget === undefined ? undefined : changePercent(actual, budget),
    vsLastYear: lastYear === undefined ? undefined : changePercent(actual, lastYear),
    trend: direction(key, actual, reference),
    note: opts.note ?? (actual === null ? item?.note ?? null : null)
  };
}

const fixed = (key: string, label: string, unit: MisUnit, value: unknown, note?: string | null): MisRow => {
  const actual = known(value as number | string | null | undefined);
  return { key, label, unit, measure: key, actual, actualText: actual === null ? "Not captured" : undefined, note: note ?? null };
};

/** The pack's sections in print order. */
export function misSections(pack: MisPackData): MisSection[] {
  const k = pack.kpis ?? {};
  const attainment = ratioPercent(kpiValue(k.production_completed_kg, "kg"), kpiValue(k.production_planned_kg, "kg"));
  const revenue = known(pack.cost?.revenue), costedMargin = known(pack.cost?.margin);
  const r = pack.receivables ?? {};
  const cost = pack.cost ?? {};
  return [
    { key: "production", title: "Production", rows: [
      row(pack, "production_completed_kg", "Completed (t)", "t", { budget: "production_tonnes" }),
      row(pack, "production_planned_kg", "Planned (t)", "t"),
      fixed("attainment", "Attainment (completed / planned)", "%", attainment)
    ] },
    { key: "yield", title: "Yield and scrap", rows: [
      row(pack, "recovery", "Recovery %", "%", { budget: "recovery_percent" }),
      row(pack, "process_scrap_percent", "Process scrap %", "%"),
      row(pack, "scrap_kg", "Scrap posted (kg)", "kg"),
      row(pack, "qc_rejected_kg", "QC-rejected (kg)", "kg")
    ] },
    { key: "oee", title: "OEE", note: "Availability and performance need press run/stop capture and approved ideal rates; they are stated, not estimated.", rows: [
      row(pack, "oee_quality", "Quality %", "%"), row(pack, "oee_availability", "Availability %", "%", { lastYear: false }),
      row(pack, "oee_performance", "Performance %", "%", { lastYear: false }), row(pack, "oee", "OEE %", "%", { lastYear: false })
    ] },
    { key: "cost", title: "Cost (management costing)", note: "From private.fs12_job_costs: only jobs whose every cost line is known.", rows: [
      row(pack, "conversion_cost_per_tonne", "Conversion cost (INR/t)", "INR/t", { budget: "conversion_cost_per_tonne" }),
      fixed("cost_per_kg", "Actual cost per good kg", "INR/kg", cost.cost_per_kg),
      fixed("jobs_costed", "Jobs fully costed", "count", cost.complete_jobs, cost.jobs === undefined ? null : `of ${cost.jobs} completed`),
      fixed("costed_margin", "Margin % on costed, invoiced jobs", "%", marginPercent(revenue, revenue === null || costedMargin === null ? null : revenue - costedMargin))
    ] },
    { key: "sales", title: "Sales and order book", rows: [
      row(pack, "invoiced_value", "Net invoicing (INR)", "INR", { budget: "sales_value" }),
      row(pack, "order_intake", "Order intake (INR)", "INR"),
      row(pack, "quote_win_rate", "Quote win rate %", "%"),
      fixed("order_book", "Open order book (t), at generation", "t", pack.order_book?.open_t)
    ] },
    { key: "delivery", title: "Delivery", rows: [
      row(pack, "otif", "OTIF %", "%"), row(pack, "on_time_dispatch", "On-time dispatch %", "%"), row(pack, "shipped_kg", "Shipped (t)", "t")
    ] },
    { key: "cash", title: "Cash and receivables", rows: [
      row(pack, "collections", "Collections (INR)", "INR", { budget: "collections" }),
      row(pack, "receivables_outstanding", "Receivables outstanding (INR), now", "INR", { lastYear: false }),
      row(pack, "dso_days", "DSO (days)", "days"),
      fixed("ageing_current", `Not yet due at ${r.as_of ?? "month end"}`, "INR", r.current), fixed("ageing_1_30", "1-30 days overdue", "INR", r.d1_30),
      fixed("ageing_31_60", "31-60 days overdue", "INR", r.d31_60), fixed("ageing_61_90", "61-90 days overdue", "INR", r.d61_90), fixed("ageing_90", "Over 90 days overdue", "INR", r.d90_plus)
    ] },
    { key: "stock", title: "Stock (at generation)", rows: [
      fixed("billet_free", "Free billet (kg)", "kg", pack.stock?.billet_free_kg), fixed("billet_days", "Billet cover (days)", "days", pack.stock?.billet_days),
      fixed("finished", "Finished stock available (kg)", "kg", pack.stock?.finished_kg), fixed("held", "Finished stock on quality hold (kg)", "kg", pack.stock?.held_kg)
    ] },
    { key: "metal", title: "Metal reconciliation (press)", note: pack.metal?.status === "measured" ? "Billet input = good output + QC-rejected + process scrap + unaccounted." : pack.metal?.note ?? undefined, rows: [
      fixed("metal_input", "Billet input (kg)", "kg", pack.metal?.input_kg), fixed("metal_good", "Good output (kg)", "kg", pack.metal?.good_kg),
      fixed("metal_rejected", "QC-rejected (kg)", "kg", pack.metal?.qc_rejected_kg), fixed("metal_scrap", "Process scrap (kg)", "kg", pack.metal?.process_scrap_kg),
      fixed("metal_unaccounted", "Unaccounted (kg)", "kg", pack.metal?.unaccounted_kg)
    ] }
  ];
}

/** One printed value: "Not captured" and "Not measurable yet" stay words. */
export function misValue(value: number | null | undefined, unit: MisUnit, fallback = "—"): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return fallback;
  const n = (d: number) => value.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
  switch (unit) {
    case "t": return `${n(3)} t`;
    case "kg": return `${n(1)} kg`;
    case "%": return `${n(2)}%`;
    case "INR": return formatMoney(value, { currency: "INR", decimals: 0 });
    case "INR/t": return `${formatMoney(value, { currency: "INR", decimals: 0 })}/t`;
    case "INR/kg": return `INR ${n(2)}/kg`;
    case "days": return `${n(1)} days`;
    default: return value.toLocaleString("en-IN");
  }
}

export function misChange(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${value.toLocaleString("en-IN", { maximumFractionDigits: 1 })}%`;
}

export const MIS_MEASURES = BUDGET_MEASURES;

export function monthLabel(month: string) {
  return new Date(`${month.length === 7 ? `${month}-01` : month}T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
}
