import { z } from "zod";

// Phase 3 §10: preparation deadline = planned press start - preparation duration - risk buffer (migration 20261213600000).
// The database computes every deadline from the live schedule; this module only validates input and response shapes.

export const LEAD_TIME_FIELDS = {
  risk_buffer_hours: { label: "Risk buffer", unit: "hours", max: 168 },
  billet_allocation_hours: { label: "Billet allocation from stock", unit: "hours", max: 168 },
  billet_casting_hours: { label: "Billet casting", unit: "hours", max: 336 },
  billet_homogenization_hours: { label: "Billet homogenisation", unit: "hours", max: 168 },
  billet_purchase_lead_days: { label: "Billet purchase lead time", unit: "days", max: 120 },
  die_correction_hours: { label: "Die correction", unit: "hours", max: 336 }
} as const;
export type LeadTimeKey = keyof typeof LEAD_TIME_FIELDS;

const leadTime = (max: number) => z.number().min(0, "Lead times cannot be negative").max(max, `At most ${max}`).nullable().optional();
export const leadTimesInputSchema = z.object({
  risk_buffer_hours: leadTime(168), billet_allocation_hours: leadTime(168), billet_casting_hours: leadTime(336),
  billet_homogenization_hours: leadTime(168), billet_purchase_lead_days: leadTime(120), die_correction_hours: leadTime(336)
}).strict();

export const preparationCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("deadlines.list") }),
  z.object({ command: z.literal("lead_times.set"), values: leadTimesInputSchema })
]);

const num = z.union([z.number(), z.string()]).nullable().optional().transform(v => (v === null || v === undefined ? null : Number(v)));
const component = z.object({
  status: z.string(), route: z.string(), deadline: z.string().nullable().optional(), hours: num
}).passthrough();
export const deadlineRowSchema = z.object({
  production_job_id: z.string(), job_number: z.string().nullable(), order_id: z.string().nullable(), machine_id: z.string().nullable(),
  queue_rank: z.number(), planned_start_at: z.string(), job_status: z.string(), billet: component, die: component, overall: z.string()
});
export const deadlinesSchema = z.object({
  rows: z.array(deadlineRowSchema),
  lead_times: z.record(z.string(), z.unknown()),
  preheat_soak_hours: num,
  can_edit: z.boolean()
});
export type PreparationDeadlines = z.infer<typeof deadlinesSchema>;
export type DeadlineRow = z.infer<typeof deadlineRowSchema>;

export const STATUS_LABEL: Record<string, string> = {
  late: "Late", due_within_24h: "Due within 24 h", on_track: "On track", lead_time_not_set: "Lead time not set",
  ready: "Ready", not_calculated: "Billets not calculated", no_die: "No die", on_hold: "Job on hold"
};
export const ROUTE_LABEL: Record<string, string> = {
  allocate_from_stock: "Allocate from stock", cast: "Cast and homogenise", purchase: "Purchase", cast_or_purchase: "Cast or purchase",
  preheat: "Preheat", correct_and_preheat: "Correct, then preheat", ready: "Ready", not_calculated: "Not calculated", no_die: "No die"
};
export const statusLabel = (s: string) => STATUS_LABEL[s] ?? s.replace(/_/g, " ");
export const routeLabel = (s: string) => ROUTE_LABEL[s] ?? s.replace(/_/g, " ");
