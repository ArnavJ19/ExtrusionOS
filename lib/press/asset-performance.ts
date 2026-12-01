import { z } from "zod";
import { PM_ASSETS } from "./press-floor";

const uuid = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const note = (min: number, max: number) => z.string().trim().min(min).max(max);
const numeric = (min: number, max: number) => z.number().finite().min(min).max(max);
const station = { session_id: uuid };
const job = { job_id: uuid };

export const STOP_REASONS = {
  die_change: "Die change", die_trial: "Die trial", no_billet: "No billet", no_order: "No order",
  power: "Power", waiting_stretcher: "Waiting for stretcher", waiting_qc: "Waiting for QC", no_operator: "No operator",
  mechanical: "Mechanical breakdown", electrical: "Electrical breakdown", hydraulic: "Hydraulic breakdown", other: "Other",
} as const;
export const ASSET_STAGES = {
  press: "Press", melting: "Melting", homogenising: "Homogenising", ageing: "Ageing", compressed_air: "Compressed air",
} as const;
export const PRESS_ASSET_ROLES = ["owner", "admin", "factory_manager", "production_manager", "production"] as const;
export const ASSET_MANAGERS: readonly string[] = PRESS_ASSET_ROLES.slice(0, 4);
export const HARDNESS_ROLES: readonly string[] = ["owner", "admin", "factory_manager", "quality"];
const otherReasons: Record<string, string> = {
  planned_maintenance: "Planned maintenance", running: "Running", unclassified: "Unclassified", breakdown_unspecified: "Breakdown", unspecified: "Unspecified breakdown",
};

export function pressReasonLabel(reason: string) {
  return STOP_REASONS[reason.replace(/^breakdown_/, "") as keyof typeof STOP_REASONS]
    ?? otherReasons[reason]
    ?? reason;
}

export const pushMeasureFields = [
  ["billet_length_mm", "Billet length (mm)"], ["breakthrough_bar", "Breakthrough pressure (bar)"],
  ["ram_speed_mm_s", "Ram speed (mm/s)"], ["runout_length_m", "Runout length (m)"], ["butt_kg", "Butt weight (kg)"],
  ["gross_kg", "Total output (kg)"], ["good_kg", "Good output (kg)"],
] as const;

export const pressExecutionCommands = {
  station: z.object({ ...station, job_id: uuid.optional() }).strict(),
  evidence: z.object(job).strict(),
  shifts: z.object({ day, machine_id: uuid.optional() }).strict(),
  stop: z.object({
    ...station, id: uuid, job_id: uuid.optional(),
    reason: z.enum(Object.keys(STOP_REASONS) as [keyof typeof STOP_REASONS, ...(keyof typeof STOP_REASONS)[]]),
    note: note(3, 300).optional(),
  }).strict(),
  resume: z.object({ ...station, stop_id: uuid }).strict(),
  measure: z.object({
    ...station, push_id: uuid, billet_length_mm: numeric(0.01, 10000).optional(),
    breakthrough_bar: numeric(0.01, 10000).optional(), ram_speed_mm_s: numeric(0.001, 10000).optional(),
    runout_length_m: numeric(0.001, 100000).optional(), butt_kg: numeric(0, 100000).optional(),
    gross_kg: numeric(0.001, 100000).optional(), good_kg: numeric(0, 100000).optional(),
  }).strict(),
};

export const assetPerformanceCommands = {
  machine: z.object({ machine_id: uuid }).strict(),
  heat: z.object({ heat_id: uuid }).strict(),
  stages: z.object(job).strict(),
  "stage.save": z.object({
    ...job, id: uuid, stage: z.enum(["stretching", "cutting"]), good_kg: numeric(0, 100000000), reference: note(3, 120),
  }).strict(),
  "hardness.save": z.object({
    ...job, id: uuid, input_id: uuid, hardness_webster: numeric(0, 20), reference: note(3, 120),
  }).strict(),
  "pm.save": z.object({
    id: uuid, machine_id: uuid, asset_kind: z.enum(Object.keys(PM_ASSETS) as [keyof typeof PM_ASSETS, ...(keyof typeof PM_ASSETS)[]]),
    asset_label: note(2, 80).optional(), task: note(3, 120), basis: z.enum(["calendar_days", "running_hours", "pushes"]),
    interval_value: numeric(0.01, 1000000), window_hours: numeric(0.25, 72).optional(), safety_critical: z.boolean(),
    checklist: z.array(note(3, 120)).min(1).max(12),
  }).strict(),
  "pm.complete": z.object({ id: uuid, plan_id: uuid, note: note(3, 300), confirmed: z.array(note(3, 120)).max(12) }).strict(),
  energy: z.object({ day }).strict(),
  "energy.save": z.object({
    id: uuid, machine_id: uuid, day, shift_name: note(1, 40).optional(),
    stage: z.enum(Object.keys(ASSET_STAGES) as [keyof typeof ASSET_STAGES, ...(keyof typeof ASSET_STAGES)[]]),
    energy_type: z.enum(["electricity", "natural_gas"]), opening: numeric(0, 999999999), closing: numeric(0, 999999999),
    throughput_kg: numeric(0, 100000000).optional(), throughput_reference: note(3, 160).optional(),
    factor: numeric(0.000001, 10).optional(), factor_source: note(5, 200).optional(), gas_ncv_mj_sm3: numeric(0.01, 100).optional(),
  }).strict(),
};

export type PushEvidence = {
  id: string; seq: number; event_at: string; billet_code: string | null; measured: boolean;
} & Record<(typeof pushMeasureFields)[number][0], number | null>;

export type StationEvidence = {
  stop: { id: string; reason: string; starts_at: string } | null;
  breakdown: { id: string; issue: string; category: string; job_id: string | null } | null;
  service_lock: boolean; billet_length_mm: number | null; measured_good_kg: number | null;
  recent: PushEvidence[];
};

export type PressPeriod = {
  planned_minutes: number; running_minutes: number; unclassified_minutes: number; missing_standard_minutes: number;
  gross_kg: number | null; good_kg: number | null; pushes: number; weighed_pushes: number; conflicting_pushes: number;
  availability: number | null; performance: number | null; quality: number | null; oee: number | null;
  reasons: Record<string, number>;
};
export type PressShift = PressPeriod & { machine_id: string; machine: string; shift_name: string; starts_at: string; ends_at: string };

export type AssetEnergyRow = {
  id: string; machine: string; reading_day: string; shift_name: string | null;
  stage: keyof typeof ASSET_STAGES; energy_type: "electricity" | "natural_gas"; unit: string;
  consumption: number; throughput_kg: number | null; throughput_source: string | null;
  units_per_tonne: number | null; estimated_kg_co2_per_tonne: number | null; factor_source: string | null;
};

export function optionalReading(data: FormData, field: string) {
  const value = data.get(field);
  return typeof value === "string" && value.trim() ? Number(value) : undefined;
}

export function formatRatio(value: number | null, unit: string) {
  return value == null ? "Pending" : `${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}${unit}`;
}
