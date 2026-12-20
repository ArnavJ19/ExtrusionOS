// Phase 18 (§53): the shape of public.kpi_command values, and the one formatting of a KPI figure used by the
// dictionary pages and the CSV export, so a figure reads the same on screen and in a file.
import { z } from "zod";
import { KPI_DICTIONARY, KPI_STATUSES, KPI_STATUS_LABELS, type KpiEntry, type KpiStatus } from "./dictionary.ts";

const n = z.union([z.number(), z.string()]).nullable().optional().transform((v) => (v === null || v === undefined || v === "" ? null : Number(v)))
  .refine((v) => v === null || Number.isFinite(v));
export const kpiItemSchema = z.looseObject({
  value: n, numerator: n, denominator: n, coverage: n,
  status: z.enum(KPI_STATUSES), note: z.string().nullable().optional(),
  unit: z.string(), version: z.string(), engine: z.string(), department: z.string(),
  buckets: z.record(z.string(), n).optional(),
});
export type KpiItem = z.infer<typeof kpiItemSchema>;
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const kpiValuesSchema = z.object({ from: dateSchema, to: dateSchema, generated_at: z.string(), items: z.record(z.string(), kpiItemSchema) });
export type KpiValues = z.infer<typeof kpiValuesSchema>;
export const kpiPeriodSchema = z.object({ from: dateSchema, to: dateSchema }).refine((p) => p.from <= p.to, "The period must end on or after its start.");

const groupFormat = (digits: number) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
/** A measured KPI figure with its unit; anything not measured shows its status, never a number. */
export function formatKpi(item: Pick<KpiItem, "value" | "status"> | undefined, unit: string): string {
  if (!item) return "Not computed here";
  if (item.status !== "measured" || item.value === null) return KPI_STATUS_LABELS[item.status as KpiStatus] ?? "Not captured";
  const digits = unit === "count" ? 2 : unit === "INR" ? 0 : unit === "kWh/kg" ? 3 : 2;
  const text = groupFormat(digits).format(item.value);
  if (unit === "INR") return `INR ${text}`;
  if (unit === "%") return `${text} %`;
  if (unit === "count") return text;
  return `${text} ${unit}`;
}

export function statusTone(status: KpiStatus | undefined): "good" | "warn" | "muted" | "bad" {
  if (status === "measured") return "good";
  if (status === "insufficient_coverage") return "warn";
  if (status === "unavailable") return "bad";
  return "muted";
}

const cell = (value: unknown) => {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[\s]*[=+@\-]/.test(text) && typeof value === "string") text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
};
/** The dictionary with this period's values, as CSV: every §53 field beside the figure, its status and coverage. */
export function kpiDictionaryCsv(values: KpiValues | null, entries: readonly KpiEntry[] = KPI_DICTIONARY): string {
  const header = ["Key", "KPI", "Department", "Value", "Unit", "Status", "Coverage %", "Numerator", "Denominator", "Note", "Definition", "Formula",
    "Source records", "Inclusion", "Exclusion", "Time basis", "Business owner", "Required evidence", "Missing data", "Calculation version", "Computed by", "Period from", "Period to"];
  const rows = entries.map((e) => {
    const item = values?.items[e.key];
    return [e.key, e.label, e.department, item?.status === "measured" ? item.value : null, e.unit, item ? item.status : e.engine === "workspace" ? "see KPI workspace" : e.engine === "record" ? "per record" : "not readable",
      item?.coverage ?? null, item?.numerator ?? null, item?.denominator ?? null, item?.note ?? null, e.definition, e.formula, e.sources.join("; "), e.inclusion, e.exclusion,
      e.timeBasis, e.owner, e.evidence, e.missingData, e.version, e.engine, values?.from ?? null, values?.to ?? null];
  });
  return [header, ...rows].map((row) => row.map(cell).join(",")).join("\r\n");
}
