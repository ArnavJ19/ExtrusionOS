import { z } from "zod";

export const tracePath = "/quality/trace";
export const qualityInput = "min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950";
export const qualityLink = "font-semibold text-slate-800 underline decoration-orange decoration-2 underline-offset-4 hover:text-orange";
export const traceReaders = ["owner", "admin", "quality", "factory_manager", "production_manager", "inventory_manager", "dispatch_manager", "accounts"];
export const drawingReaders = ["owner", "admin", "quality", "factory_manager", "production_manager", "production"];
export const qualityDeciders = ["owner", "admin", "quality", "factory_manager"];
export const sharedJobPlanners = ["owner", "admin", "factory_manager", "production_manager"];
export const sharedJobWriters = [...sharedJobPlanners, "production"];
export const sharedJobReaders = [...sharedJobWriters, "quality"];
export const custodyReaders = [...traceReaders, "production"];
export const recallReaders = traceReaders.filter(role => role !== "accounts");
export const traceLabels: Record<string, string> = {
  heat: "Heat", billet: "Billet", legacy_lot: "Legacy billet lot", supplier_lot: "Supplier lot",
  charge_lot: "Charge lot", scrap: "Scrap lot", job: "Production job", finishing: "Finishing receipt",
  packaging: "Packaging job", stock: "Stock bundle", transformation: "Bundle transformation", packed: "Packed bundle",
  dispatch: "Dispatch", invoice: "Invoice", order_line: "Order line", drawing: "Drawing", rework: "Rework order",
  treatment: "Heat-treatment batch", return: "Customer return", customer: "Customer", supplier: "Supplier",
};
export const traceKinds = Object.keys(traceLabels).filter(kind => !["drawing", "customer", "supplier"].includes(kind));
export function traceHref(id: string, kind?: string) {
  if (kind === "drawing") return `${tracePath}?${new URLSearchParams({ view: "drawing", id })}`;
  return `${tracePath}?${new URLSearchParams({ q: id, ...(kind ? { kind } : {}) })}`;
}
export function statusLabel(value: string) {
  return value.replaceAll("_", " ").replace(/^./, letter => letter.toUpperCase());
}

const optionalText = z.string().nullable().optional();
const optionalNumber = z.number().nullable().optional();
const record = z.object({
  id: z.string().guid(), kind: z.string(), label: z.string().nullable(), status: optionalText,
});
export const traceRead = z.object({
  matches: record.array(),
  total: z.number().optional(),
  nodes: record.extend({ direction: z.string(), detail: z.record(z.string(), z.unknown()), hold: optionalText }).array().default([]),
  edges: z.object({
    parent_kind: z.string(), parent_id: z.string(), child_kind: z.string(), child_id: z.string(), quantity_kg: optionalNumber,
  }).array().default([]),
  bundle_count: z.number().optional(),
  fully_traced: z.number().optional(),
  quality: z.object({
    id: z.string(), kind: z.string(), outcome: z.string(), inspected_at: optionalText, quantity_kg: optionalNumber,
    readings: z.unknown(),
  }).array().default([]),
});

const recallBase = z.object({
  id: z.string().guid(), source_kind: z.string(), source_id: z.string().guid(), label: optionalText,
  reason: z.string(), opened_at: z.string(), closed_at: optionalText, owner_name: optionalText,
});
export const recallList = z.object({ rows: recallBase.array(), total: z.number() });
export const recallDetail = recallBase.extend({
  closure_note: optionalText,
  affected: record.extend({ detail: z.record(z.string(), z.unknown()) }).array(),
  tasks: z.object({ id: z.string(), title: z.string(), status: z.string(), description: z.string() }).array(),
});

export const custodyRow = z.object({
  id: z.string(), vendor_name: z.string(), document_number: z.string(), sent_on: z.string(),
  returned_on: optionalText, sent_kg: z.number(), good_kg: z.number(), rejected_kg: z.number(), outstanding_kg: z.number(),
  disputed_loss_kg: z.number().optional(), legacy_unposted_adjustment_kg: z.number().optional(),
  age_days: z.number(), change_kg: optionalNumber, recorded_change_kg: optionalNumber, due_on: optionalText,
  color_code: optionalText, shade_name: optionalText, finishing_type: z.string(), status: z.string(),
});
export const custodyRead = z.object({
  total: z.number(), rows: custodyRow.array(),
  policy: z.object({ return_days: z.number(), warning_days: z.number(), evidence: z.string() }).nullable(),
  today: z.string(),
  vendors: z.object({ vendor_name: z.string(), jobs: z.number(), turnaround_days: optionalNumber,
    rejection_percent: optionalNumber, shade_percent: optionalNumber }).array(),
});

export const dataHealth = z.object({
  total: z.number(),
  rows: record.pick({ id: true, kind: true, label: true }).extend({ category: z.string(), reason: z.string() }).array(),
  trend: z.object({ business_date: z.string(), issue_counts: z.record(z.string(), z.number()) }).array(),
});
export const monthlyTrace = z.object({ month: z.string(), shipments: z.number(), average_percent: z.number() }).array();
export const drawingRelease = z.object({ id: z.string().guid(), number: z.string(), revision: z.string(), state: z.string(),
  effective_at: optionalText, approver: optionalText, storage_bucket: optionalText, storage_path: optionalText, sha256: z.string(),
  orders: z.object({ id: z.string(), order_number: z.string() }).array(),
  dies: z.object({ id: z.string(), die_number: z.string() }).array(),
});
export const productionLinePlan = z.object({
  status: z.string(), expected: z.string(), primary: z.string().nullable(), planned_kg: optionalNumber,
  choices: z.object({ id: z.string(), label: z.string() }).array(),
  lines: z.object({ id: z.string(), label: z.string(), planned_kg: z.number(), actual_kg: optionalNumber,
    actual_pieces: optionalNumber, actual_metres: optionalNumber }).array(),
});
export const reworkReport = z.object({
  method: z.string(), cause: z.string(), orders: z.number(), released: z.number(), input_kg: z.number(),
  good_kg: optionalNumber, rejected_kg: optionalNumber, loss_kg: optionalNumber, cost_inr: optionalNumber,
}).array();
export const caseRead = z.object({
  details: z.object({ invoice: z.string(), invoice_id: z.string(), bundle: optionalText, bundle_id: z.string(), task_status: optionalText,
    corrective_task_id: optionalText, recall_id: optionalText, return_id: optionalText, credit_id: optionalText,
    cost_inr: optionalNumber, check_on: optionalText, checked_on: optionalText, effectiveness_note: optionalText }).nullable(),
  eligible: z.object({ id: z.string(), label: optionalText, kg: z.number() }).array(),
  reworks: z.object({ id: z.string(), inspection_id: z.string(), method: z.string(), input_kg: z.number(), good_kg: optionalNumber,
    rejected_kg: optionalNumber, loss_kg: optionalNumber, cost_inr: optionalNumber, worked_at: optionalText,
    resolution_id: optionalText, instructions: z.string(), work_evidence: optionalText }).array(),
});

export const dispatchReport = z.object({
  dispatch: z.string(), date: optionalText, customer: z.string(),
  bundles: z.object({
    bundle: z.string(), weight_kg: optionalNumber, profile: optionalText, held: z.boolean().optional(),
    evidence: z.object({
      complete: z.boolean(),
      heats: z.object({ heat_number: z.string(), alloy: optionalText, temper: optionalText, result: optionalText,
        composition: z.record(z.string(), z.union([z.string(), z.number(), z.null()])).nullable(), tested_at: optionalText }).array(),
      qc: z.object({ inspected_at: optionalText, readings: z.record(z.string(), z.unknown()), revision: z.string(), plan_version: z.string(),
        standard_reference: optionalText, specification_temper: optionalText, surface_class: optionalText,
        characteristics: z.object({ characteristic: z.string(), unit: optionalText, observed: optionalNumber, visual_ok: z.boolean().nullable(),
          lower_limit: optionalNumber, upper_limit: optionalNumber, outcome: z.string() }).array() }).array(),
    }),
  }).array(),
});

export const percentLabel = (value?: number | null) => value == null ? "Awaiting evidence" : `${value}%`;

export function certificateReady(report: z.infer<typeof dispatchReport>) {
  return report.bundles.length > 0 && report.bundles.every(row =>
    !row.held && row.evidence.complete && row.evidence.heats.every(heat => heat.result === "pass") &&
    row.evidence.qc.some(q => q.standard_reference && q.characteristics.length > 0 && q.characteristics.every(item => item.outcome === "pass")));
}
