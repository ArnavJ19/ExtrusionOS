import { z } from "zod";

export const metalStages = ["extrusion", "finishing", "dispatch"] as const;
export const metalStage = z.enum(metalStages);
export type MetalStage = z.infer<typeof metalStage>;
export const metalReviewRoles: readonly string[] = ["owner", "admin", "factory_manager", "production_manager", "production",
  "inventory_manager", "quality", "accounts", "dispatch_manager", "dispatch", "viewer"];
export const scrapWithdrawalRoles: readonly string[] = ["owner", "admin", "factory_manager", "inventory_manager"];
const kg = z.number().finite().nullable();

export const metalBalanceSchema = z.object({
  total: z.number().int().nonnegative(),
  policy: z.object({ revision: z.number().int(), fixed_kg: z.number(), percent: z.number(), approval_reference: z.string(),
    approved_by: z.string().nullable(), approved_at: z.string() }).nullable(),
  rows: z.array(z.object({ id: z.string().uuid(), label: z.string(), record_date: z.string().date().nullable(), basis_kg: kg,
    accounted_kg: kg, unexplained_kg: kg, tolerance_kg: kg,
    state: z.enum(["evidence_pending", "tolerance_pending", "outside_tolerance", "within_tolerance"]),
    details: z.object({ profile_kg: kg.optional(), press_scrap_kg: kg.optional(), accepted_kg: kg.optional(),
      rejected_kg: kg.optional(), documented_adjustment_kg: kg.optional(), loss_claim_kg: kg.optional(), vendor_custody_kg: kg.optional(),
      packed_metal_kg: kg.optional(), packed_tare_kg: kg.optional(), weighing_id: z.string().uuid().nullable().optional(),
      production_job_id: z.string().uuid().nullable().optional() }) }))
});

const traceSource = z.object({ billet_id: z.string().uuid(), heat_id: z.string().uuid().nullable(), supplier_lot_id: z.string().uuid().nullable(),
  heat_label: z.string().nullable(), issued_kg: kg, consumed: z.boolean(), heat_evidence: z.boolean() });
export const metalTraceSchema = z.object({ id: z.string().uuid(), label: z.string().nullable(), total: z.number().int().nonnegative(),
  rows: z.array(z.object({ bundle_id: z.string().uuid().nullable(), bundle_number: z.string().nullable(), net_weight_kg: kg,
    dispatch_id: z.string().uuid().nullable(), dispatch_number: z.string().nullable(), finishing_job_id: z.string().uuid().nullable(),
    invoice_id: z.string().uuid().nullable(), invoice_line_id: z.string().uuid().nullable(), invoice_number: z.string().nullable(),
    order_id: z.string().uuid().nullable(), section_number: z.string().nullable(), order_item_id: z.string().uuid().nullable(),
    profile_stock_batch_id: z.string().uuid().nullable(), production_job_id: z.string().uuid().nullable(), prepared: z.boolean().nullable(),
    issues: z.array(z.string()), jobs: z.array(z.object({ id: z.string().uuid(), label: z.string().nullable(), status: z.string(),
      trace_state: z.string(), sources: z.array(traceSource) })) })) });
