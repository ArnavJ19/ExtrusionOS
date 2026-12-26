import { z } from "zod";

/** Phase 9 §27–28: die engineering passport, fitness, failures, maintenance work orders, condition rules and reliability. */
const uuid = z.string().guid();
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const decimal = (min: number, max: number) => z.coerce.number().min(min).max(max);
const optional = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((value) => (value === "" || value === null ? undefined : value), schema.optional());

export const DIE_PASSPORT_READERS = ["owner", "admin", "factory_manager", "production_manager", "production", "quality", "sales_manager", "sales", "accounts", "viewer", "inventory_manager"] as const;
export const MAINTENANCE_READERS = ["owner", "admin", "factory_manager", "production_manager", "production", "quality", "accounts", "viewer", "inventory_manager"] as const;
export const DIE_ENGINEERS = ["owner", "admin", "factory_manager", "production_manager", "quality"] as const;
export const DIE_RECORDERS = [...DIE_ENGINEERS, "production"] as const;
export const WORK_ORDER_PLANNERS = ["owner", "admin", "factory_manager", "production_manager", "quality"] as const;
export const COST_READERS = ["owner", "admin", "accounts"] as const;
export const MAINTENANCE_COST_READERS = [...COST_READERS, "factory_manager"] as const;

export const APPROVAL_KINDS = ["press", "alloy", "billet"] as const;
export const FAILURE_MODES = ["crack", "bearing_wear", "washout", "mandrel_break", "bridge_failure", "deflection", "pickup_surface", "dimensional_drift", "other"] as const;
export const FAILURE_OUTCOMES = ["corrected", "returned_to_service", "retired"] as const;
export const SOURCE_KINDS = ["manual", "preventive", "usage", "condition", "breakdown", "die_service", "die_failure"] as const;
export const PRIORITIES = ["normal", "high", "critical"] as const;
export const WORK_ORDER_STATES = ["open", "mine", "done", "all"] as const;
export const CONDITION_METRICS = ["die_recovery_drop_points", "die_life_used_percent", "die_open_failures", "machine_breakdowns_90d", "machine_repeat_faults_90d"] as const;

export const APPROVAL_LABEL: Record<(typeof APPROVAL_KINDS)[number], string> = { press: "Press", alloy: "Alloy", billet: "Billet" };
export const FAILURE_LABEL: Record<(typeof FAILURE_MODES)[number], string> = {
  crack: "Crack", bearing_wear: "Bearing wear", washout: "Washout", mandrel_break: "Mandrel break", bridge_failure: "Bridge failure",
  deflection: "Deflection", pickup_surface: "Pick-up / surface", dimensional_drift: "Dimensional drift", other: "Other",
};
export const OUTCOME_LABEL: Record<(typeof FAILURE_OUTCOMES)[number], string> = {
  corrected: "Corrected", returned_to_service: "Returned to service", retired: "Retired",
};
export const SOURCE_LABEL: Record<(typeof SOURCE_KINDS)[number], string> = {
  manual: "Raised by hand", preventive: "Preventive schedule", usage: "Usage plan", condition: "Condition rule", breakdown: "Breakdown",
  die_service: "Die service booking", die_failure: "Die failure",
};
export const METRIC_LABEL: Record<(typeof CONDITION_METRICS)[number], { label: string; unit: string; asset: "die" | "machine" }> = {
  die_recovery_drop_points: { label: "Die recovery drop", unit: "percentage points", asset: "die" },
  die_life_used_percent: { label: "Die rated life used", unit: "%", asset: "die" },
  die_open_failures: { label: "Open die failures", unit: "failures", asset: "die" },
  machine_breakdowns_90d: { label: "Machine breakdowns in 90 days", unit: "breakdowns", asset: "machine" },
  machine_repeat_faults_90d: { label: "Same-category breakdowns in 90 days", unit: "breakdowns", asset: "machine" },
};
export const STATUS_LABEL: Record<string, string> = { open: "Open", assigned: "Assigned", in_progress: "In progress", done: "Done", cancelled: "Cancelled" };
export const CONFIDENCE_LABEL: Record<string, string> = {
  insufficient: "Too few events to rely on", low: "Low confidence (few events)", moderate: "Moderate confidence",
};

export const dieEngineeringCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("passport"), die_id: uuid }).strict(),
  z.object({ command: z.literal("fitness"), die_id: uuid, machine_id: optional(uuid), alloy: optional(z.string().trim().regex(/^[0-9A-Za-z.-]{2,20}$/, "Use the alloy designation, e.g. 6063")),
    billet_diameter_mm: optional(decimal(50, 600)) }).strict(),
  z.object({ command: z.literal("risks") }).strict(),
  z.object({ command: z.literal("reliability"), days: optional(z.coerce.number().int().min(30).max(730)) }).strict(),
  z.object({ command: z.literal("conditions") }).strict(),
  z.object({ command: z.literal("rule.list") }).strict(),
  z.object({ command: z.literal("technicians") }).strict(),
  z.object({ command: z.literal("approval.add"), die_id: uuid, approval_kind: z.enum(APPROVAL_KINDS), machine_id: optional(uuid),
    alloy: optional(z.string().trim().regex(/^[0-9A-Za-z.-]{2,20}$/, "Use the alloy designation, e.g. 6063")), billet_diameter_mm: optional(decimal(50, 600)),
    billet_length_min_mm: optional(decimal(100, 2000)), billet_length_max_mm: optional(decimal(100, 2000)), evidence_trial_id: optional(uuid), note: text(5, 500) }).strict()
    .refine((a) => (a.approval_kind === "press") === Boolean(a.machine_id), "Choose the press only for a press approval")
    .refine((a) => (a.approval_kind === "alloy") === Boolean(a.alloy), "Enter the alloy only for an alloy approval")
    .refine((a) => (a.approval_kind === "billet") === (a.billet_diameter_mm !== undefined), "Enter the billet diameter only for a billet approval")
    .refine((a) => a.billet_length_min_mm === undefined || a.billet_length_max_mm === undefined || a.billet_length_max_mm >= a.billet_length_min_mm,
      "The longest billet must not be shorter than the shortest"),
  z.object({ command: z.literal("approval.revoke"), id: uuid, reason: text(5, 500) }).strict(),
  z.object({ command: z.literal("observation.add"), die_id: uuid, production_job_id: optional(uuid), trial_id: optional(uuid), characteristic: text(2, 80),
    nominal_mm: decimal(0.001, 9999), lower_tolerance_mm: decimal(0, 99), upper_tolerance_mm: decimal(0, 99), observed_mm: decimal(0.001, 9999),
    note: optional(text(3, 500)) }).strict()
    .refine((o) => !(o.production_job_id && o.trial_id), "Link the observation to a job or a trial, not both"),
  z.object({ command: z.literal("failure.record"), die_id: uuid, occurred_at: z.string().datetime({ offset: true }), failure_mode: z.enum(FAILURE_MODES),
    machine_id: optional(uuid), production_job_id: optional(uuid), description: text(8, 1000) }).strict(),
  z.object({ command: z.literal("failure.close"), id: uuid, outcome: z.enum(FAILURE_OUTCOMES), note: text(5, 1000), repair_cost: optional(decimal(0, 100000000)) }).strict(),
  z.object({ command: z.literal("work_order.create"), asset_kind: z.enum(["machine", "die"]), machine_id: optional(uuid), die_id: optional(uuid),
    source_kind: z.enum(SOURCE_KINDS), source_id: optional(uuid), title: text(5, 160), priority: z.enum(PRIORITIES), due_on: optional(isoDate) }).strict()
    .refine((w) => (w.asset_kind === "machine") === Boolean(w.machine_id) && (w.asset_kind === "die") === Boolean(w.die_id), "Choose the machine or the die")
    .refine((w) => (w.source_kind === "manual") === !w.source_id, "A work order raised by hand has no source record; any other source needs one"),
  z.object({ command: z.literal("work_order.assign"), id: uuid, technician_id: uuid, due_on: optional(isoDate) }).strict(),
  z.object({ command: z.literal("work_order.start"), id: uuid }).strict(),
  z.object({ command: z.literal("work_order.part"), id: uuid, spare_part_id: uuid, quantity_required: decimal(0.001, 100000), note: optional(text(3, 300)) }).strict(),
  z.object({ command: z.literal("work_order.issue"), id: uuid, request_id: uuid, spare_part_id: uuid,
    quantity_used: decimal(0.001, 100000).refine(value => Math.abs(value * 1000 - Math.round(value * 1000)) < 1e-6, "Use at most three decimal places"),
    note: text(5, 300) }).strict(),
  z.object({ command: z.literal("work_order.complete"), id: uuid, labour_hours: decimal(0, 1000), external_cost: optional(decimal(0, 100000000)), note: text(5, 1000) }).strict(),
  z.object({ command: z.literal("work_order.cancel"), id: uuid, reason: text(5, 500) }).strict(),
  z.object({ command: z.literal("work_order.get"), id: uuid }).strict(),
  z.object({ command: z.literal("work_order.list"), state: z.enum(WORK_ORDER_STATES).optional(), asset_kind: z.enum(["machine", "die"]).optional(), die_id: optional(uuid),
    page: z.coerce.number().int().min(1).max(1000).optional() }).strict(),
  z.object({ command: z.literal("rule.propose"), metric: z.enum(CONDITION_METRICS), threshold: decimal(0.01, 1000000), rationale: text(8, 500) }).strict(),
  z.object({ command: z.literal("rule.approve"), id: uuid, note: text(5, 500) }).strict(),
  z.object({ command: z.literal("rule.retire"), id: uuid, reason: text(5, 500) }).strict(),
  z.object({ command: z.literal("settings.labour_rate"), labour_rate_per_hour: decimal(0, 100000), reason: text(5, 300) }).strict(),
]);
export type DieEngineeringCommand = z.infer<typeof dieEngineeringCommandSchema>;
export const DIE_ENGINEERING_READS = new Set(["passport", "fitness", "risks", "reliability", "conditions", "rule.list", "technicians", "work_order.get", "work_order.list"]);

const num = z.coerce.number().nullable();
const reason = z.object({ code: z.string(), reason: z.string() });
export const fitnessSchema = z.object({
  die_id: z.string(), die_number: z.string(), fit: z.boolean(), blocking: z.array(reason), advisories: z.array(reason), evaluated_at: z.string(),
  enforced: z.boolean(), policy: z.string(),
});
export type DieFitness = z.infer<typeof fitnessSchema>;

export const passportSchema = z.object({
  identity: z.object({
    id: z.string(), die_number: z.string(), die_code: z.string().nullable(), internal_reference: z.string().nullable(), customer_reference: z.string().nullable(),
    status: z.string().nullable(), die_type: z.string().nullable(), die_class: z.string().nullable(), cavities: num, holes: num, ownership: z.string().nullable(),
    profile: z.object({ id: z.string(), code: z.string().nullable(), name: z.string().nullable() }).nullable(),
    customer: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
    drawing: z.object({ revision: z.string().nullable(), approval_status: z.string().nullable(), url: z.string().nullable() }),
    supplier: z.string().nullable(), manufacturing_date: z.string().nullable(), receipt_date: z.string().nullable(), purchase_date: z.string().nullable(),
    steel_grade: z.string().nullable(), heat_treatment_status: z.string().nullable(), hardness_before_nitriding: num, hardness_after_nitriding: num,
    construction: z.record(z.string(), z.unknown()), legacy_press_compatibility: z.string().nullable(), billet_diameter_required_inch: num, rack_location: z.string().nullable(),
  }),
  approvals: z.array(z.object({ id: z.string(), kind: z.enum(APPROVAL_KINDS), machine_id: z.string().nullable(), machine: z.string().nullable(), alloy: z.string().nullable(),
    billet_diameter_mm: num, billet_length_min_mm: num, billet_length_max_mm: num, trial_id: z.string().nullable(), trial_date: z.string().nullable(),
    trial_result: z.string().nullable(), note: z.string(), approved_by: z.string().nullable(), approved_at: z.string() })),
  trials: z.array(z.record(z.string(), z.unknown())),
  observations: z.object({ total: z.coerce.number(), out_of_tolerance: z.coerce.number(), rows: z.array(z.object({ id: z.string(), characteristic: z.string(),
    nominal_mm: z.coerce.number(), lower_tolerance_mm: z.coerce.number(), upper_tolerance_mm: z.coerce.number(), observed_mm: z.coerce.number(), within_tolerance: z.boolean(),
    job_number: z.string().nullable(), recorded_at: z.string(), recorded_by: z.string().nullable(), note: z.string().nullable() })) }),
  performance: z.object({ pushes: num, runs: num, output_kg: num, rated_life_kg: num, remaining_life_kg: num, life_used_percent: num, kg_since_nitriding: num,
    last_nitriding_date: z.string().nullable(), next_nitriding_due_date: z.string().nullable(), average_recovery_percent: num, recent_recovery_percent: num,
    previous_recovery_percent: num, recovery_trend: z.string().nullable(), average_extrusion_speed: num, basis: z.string(),
    weight: z.record(z.string(), z.unknown()).nullable() }),
  corrections: z.object({ total: z.coerce.number(), rows: z.array(z.record(z.string(), z.unknown())) }),
  nitriding: z.array(z.record(z.string(), z.unknown())),
  failures: z.array(z.object({ id: z.string(), occurred_at: z.string(), failure_mode: z.enum(FAILURE_MODES), description: z.string(), pushes_at_failure: num,
    machine: z.string().nullable(), job_number: z.string().nullable(), closed_at: z.string().nullable(), outcome: z.string().nullable(), close_note: z.string().nullable(),
    repair_cost: num.optional(), recorded_by: z.string().nullable() })),
  work_orders: z.array(z.object({ id: z.string(), work_order_number: z.string(), title: z.string(), status: z.string(), priority: z.string(), source_kind: z.string(),
    due_on: z.string().nullable(), completed_at: z.string().nullable(), technician: z.string().nullable(), open: z.boolean() })),
  cost: z.object({ die_cost: num, development_cost: num, corrections_cost: num, failure_repair_cost: num, maintenance_cost: num, total_cost: num, cost_per_tonne: num,
    amortization: z.object({ status: z.string(), amortized_amount: num.optional(), remaining_amount: num.optional() }), basis: z.string() }).nullable(),
  can_see_cost: z.boolean(),
  connections: z.object({
    planned_jobs: z.array(z.object({ id: z.string(), job_number: z.string().nullable(), status: z.string(), planned_date: z.string().nullable(), machine: z.string().nullable() })),
    open_quotes: z.array(z.object({ id: z.string(), quote_number: z.string().nullable(), status: z.string(), valid_until: z.string().nullable() })),
    open_ncrs: z.array(z.object({ id: z.string(), ncr_number: z.string().nullable(), status: z.string() })),
    fitness: fitnessSchema,
  }),
});
export type DiePassport = z.infer<typeof passportSchema>;

export const risksSchema = z.object({
  jobs: z.array(z.object({ job_id: z.string(), job_number: z.string().nullable(), status: z.string(), planned_date: z.string().nullable(), die_id: z.string(),
    die_number: z.string(), machine: z.string().nullable(), blocking: z.array(reason) })),
  quotes: z.array(z.object({ quote_id: z.string(), quote_number: z.string().nullable(), status: z.string(), die_id: z.string(), die_number: z.string(), blocking: z.array(reason) })),
  enforced: z.boolean(), policy: z.string(),
});

export const reliabilitySchema = z.object({
  days: z.coerce.number(), since: z.string(), can_see_cost: z.boolean(), mtbf_basis: z.string(), trend_basis: z.string(), interval_limitations: z.string(), interval_approval: z.string(),
  machines: z.array(z.object({ machine_id: z.string(), machine: z.string().nullable(), incidents: z.coerce.number(), repaired: z.coerce.number(), mttr_hours: num,
    downtime_hours: num, mtbf_hours: num, confidence: z.string(), maintenance_cost: num })),
  dies: z.array(z.object({ die_id: z.string(), die_number: z.string(), failures: z.coerce.number(), failures_since_new: z.coerce.number(), mttr_hours: num,
    pushes_per_failure: num, confidence: z.string() })),
  recurring: z.object({
    machines: z.array(z.object({ machine_id: z.string(), machine: z.string().nullable(), category: z.string(), occurrences: z.coerce.number(), root_causes: z.array(z.string()).nullable() })),
    dies: z.array(z.object({ die_id: z.string(), die_number: z.string(), failure_mode: z.string(), occurrences: z.coerce.number() })),
  }),
  recovery_trends: z.array(z.object({ die_id: z.string(), die_number: z.string(), recent: z.coerce.number(), previous: z.coerce.number(), change: z.coerce.number(), trend: z.string().nullable() })),
  intervals: z.array(z.object({ die_type: z.string().nullable(), observations: z.coerce.number(), median_kg: num, p25_kg: num, recommended_warn_at_kg: num,
    confidence: z.string(), current_warn_at_kg: num })),
});
export type Reliability = z.infer<typeof reliabilitySchema>;

export const breachSchema = z.object({ rule_id: z.string(), metric: z.enum(CONDITION_METRICS), threshold: z.coerce.number(), asset_kind: z.enum(["machine", "die"]),
  asset_id: z.string(), asset_label: z.string(), observed: z.coerce.number(), evidence: z.string(), rationale: z.string(),
  open_work_order: z.object({ id: z.string(), number: z.string(), status: z.string() }).nullable() });
export const conditionsSchema = z.object({ breaches: z.array(breachSchema) });
export const ruleListSchema = z.array(z.object({ id: z.string(), metric: z.enum(CONDITION_METRICS), threshold: z.coerce.number(), rationale: z.string(),
  status: z.enum(["proposed", "approved", "retired"]), proposed_at: z.string(), proposed_by: z.string().nullable(), proposed_by_id: z.string(),
  approved_at: z.string().nullable(), approved_by: z.string().nullable(), retired_at: z.string().nullable() }));
export const technicianSchema = z.array(z.object({ id: z.string(), name: z.string(), role: z.string() }));

export const workOrderPageSchema = z.object({ total: z.coerce.number(), page: z.coerce.number(), rows: z.array(z.object({ id: z.string(), work_order_number: z.string(),
  title: z.string(), asset_kind: z.enum(["machine", "die"]), asset_label: z.string().nullable(), source_kind: z.enum(SOURCE_KINDS), priority: z.enum(PRIORITIES),
  status: z.string(), technician: z.string().nullable(), due_on: z.string().nullable(), created_at: z.string() })) });
export const workOrderSchema = z.object({
  id: z.string(), work_order_number: z.string(), asset_kind: z.enum(["machine", "die"]), machine_id: z.string().nullable(), die_id: z.string().nullable(),
  asset_label: z.string().nullable(), source_kind: z.enum(SOURCE_KINDS), source_id: z.string().nullable(),
  source: z.object({ label: z.string(), detail: z.string().nullable(), status: z.string().nullable() }).nullable(), title: z.string(), priority: z.enum(PRIORITIES),
  status: z.enum(["open", "assigned", "in_progress", "done", "cancelled"]), technician_id: z.string().nullable(), technician: z.string().nullable(),
  assigned_at: z.string().nullable(), due_on: z.string().nullable(), started_at: z.string().nullable(), completed_at: z.string().nullable(), completed_by: z.string().nullable(),
  labour_hours: num, outcome_note: z.string().nullable(), cancel_reason: z.string().nullable(), created_at: z.string(), created_by: z.string().nullable(), repair_hours: num,
  parts: z.array(z.object({ id: z.string(), spare_part_id: z.string(), part_code: z.string().nullable(), part_name: z.string().nullable(), unit: z.string().nullable(),
    quantity_required: z.coerce.number(), quantity_issued: num.optional(), current_stock: num, shortage: z.coerce.number(), critical: z.boolean().nullable(), note: z.string().nullable() })),
  is_technician: z.boolean().nullable(),
  cost: z.object({ labour_rate_per_hour: num, labour_cost: z.coerce.number(), external_cost: z.coerce.number(), breakdown_spares_cost: num, total: z.coerce.number(),
    labour_rate_set: z.boolean() }).nullable(),
});
export type WorkOrder = z.infer<typeof workOrderSchema>;

/** One-line summary of a fitness result. */
export function fitnessSummary(f: DieFitness) {
  if (!f.fit) return `Not fit to run: ${f.blocking.length} blocking reason${f.blocking.length === 1 ? "" : "s"}.`;
  return f.advisories.length ? `Fit to run, with ${f.advisories.length} advisor${f.advisories.length === 1 ? "y" : "ies"} to review.` : "Fit to run: nothing recorded against it.";
}

/** Which work-order actions a person can take; the database enforces the same rules. */
export function workOrderActions(w: Pick<WorkOrder, "status" | "is_technician">, role: string) {
  const planner = (WORK_ORDER_PLANNERS as readonly string[]).includes(role);
  const hands = planner || Boolean(w.is_technician);
  const open = w.status !== "done" && w.status !== "cancelled";
  return {
    assign: planner && (w.status === "open" || w.status === "assigned"),
    start: hands && w.status === "assigned",
    parts: hands && open,
    complete: hands && w.status === "in_progress",
    cancel: planner && open,
  };
}

export function canIssueWorkOrderSpare(w: Pick<WorkOrder, "source_kind" | "status">, role: string) {
  return w.source_kind === "breakdown" && w.status === "in_progress" && ["owner", "admin", "inventory_manager"].includes(role);
}

/** The proposal the existing two-person die-service-threshold approval receives from an interval recommendation. */
export function thresholdProposal(row: Reliability["intervals"][number], limitations: string) {
  if (row.recommended_warn_at_kg === null || row.confidence === "insufficient") return null;
  return {
    die_type: row.die_type ?? "", basis: "kg_since_service", service_event: "nitriding", warn_at: String(row.recommended_warn_at_kg),
    rationale: `From ${row.observations} recorded nitriding services${row.die_type ? ` of ${row.die_type.replace(/_/g, " ")} dies` : ""}: a quarter were done by ${row.p25_kg} kg, half by ${row.median_kg} kg. ${limitations}`.slice(0, 500),
  };
}

export const kg = (value: number | null | undefined) => value === null || value === undefined ? "—" : `${Math.round(value).toLocaleString("en-IN")} kg`;
export const inr = (value: number | null | undefined) => value === null || value === undefined ? "—"
  : `₹${value.toLocaleString("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: 0 })}`;
