import { z } from "zod";

export const heatRecallRoles = ["owner", "admin", "quality", "factory_manager", "production_manager"];
export const heatRecallConfirmRoles = ["owner", "admin", "quality", "factory_manager"];
export const heatRecallReleaseRoles = ["owner", "admin", "quality", "factory_manager"] as const;
export const reworkProcesses = {
  re_age: "Re-age",
  re_cut: "Re-cut",
  re_finish: "Re-finish",
  other: "Other rework",
} as const;

export const heatRecallSchema = z.object({
  policy: z.string().nullable(),
  latest_test: z.object({ id: z.string().guid(), result: z.string(), reference: z.string().nullable() }).nullable(),
  recall: z.object({
    id: z.string().guid(), chemistry_id: z.string().guid(), verified_invoice_id: z.string().guid(), policy_revision: z.number().int(),
    trace_reference: z.string(), rejection_reason: z.string(), opened_at: z.string(), closed_at: z.string().nullable(),
    root_cause: z.string().nullable(), corrective_action: z.string().nullable(), effectiveness_reference: z.string().nullable(),
  }).nullable(),
  can_release: z.boolean(),
  quality_recall: z.object({ id: z.string().guid(), reason: z.string(), opened_at: z.string() }).nullable().optional(),
  hold_count: z.number().int(),
  holds: z.array(z.object({
    id: z.string().guid(), production_job_id: z.string().guid().nullable(), finishing_job_id: z.string().guid().nullable(), stock_id: z.string().guid().nullable(),
    held_weight_kg: z.number(), disposition: z.enum(["released", "scrapped"]).nullable(), scrap_lot_id: z.string().guid().nullable(),
    rework_process: z.enum(["re_age", "re_cut", "re_finish", "other"]).nullable(), rework_completed_at: z.string().nullable(),
    rework_input_kg: z.number().nullable(), rework_good_kg: z.number().nullable(), rework_rejected_kg: z.number().nullable(),
    rework_loss_kg: z.number().nullable(), rework_cost_inr: z.number().nullable(), label: z.string().nullable(),
  })),
  shipment_count: z.number().int(),
  shipments: z.array(z.object({
    dispatch_id: z.string().guid(), dispatch_number: z.string().nullable(), task_id: z.string().guid(), status: z.string(), invoice_ids: z.array(z.string().guid()),
  })),
});
