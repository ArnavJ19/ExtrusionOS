// FS-92: the pure parts of the shared record form: option labels, starting values and stored-row values.
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { lookupOptionContext } from "@/lib/ui/lookup-option";
import type { getModuleConfig } from "../module-config";

export type FormValues = Record<string, any>;
export type LookupOption = { value: string; label: string; profile_id?: string | null; die_status?: string | null;
  production_job_id?: string | null; status?: string | null; output_weight_kg?: number | string | null; received_date?: string | null; [key: string]: any };
export type LookupMap = Record<string, LookupOption[]>;

export type ProductionOrderItem = {
  id: string | null;
  profile_id: string | null;
  die_id: string | null;
  item_description: string | null;
  quantity_pieces: number | null;
  length_per_piece_m: number | null;
  section_weight_kg_per_m?: number | null;
  total_weight_kg: number | null;
  billing_weight_kg: number | null;
  dealer_fulfilled_weight_kg?: number | null;
  manufacturing_weight_kg?: number | null;
  production_pieces?: number | null;
  aluminium_profiles?: { profile_code?: string | null; profile_name?: string | null } | null;
  dies?: { profile_id?: string | null; die_status?: string | null; die_number?: string | null; rack_location?: string | null } | null;
};

export function labelFor(row: Record<string, any>, fields: string[]) {
  if (row.receipt_kind && row.received_date && Number.isFinite(Number(row.output_weight_kg))) {
    const process = String(row.finishing_type ?? "Finishing").replace(/_/g, " ");
    return `${process} · ${row.receipt_kind} · ${String(row.received_date).slice(0, 10)} · ${Number(row.output_weight_kg).toLocaleString("en-IN", {maximumFractionDigits: 3})} kg accepted`;
  }
  return fields.map((field) => row[field]).filter(Boolean).join(" · ") || row.id;
}

export function cleanLookupSearch(value: string) {
  return value.replace(/[%*_,()"']/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

export function toLookupOptions(rows: Record<string, any>[], labelFields: string[]) {
  const seen = new Set<string>();
  return rows.flatMap((row) => {
    if (!row.id || seen.has(row.id)) return [];
    seen.add(row.id);
    return [{ ...row, value: row.id, label: labelFor(row, labelFields), description: lookupOptionContext(row), disabled: row.is_active === false, disabledReason: row.is_active === false ? "Inactive record" : undefined }];
  });
}

export function normalizeRow(row: Record<string, any>, defaults: Record<string, any>) {
  return Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => [key, row[key] ?? (typeof fallback === "boolean" ? false : "")])) as Record<string, any>;
}

export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type InspectionStockBatch = { id: string; profile_id: string; bundle_number: string | null; total_weight_kg: number | string };

export function inspectionStockValues(batch?: InspectionStockBatch) {
  return { profile_stock_batch_id: batch?.id ?? "", production_job_id: "", finishing_job_id: "", profile_id: batch?.profile_id ?? "",
    batch_number: batch?.bundle_number ?? "", quantity_checked_kg: batch?.total_weight_kg ?? 0 };
}

export function initialFormValues(config: ReturnType<typeof getModuleConfig>) {
  const defaults = { ...(config.defaultValues ?? {}) };
  const businessToday = getBusinessDateBoundaries().today;
  for (const field of config.fields ?? []) {
    if (field.type === "date" && defaults[field.name]) defaults[field.name] = businessToday;
  }
  return defaults;
}

