import { z } from "zod";

// Phase 5 (migration 20261213900000): frozen schedule, manager-approved rescheduling and the capacity forecast.
const uuid = z.string().guid();
const num = z.coerce.number();
export const apsCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("forecast.load"), weeks: z.number().int().min(1).max(12).optional() }).strict(),
  z.object({ command: z.literal("requests.list") }).strict(),
  z.object({ command: z.literal("policy.set"), frozen_horizon_hours: z.number().int().min(1).max(336).nullable() }).strict(),
  z.object({ command: z.literal("request.create"), slot_id: uuid, kind: z.enum(["move", "cancel"]), machine_id: uuid.optional(), planned_start_at: z.iso.datetime({ offset: true }).optional(),
    planned_end_at: z.iso.datetime({ offset: true }).optional(), reason: z.string().trim().min(5).max(500) }).strict()
    .refine(r => r.kind === "cancel" ? !r.planned_start_at && !r.planned_end_at && !r.machine_id : !!r.planned_start_at && !!r.planned_end_at && r.planned_end_at > r.planned_start_at,
      "A move needs a start and a later end; a cancellation has neither"),
  z.object({ command: z.enum(["request.approve", "request.reject"]), id: uuid, note: z.string().trim().min(3).max(500) }).strict(),
  z.object({ command: z.literal("request.withdraw"), id: uuid }).strict()
]);
export type ApsCommand = z.input<typeof apsCommandSchema>;

export const forecastRowSchema = z.object({
  machine_id: uuid, machine_name: z.string(), machine_type: z.string(), press_capacity_ton: num.nullable(), week_start: z.string(), measured: z.boolean(),
  capacity_kg: num, scheduled_kg: num, unsized_slots: z.number(), unscheduled_kg: num, utilisation: num.nullable(), bottleneck: z.boolean()
});
export const forecastSchema = z.object({
  rows: z.array(forecastRowSchema), frozen_horizon_hours: z.number().nullable(), frozen_until: z.string().nullable(),
  frozen_slots: z.array(z.object({ id: uuid, job_number: z.string().nullable(), machine_id: uuid, machine_name: z.string().nullable(), planned_start_at: z.string(),
    planned_end_at: z.string().nullable(), capacity_kg: num.nullable(), pending_request: z.boolean(), held_released: z.boolean().optional() })).default([]),
  can_set_policy: z.boolean(), can_decide: z.boolean()
});
export type Forecast = z.infer<typeof forecastSchema>;

export const requestSchema = z.object({
  id: uuid, slot_id: uuid, kind: z.enum(["move", "cancel"]), status: z.enum(["pending", "approved", "rejected", "stale", "applied_by_manager"]),
  before_state: z.record(z.string(), z.unknown()), proposed: z.record(z.string(), z.unknown()), reason: z.string(),
  requested_by: uuid, requested_by_name: z.string(), requested_at: z.string(), decided_by_name: z.string().nullable(), decided_at: z.string().nullable(),
  decision_note: z.string().nullable(), job_number: z.string().nullable().optional(), machine_name: z.string().nullable().optional()
});
export const requestsSchema = z.object({ rows: z.array(requestSchema), user_id: uuid, can_decide: z.boolean() });
export type ScheduleRequest = z.infer<typeof requestSchema>;

export const MACHINE_TYPE_LABEL: Record<string, string> = {
  extrusion_press: "Extrusion press", aging_oven: "Ageing oven", powder_coating_line: "Powder coating line", anodizing_line: "Anodizing line",
  cutting_machine: "Cutting machine", packing_station: "Packing station", other: "Other resource"
};

/** Load above recorded capacity is over; no threshold below 100 % is assumed. The bottleneck flag comes from the database. */
export function loadBand(utilisation: number | null): "not_measured" | "over" | "within" {
  if (utilisation === null) return "not_measured";
  return utilisation > 1 ? "over" : "within";
}
