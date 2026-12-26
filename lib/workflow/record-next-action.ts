import { can } from "../auth/permissions.ts";
import { hasRouteAccess } from "../auth/route-permissions.ts";
import type { UserRole } from "../../types/app.ts";

export type NextActionRecord = {
  kind: "quote" | "order" | "production" | "dispatch" | "invoice" | "quality" | "packaging" |
    "customer" | "die" | "profile" | "machine" | "vendor" | "inventory_item" |
    "heat" | "finishing" | "ncr" | "containment" | "complaint";
  id: string;
  status: string;
  updatedAt?: string | null;
  linkedOrderId?: string | null;
  completeCosting?: boolean;
};
export type NextRecordAction = {
  label: string;
  href?: string;
  reason: string;
  source?: { kind: NextActionRecord["kind"]; id: string; status: string; version: string | null };
  readiness?: "review_required" | "record_review" | "restricted";
};
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const orderPlanningStages = ["order_confirmed", "die_ready", "billet_ready"];
const orderProductionStages = ["billet_heating", "extrusion_planned", "extruded", "stretching", "cutting", "aging", "surface_treatment", "finishing"];

export function nextRecordAction(role: UserRole, record: NextActionRecord, dealerId?: string | null): NextRecordAction | null {
  const action = deriveNextRecordAction(role, record, dealerId);
  if (!action) return null;
  if (action.href && !hasRouteAccess(action.href.split(/[?#]/)[0], role)) return null;
  return { ...action, source: { kind: record.kind, id: record.id, status: record.status, version: record.updatedAt ?? null },
    readiness: action.readiness ?? (action.href ? "review_required" : "restricted") };
}

function deriveNextRecordAction(role: UserRole, record: NextActionRecord, dealerId?: string | null): NextRecordAction | null {
  if (dealerId || role.startsWith("dealer") || !idPattern.test(record.id)) return null;
  const id = encodeURIComponent(record.id);
  if (record.kind === "quote") {
    if (!can(role, "read", "quotes")) return null;
    if (record.linkedOrderId && idPattern.test(record.linkedOrderId) && can(role, "read", "orders")) return { label: "Continue with the linked order", href: `/orders/${record.linkedOrderId}`, reason: "This quotation already has an order. Repeated conversion opens that order." };
    if (record.status === "customer_approved" && can(role, "create", "orders")) return { label: "Review accepted revision and create order", href: `/quotes/${id}/review`, reason: "Conversion rechecks the exact revision, saved totals and drawing approvals under a database lock." };
    if (["draft", "internal_review"].includes(record.status) && ["owner", "admin"].includes(role)) return { label: record.completeCosting === false ? "Complete quotation costing" : "Review quotation before issuing", href: record.completeCosting === false ? `/quotes/${id}/edit` : `/quotes/${id}/review`, reason: "Every line needs complete costing before the quotation can be issued." };
    if (can(role, "update", "quotes") && ["approved_for_sending", "sent"].includes(record.status)) return { label: "Record the next customer decision", href: `/quotes/${id}#quote-workflow`, reason: "Use the permitted status transitions below. Acceptance is required before order creation." };
    return { label: "Quotation workflow", reason: record.status === "converted_to_order" ? "The quotation was converted. Open its linked order from the recorded order list." : "A commercial employee must prepare and obtain acceptance of the current revision." };
  }
  if (record.kind === "order") {
    if (!can(role, "read", "orders")) return null;
    if (["cancelled", "delivered", "closed"].includes(record.status)) return { label: "Review completed or cancelled work", reason: "New dispatch preparation is unavailable for this order state. Existing shipments and corrections retain their own history." };
    // The stage decides which department acts next; a dispatch form is only offered once material is being packed or shipped.
    if (["packing", "dispatched"].includes(record.status) && can(role, "create", "dispatches")) return { label: "Review available material for dispatch", href: `/dispatches/new?order_id=${id}`, reason: "The order is preselected. Packing, source eligibility and remaining quantities are checked before posting." };
    if (orderPlanningStages.includes(record.status) && can(role, "create", "production")) return { label: "Plan production for this order", href: `/production/new?order_id=${id}`, reason: "The order is preselected. The order line, die, billets and press are rechecked when the job is saved." };
    if (record.status === "payment_pending" && can(role, "read", "financials")) return { label: "Review billing and receipts", href: `/orders/${id}#order-progress`, reason: "Material has been delivered. Invoices, receipts and credits determine the remaining balance." };
    return { label: orderProductionStages.includes(record.status) ? "Review production progress" : "Review production and delivery evidence", href: `/orders/${id}#order-progress`, reason: "Department prerequisites, quality holds and the confirmed transaction history determine the next operation." };
  }
  if (record.kind === "production") {
    if (!can(role, "read", "production")) return null;
    if (["completed", "cancelled"].includes(record.status)) return { label: "Review production outcome", reason: "This job is final. Corrections must follow the recorded production correction workflow." };
    return { label: record.status === "on_hold" ? "Review hold and resume conditions" : "Review start and completion conditions", href: `/production/${id}#production-readiness`, reason: "Current die, billet, machine, competency and customer requirements are rechecked by the transition." };
  }
  if (record.kind === "dispatch") {
    if (!can(role, "read", "dispatches")) return null;
    return record.status === "pending" && can(role, "update", "dispatches")
      ? { label: "Review dispatch details", href: `/dispatches/${id}/edit`, reason: "Committed material and changed quantities are revalidated when dispatch details are saved." }
      : { label: "Review delivery and return history", href: `/dispatches/${id}#delivery-history`, reason: "Use the delivery controls and recorded corrections for this shipment." };
  }
  if (record.kind === "quality") {
    if (!can(role, "read", "quality")) return null;
    if (record.status === "pending") return { label: can(role, "update", "quality") ? "Record observations against the inspection plan" : "Review inspection evidence", href: `/quality/${id}#inspection-results`, reason: "The applicable approved plan supplies the limits. Record actual observations; approval remains a separate guarded action." };
    return { label: "Review the inspection decision", href: `/quality/${id}`, reason: "This inspection has a recorded decision. Use its permitted correction or rework workflow instead of changing historical observations." };
  }
  if (record.kind === "packaging") {
    if (!can(role, "read", "packaging")) return null;
    if (["scheduled", "in_progress"].includes(record.status) && can(role, "update", "packaging")) return { label: "Review packing quantities and issued materials", href: `/packaging/${id}/edit`, reason: "Accepted source output and issued materials must reconcile before completion. Opening this form does not issue stock." };
    return { label: "Review packaging evidence", href: `/packaging/${id}`, reason: "Review the recorded quantities, material issues and completion state before preparing a dispatch." };
  }
  if (record.kind === "heat") {
    if (!can(role, "read", "foundry")) return null;
    const heat = `/foundry/${id}`;
    switch (record.status) {
      case "planned": return { label: "Weigh the charge and start melting", reason: "The heat starts from its weighed charge sheet and the approved alloy specification. Both are on this page." };
      case "melting": return { label: "Record the sample and the cast result", reason: "The cast needs an approved chemistry sample. Good billets, rejects, dross and loss must balance the charge." };
      case "cast": case "homogenizing": return { label: "Homogenise and release the billets", reason: "Record the oven run and its temperatures, then have a second person release the billets." };
      case "ready": return { label: "Find where these billets are needed", href: "/production/material-plan", reason: "Released billets can be reserved for jobs in the material plan.", readiness: "record_review" };
      case "issued": return hasRouteAccess("/production/metal-trace", role)
        ? { label: "Trace this heat to its jobs", href: `/production/metal-trace?kind=heat&q=${id}`, reason: "The billets were issued. The trace shows the jobs, bundles and invoices they went into.", readiness: "record_review" }
        : { label: "Review the completed heat", href: heat, reason: "The billets were issued to production.", readiness: "record_review" };
      default: return { label: "Review the cancelled heat", reason: "This heat was cancelled. Plan a new heat for the same alloy when it is still needed." };
    }
  }
  if (record.kind === "finishing") {
    if (!can(role, "read", "production")) return null;
    if (record.status === "planned") return { label: "Send the material to the coater", reason: "Record the pieces, metres and weight sent, so the vendor's custody balance starts correctly." };
    if (["sent_to_vendor", "in_process"].includes(record.status)) return { label: "Follow up and record the receipt", href: "/production/finishing/chase", reason: "The chase list shows how long material has been with each coater. Record accepted and rejected weight when it returns.", readiness: "record_review" };
    if (record.status === "received") return { label: "Inspect the received finish", href: hasRouteAccess("/quality/new", role) ? "/quality/new" : undefined, reason: "Accepted output needs a quality decision before it can be packed." };
    if (record.status === "rejected") return { label: "Decide what happens to the rejected material", reason: "Start a corrective finishing receipt or record the rejected weight as scrap from this page." };
    return { label: "Finishing is complete", reason: "Packing and dispatch use the accepted output recorded here." };
  }
  if (record.kind === "ncr") {
    if (!can(role, "read", "quality")) return null;
    if (record.status === "draft") return { label: "Confirm or dismiss this draft", reason: "The system drafted this from a failed check. Quality opens it as an NCR or dismisses it with a reason." };
    if (record.status === "open") return { label: "Record the cause and corrective action", reason: "An NCR closes only when both are recorded and the linked material has been decided." };
    return { label: "Review the closed case", reason: "This NCR is final. A repeated defect needs its own NCR." };
  }
  if (record.kind === "containment") {
    if (!can(role, "read", "quality")) return null;
    if (["open", "partially_resolved"].includes(record.status)) return { label: "Decide the held material", reason: "Inspect the held lots and release, rework or reject each one. Held material cannot be packed or dispatched until then." };
    return { label: "Review the containment record", reason: "Every held lot has been decided or the hold was cancelled." };
  }
  if (record.kind === "complaint") {
    if (!can(role, "read", "quality") && !can(role, "read", "customers")) return null;
    const steps: Record<string, string> = { open: "Assign and investigate the complaint", investigating: "Record the root cause and corrective action", action: "Agree the resolution with the customer", resolved: "Check with the customer and close" };
    return steps[record.status] ? { label: steps[record.status], reason: "The form for this step is on this page. Each step records who did it and when." }
      : { label: "Review the closed complaint", reason: "This complaint is final. A new problem needs a new complaint." };
  }
  if (record.kind === "customer") {
    if (!can(role, "read", "customers")) return null;
    if (hasRouteAccess("/crm", role)) return { label: "Customer contact history", href: `/crm/customer/${id}`, reason: "Review the latest contact and open follow-ups for this customer.", readiness: "record_review" };
    return hasRouteAccess("/orders", role)
      ? { label: "Review customer orders", href: `/orders/database?customer_id=${id}`, reason: "Open the order register with this customer already selected.", readiness: "record_review" }
      : null;
  }
  if (record.kind === "die") {
    if (!can(role, "read", "dies")) return null;
    return hasRouteAccess("/die-intelligence", role)
      ? { label: "Die performance and intelligence", href: `/die-intelligence?die=${id}`, reason: "Review the die's recorded recovery, defects and usage before planning the next run.", readiness: "record_review" }
      : { label: "Review die identity", href: `/dies/${id}#die-identity`, reason: "Check the recorded profile, tooling and press compatibility.", readiness: "record_review" };
  }
  if (record.kind === "profile") {
    if (!can(role, "read", "profiles")) return null;
    return { label: "Review approved alloy and temper specifications", href: `/profiles/${id}/specifications`, reason: "Check the approved requirements for this profile before preparing work.", readiness: "record_review" };
  }
  if (record.kind === "machine") {
    if (!can(role, "read", "machine_maintenance")) return null;
    if (hasRouteAccess("/maintenance", role)) return { label: "Maintenance history", href: `/machines/${id}/maintenance`, reason: "Review this machine's breakdowns and preventive maintenance work.", readiness: "record_review" };
    if (hasRouteAccess("/energy", role)) return { label: "Energy readings", href: `/machines/${id}/energy`, reason: "Review the energy logged against this machine.", readiness: "record_review" };
    return null;
  }
  if (record.kind === "vendor") {
    if (!can(role, "update", "vendors")) return null;
    return { label: "Review vendor details", href: `/vendors/${id}/edit`, reason: "Check the vendor identity and commercial contact details used by purchasing." };
  }
  if (record.kind === "inventory_item") {
    if (!can(role, "read", "inventory")) return null;
    return { label: "Review storage locations", href: `/inventory/${id}#stock-locations`, reason: "Check the recorded storage locations before picking or transferring the item.", readiness: "record_review" };
  }
  if (!can(role, "read", "financials")) return null;
  if (record.status === "draft" && can(role, "update", "financials")) return { label: "Review invoice before issue", href: `/invoices/${id}/edit`, reason: "Dispatch eligibility, commercial snapshots and duplicate billing are checked by invoice confirmation." };
  return { label: "Review receipts and credits", href: `/invoices/${id}#receipt-history`, reason: "Receipts, refunds and issued credits determine the balance. Record a receipt through the invoice payment controls." };
}
