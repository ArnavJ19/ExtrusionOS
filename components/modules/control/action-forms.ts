// Plain data without "use client": server pages read the titles, and the client form reads the fields.
import { CUSTODY_CATEGORIES, type ControlAction } from "@/lib/workflow/operations-control";

type LookupKind = "locations" | "po_lines" | "task_kinds";
export type Field = { key: string; label: string; type?: "text" | "note" | "instant" | "number" | "boolean" | "limits"; lookup?: LookupKind; options?: Record<string, string>;
  step?: string; min?: number; max?: number; optional?: boolean; help?: string };
const alloy: Field = { key: "alloy", label: "Billet alloy", max: 20, help: "As recorded on billet batches, for example 6063." };
const diameter: Field = { key: "diameter_inch", label: "Billet diameter (inches)", type: "number", step: "0.001", min: 0.5, max: 30 };
export const CONTROL_ACTION_FORMS: Record<ControlAction, { title: string; fields: Field[] }> = {
  "facts.refresh": { title: "Refresh job facts from the order line", fields: [] },
  "facts.keep": { title: "Record these differences as deliberate", fields: [] },
  "handoff.resolve": { title: "Confirm the physical position and resolve", fields: [] },
  "policy.set": { title: "Set billet purchasing policy", fields: [alloy, diameter, { key: "lead_days", label: "Supplier lead time (days)", type: "number", step: "1", min: 0, max: 365 },
    { key: "min_order_kg", label: "Minimum order (kg)", type: "number", step: "0.001", min: 0 }, { key: "pack_kg", label: "Pack or lot size (kg)", type: "number", step: "0.001", min: 0.001, optional: true, help: "Leave blank when the supplier has no fixed lot." },
    { key: "safety_stock_kg", label: "Safety stock (kg)", type: "number", step: "0.001", min: 0, help: "Held separately from order demand." }] },
  "supply.link": { title: "Count a purchase line as billet supply", fields: [{ key: "po_line_id", label: "Purchase order line (kg only)", lookup: "po_lines" }, alloy, diameter] },
  "plan.generate": { title: "Generate the billet purchasing plan", fields: [] },
  "plan.review": { title: "Review this purchasing proposal", fields: [{ key: "decision", label: "Decision", options: { accepted: "Accept for purchasing", dismissed: "Dismiss with reason" } }] },
  "wip.observe": { title: "Record where this material is", fields: [{ key: "location_id", label: "Observed location", lookup: "locations" },
    { key: "quantity_kg", label: "Quantity seen (kg)", type: "number", step: "0.001", min: 0.001, optional: true, help: "Leave blank if the material was not weighed." }] },
  "custody.explain": { title: "Explain a vendor custody difference", fields: [{ key: "category", label: "Explanation", options: CUSTODY_CATEGORIES },
    { key: "quantity_kg", label: "Quantity (kg)", type: "number", step: "0.001", min: 0.001 }, { key: "evidence", label: "Evidence (slip, gate pass or claim reference)", type: "note", max: 500 }] },
  "custody.reverse": { title: "Reverse this custody explanation", fields: [] },
  "authority.publish": { title: "Publish approval limits", fields: [{ key: "decision_type", label: "Decision", options: { overdue_dispatch: "Dispatch with overdue payments", low_margin_quote: "Low-margin quotation release" } },
    { key: "limits", label: "Approval limit by role", type: "limits", help: "Blank means no limit beyond the existing exception policy. Owners are never limited." },
    { key: "effective_from", label: "Effective from (IST)", type: "instant" }] },
  "contract.publish": { title: "Publish definition of done", fields: [{ key: "task_kind", label: "Task kind", lookup: "task_kinds" },
    { key: "exclusive_source", label: "One source record may complete only one task of this kind", type: "boolean" }] },
  "rollout.classify": { title: "Set how this change is rolled out", fields: [{ key: "change_class", label: "Rollout", options: { informational: "Informational; no acknowledgement", acknowledgement_required: "Acknowledgement required before bound work starts" } }] },
  "rollout.acknowledge": { title: "Acknowledge this instruction change", fields: [] }
};
