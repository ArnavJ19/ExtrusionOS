// Order lifecycle orchestration Phase 8 (migration 20261127100000): the exception register for the thirty exception
// workflows of directive section 37. The database detects, opens, updates, escalates and closes every record from the
// business records; people only acknowledge, record what they did, and (factory management) close a record whose
// source no longer shows it. This module validates requests and names states for the screens.
import { z } from "zod";

const uuid = z.string().guid();
const noControl = (value: string) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
const text = (min: number, max: number, message: string) => z.string().trim().min(min, message).max(max).refine(noControl, "Remove control characters");
const search = z.string().trim().max(80).refine(noControl, "Remove control characters").optional();
const page = z.number().int().min(1).max(100000).optional();

/** The thirty exception workflows of directive section 37, in its order (matches olo_exception_types.seq). */
export const EXCEPTION_CODES = [
  "po_mismatch", "advance_payment_delay", "credit_hold", "billet_shortage", "incorrect_billet_alloy", "billet_qa_rejection", "external_billet_supplier_delay",
  "queue_reprioritization", "die_not_available", "die_maintenance_required", "custom_die_trial_failure", "press_breakdown", "production_delay", "first_qc_failure",
  "partial_qc_acceptance", "ageing_cycle_deviation", "final_qc_failure", "rework_reinspection", "remelt_approval", "packaging_shortage", "inventory_discrepancy",
  "dispatch_documentation_issue", "transport_delay", "transit_damage", "partial_customer_delivery", "customer_material_rejection", "customer_cancellation",
  "drawing_quantity_revision", "overdue_customer_payment", "order_short_closure"
] as const;
export type ExceptionCode = (typeof EXCEPTION_CODES)[number];

export const EXCEPTION_TITLES: Record<ExceptionCode, string> = {
  po_mismatch: "Customer PO mismatch", advance_payment_delay: "Advance payment delay", credit_hold: "Customer credit hold", billet_shortage: "Billet shortage",
  incorrect_billet_alloy: "Incorrect billet alloy", billet_qa_rejection: "Billet QA rejection", external_billet_supplier_delay: "External billet supplier delay",
  queue_reprioritization: "Production queue reprioritization", die_not_available: "Die not available", die_maintenance_required: "Die maintenance required",
  custom_die_trial_failure: "Custom die trial failure", press_breakdown: "Press breakdown", production_delay: "Production delay", first_qc_failure: "First-stage QC failure",
  partial_qc_acceptance: "Partial QC acceptance", ageing_cycle_deviation: "Ageing cycle deviation", final_qc_failure: "Final QC failure", rework_reinspection: "Rework and reinspection",
  remelt_approval: "Scrap / remelt approval", packaging_shortage: "Packaging shortage", inventory_discrepancy: "Inventory discrepancy",
  dispatch_documentation_issue: "Dispatch documentation issue", transport_delay: "Transport delay", transit_damage: "Transit damage", partial_customer_delivery: "Partial customer delivery",
  customer_material_rejection: "Customer material rejection", customer_cancellation: "Customer cancellation", drawing_quantity_revision: "Customer drawing or quantity revision",
  overdue_customer_payment: "Overdue customer payment", order_short_closure: "Order short-closure"
};

export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export const EXCEPTION_VIEWS = ["open", "overdue", "escalated", "needs_check", "closed", "all"] as const;
export const EXCEPTION_VIEW_LABELS: Record<(typeof EXCEPTION_VIEWS)[number], string> = {
  open: "Open", overdue: "Overdue", escalated: "Escalated", needs_check: "Needs a check", closed: "Closed", all: "All"
};
export const EXCEPTION_SORTS = ["opened_at", "due_at", "severity", "exception_number", "affected_kg"] as const;
export const DEPARTMENTS = ["sales", "finance", "production_planning", "production", "factory_management", "foundry", "billet_inventory", "procurement", "tool_room", "quality",
  "ageing", "value_addition", "packaging", "dispatch", "administration", "management"] as const;

/** Who may ask the database to re-evaluate every exception at once (it rechecks the role). */
export const REFRESH_ROLES = ["owner", "admin", "factory_manager", "production_manager"];
/** Who may close a record whose source no longer shows it (with a reason). */
export const CLOSE_UNVERIFIED_ROLES = ["owner", "admin", "factory_manager"];

export const exceptionCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("catalogue") }).strict(),
  z.object({ command: z.literal("board"), department: z.enum(DEPARTMENTS).optional() }).strict(),
  z.object({ command: z.literal("list"), view: z.enum(EXCEPTION_VIEWS).optional(), page, search, sort: z.enum(EXCEPTION_SORTS).optional(), direction: z.enum(["asc", "desc"]).optional(),
    code: z.enum(EXCEPTION_CODES).optional(), severity: z.enum(SEVERITIES).optional(), department: z.enum(DEPARTMENTS).optional(), order_id: uuid.optional() }).strict(),
  z.object({ command: z.literal("get"), id: uuid }).strict(),
  z.object({ command: z.literal("acknowledge"), id: uuid, note: text(5, 1000, "Write at least 5 characters").optional() }).strict(),
  z.object({ command: z.literal("note"), id: uuid, note: text(5, 1000, "Write what was done (at least 5 characters)") }).strict(),
  z.object({ command: z.literal("close_unverified"), id: uuid, note: text(20, 1000, "Write what was checked and why it is resolved (at least 20 characters)") }).strict(),
  z.object({ command: z.literal("refresh") }).strict()
]);
export const EXCEPTION_MUTATIONS = new Set(["acknowledge", "note", "close_unverified", "refresh"]);

const str = z.string().nullable();
const num = z.coerce.number().nullable();
export const exceptionRowSchema = z.object({
  id: z.string(), exception_number: z.string(), code: z.string(), type: z.string(), family: z.string(), seq: z.number(), status: z.enum(["open", "acknowledged", "resolved", "withdrawn"]),
  severity: z.enum(SEVERITIES), owner_department: z.string(), title: z.string(), summary: z.string(), affected_kg: num, affected_count: z.number().nullable(), affected_unit: str,
  action_plan: z.string(), approval: z.string(), approval_status: z.enum(["not_required", "pending", "approved", "rejected"]), due_at: z.string(), overdue: z.boolean(),
  escalation_level: z.number(), escalated_at: str, acknowledged_at: str, acknowledged_by_name: str, source_missing_at: str, opened_at: z.string(), resolved_at: str, resolution: str,
  resolved_by_name: str, source_type: z.string(), source_id: z.string(), cycle: z.number(), task_id: str, order_id: str, order_number: str, production_job_id: str, job_number: str,
  dispatch_id: str, dispatch_number: str, source_link: str
}).passthrough();
export type ExceptionRow = z.infer<typeof exceptionRowSchema>;

export const exceptionBoardSchema = z.object({
  counts: z.object({ open: z.number(), critical: z.number(), high: z.number(), medium: z.number(), low: z.number(), overdue: z.number(), escalated: z.number(), unacknowledged: z.number(),
    needs_check: z.number(), resolved_7d: z.number() }),
  groups: z.object({ critical: z.array(exceptionRowSchema), high: z.array(exceptionRowSchema), medium: z.array(exceptionRowSchema), low: z.array(exceptionRowSchema) }),
  departments: z.record(z.string(), z.number()), can_refresh: z.boolean()
});
export const exceptionListSchema = z.object({ total: z.number(), page: z.number(), page_size: z.number(), rows: z.array(exceptionRowSchema) });
export const exceptionDetailSchema = exceptionRowSchema.extend({
  catalogue: z.object({ code: z.string(), title: z.string(), owner_department: z.string(), inform_departments: z.array(z.string()), severity: z.string(), action_plan: z.string(), approval: z.string(),
    due_hours: z.number(), escalation: z.string(), resolution: z.string(), detection: z.string(), task_kind: str }).passthrough(),
  events: z.array(z.object({ action: z.string(), note: str, created_at: z.string(), actor_name: z.string() }).passthrough()),
  history: z.array(z.object({ id: z.string(), exception_number: z.string(), cycle: z.number(), status: z.string(), opened_at: z.string(), resolved_at: str })),
  can_acknowledge: z.boolean(), can_note: z.boolean(), can_close_unverified: z.boolean()
});
export type ExceptionDetail = z.infer<typeof exceptionDetailSchema>;
/** The order lifecycle's own list of the order's open exceptions. */
export const orderExceptionsSchema = z.array(z.object({ id: z.string(), exception_number: z.string(), code: z.string(), type: z.string(), title: z.string(), severity: z.enum(SEVERITIES),
  status: z.string(), owner_department: z.string(), due_at: z.string(), escalation_level: z.number(), source_missing: z.boolean() }).passthrough());

export const SEVERITY_STYLE: Record<(typeof SEVERITIES)[number], string> = {
  critical: "border-red-300 bg-red-50 text-red-950", high: "border-amber-300 bg-amber-50 text-amber-950", medium: "border-sky-200 bg-sky-50 text-sky-950", low: "border-slate-200 bg-slate-50 text-slate-900"
};
export const EVENT_LABELS: Record<string, string> = {
  opened: "Opened by the engine", updated: "Quantities or state updated", acknowledged: "Acknowledged", note: "Action recorded", escalated: "Escalated", source_missing: "Source no longer shows it",
  source_returned: "Source shows it again", resolved: "Resolved", withdrawn: "Withdrawn", closed_unverified: "Closed after a check"
};

/** How an exception reads in one line: the affected quantity in its unit, else nothing. */
export function affectedText(row: Pick<ExceptionRow, "affected_kg" | "affected_count" | "affected_unit">, formatKg: (kg: number) => string): string {
  const parts: string[] = [];
  if (row.affected_kg !== null && row.affected_kg !== undefined && row.affected_kg > 0) parts.push(formatKg(row.affected_kg));
  if (row.affected_count !== null && row.affected_count !== undefined && row.affected_unit) parts.push(`${row.affected_count} ${row.affected_unit}`);
  return parts.join(" · ");
}
export const pickOf = <T extends readonly string[]>(list: T, v: string | undefined, fallback: T[number]): T[number] => ((list as readonly string[]).includes(v ?? "") ? v as T[number] : fallback);
export const isExceptionCode = (v: string | undefined): v is ExceptionCode => (EXCEPTION_CODES as readonly string[]).includes(v ?? "");
