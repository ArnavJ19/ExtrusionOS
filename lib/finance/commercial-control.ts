import { z } from "zod";

/** Phase 11 §32–36: authority coverage, payment releases, metal exposure register, profitability by dimension. */
const uuid = z.string().guid();
const optional = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((value) => (value === "" || value === null ? undefined : value), schema.optional());
const page = optional(z.coerce.number().int().min(1).max(1000));
const money = z.coerce.number({ error: "Enter an amount" }).positive("Enter an amount above zero").max(99999999999999.99);
const text = (min: number, max: number, label: string) => z.string().trim().min(min, `${label} must be at least ${min} characters`).max(max, `${label} must be at most ${max} characters`);

export const COVERAGE_READERS = ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "dispatch_manager", "dispatch", "accounts",
  "quality", "viewer", "factory_manager", "inventory_manager"] as const;
export const FINANCE_ROLES = ["owner", "admin", "accounts"] as const;
export const EMERGENCY_ROLES = ["owner", "admin"] as const;

export const AUTHORITY_TYPE_KEYS = ["quote", "low_margin_quote", "expense", "discount", "credit_limit_override", "stock_adjustment", "write_off", "purchase_order",
  "payment", "concession", "price_override"] as const;
export const RELEASE_STATUSES = ["requested", "approved", "expired", "rejected", "cancelled", "used", "emergency"] as const;
export const PROFIT_DIMENSIONS = ["customer", "order", "order_line", "salesperson", "profile", "die", "alloy", "press", "route", "segment", "customer_type",
  "business_unit"] as const;
export const DIMENSION_LABEL: Record<(typeof PROFIT_DIMENSIONS)[number], string> = {
  customer: "Customer", order: "Order", order_line: "Order line", salesperson: "Salesperson", profile: "Profile", die: "Die", alloy: "Alloy", press: "Press",
  route: "Finish route", segment: "Product family", customer_type: "Customer segment", business_unit: "Business unit (branch)",
};
export const RELEASE_LABEL: Record<(typeof RELEASE_STATUSES)[number], string> = {
  requested: "Waiting", approved: "Approved", expired: "Expired", rejected: "Rejected", cancelled: "Cancelled", used: "Paid", emergency: "Emergency, not reviewed",
};

export const commercialControlCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("coverage") }).strict(),
  z.object({ command: z.literal("policy.history"), type: z.enum(AUTHORITY_TYPE_KEYS) }).strict(),
  z.object({ command: z.literal("settings") }).strict(),
  z.object({ command: z.literal("settings.save"), approval_valid_days: z.coerce.number().int().min(1, "1 to 30 days").max(30, "1 to 30 days"),
    escalate_after_hours: z.coerce.number().int().min(1, "1 to 168 hours").max(168, "1 to 168 hours"),
    overhead_per_kg: optional(z.coerce.number().min(0, "Overhead cannot be negative").max(10000)), reason: text(5, 300, "Reason") }).strict(),
  z.object({ command: z.literal("payment.list"), status: optional(z.enum(RELEASE_STATUSES)), page }).strict(),
  z.object({ command: z.literal("payment.candidates") }).strict(),
  z.object({ command: z.literal("payment.request"), expense_id: uuid, amount: money, reason: text(5, 300, "Reason") }).strict(),
  z.object({ command: z.literal("payment.approve"), id: uuid, note: optional(text(3, 300, "Note")) }).strict(),
  z.object({ command: z.literal("payment.reject"), id: uuid, note: text(3, 300, "Reason for rejecting") }).strict(),
  z.object({ command: z.literal("payment.cancel"), id: uuid, note: optional(text(3, 300, "Note")) }).strict(),
  z.object({ command: z.literal("payment.review"), id: uuid, note: text(5, 300, "Review") }).strict(),
  z.object({ command: z.literal("payment.emergency"), expense_id: uuid, amount: money, reason: text(20, 300, "Emergency reason") }).strict(),
  z.object({ command: z.literal("metal.register"), page }).strict(),
  z.object({ command: z.literal("profit.by"), dimension: z.enum(PROFIT_DIMENSIONS), from: optional(z.iso.date()), to: optional(z.iso.date()), page }).strict(),
]);
export type CommercialControlCommand = z.infer<typeof commercialControlCommandSchema>;
export const COMMERCIAL_CONTROL_READS = new Set(["coverage", "policy.history", "settings", "payment.list", "payment.candidates", "metal.register", "profit.by"]);

const n = z.coerce.number();
const nn = n.nullable();
const settingsSchema = z.object({ approval_valid_days: n, escalate_after_hours: n, overhead_per_kg: nn, configured: z.boolean() });
export const coverageSchema = z.object({
  types: z.array(z.object({ type: z.string(), label: z.string(), enforced_at: z.string(), rules: n, versions: n, approvals_30d: n, awaiting_second: n })),
  escalated: z.array(z.object({ kind: z.string(), type: z.string(), source_type: z.string(), source_id: z.string(), amount: nn.optional(),
    first_approver: z.string().nullable().optional(), requested_by: z.string().nullable().optional(), since: z.string() })),
  emergency_unreviewed: n,
  settings: z.object({ approval_valid_days: n, escalate_after_hours: n }),
});
export const settingsReadSchema = settingsSchema;
export const historySchema = z.object({ type: z.string(), versions: z.array(z.object({ id: z.string(), min_amount: n, max_amount: nn, approver_roles: z.array(z.string()),
  second_approver_from: nn, second_approver_roles: z.array(z.string()).nullable(), reason: z.string(), created_by: z.string().nullable(), created_at: z.string(),
  retired_at: z.string().nullable(), retired_reason: z.string().nullable(), active: z.boolean() })) });
export const releasePageSchema = z.object({
  rows: z.array(z.object({ id: z.string(), expense_id: z.string(), expense_number: z.string().nullable(), supplier: z.string().nullable(), balance: nn, amount: n,
    reason: z.string(), status: z.enum(RELEASE_STATUSES), requested_by: z.string().nullable(), requested_at: z.string(), decided_by: z.string().nullable(),
    decided_at: z.string().nullable(), decision_note: z.string().nullable(), expires_at: z.string().nullable(), emergency: z.boolean(), reviewed_by: z.string().nullable(),
    reviewed_at: z.string().nullable(), review_note: z.string().nullable(), used_at: z.string().nullable(), mine: z.boolean(),
    first_approval: z.object({ by: z.string().nullable(), at: z.string() }).nullable() })),
  total: n, page: n, rule_configured: z.boolean(), settings: settingsSchema,
});
export const candidatesSchema = z.array(z.object({ id: z.string(), expense_number: z.string().nullable(), supplier: z.string().nullable(), description: z.string().nullable(),
  balance: n, due_date: z.string().nullable() }));
export const metalRowSchema = z.object({
  order_id: z.string(), order_number: z.string().nullable(), customer_name: z.string().nullable(), basis: z.string(), basis_recorded: z.boolean(), open_kg: n, uncovered_kg: n,
  accepted: z.string(), accepted_at: z.string().nullable(), advance_received: n, receipts_on_invoices: n, reserved_billets: n, billet_allocation: z.string(),
  po_booked_kg: n, external_booked_kg: n, protected_kg: n, protected_rate: nn, quoted_rate: nn, quoted_source: z.string().nullable(), quoted_rate_date: z.string().nullable(),
  alloy: z.string().nullable(), reference_rate: nn, reference_source: z.string().nullable(), reference_date: z.string().nullable(), movement_per_kg: nn, exposure: nn,
  notes: z.array(z.string()),
});
export const metalPageSchema = z.object({ rows: z.array(metalRowSchema), total: n, page: n, basis: z.string(),
  totals: z.object({ orders: n, open_kg: n, uncovered_fixed_kg: n, protected_kg: n, advance_received: n, exposure: n, basis_not_recorded: n }) });
export const profitRowSchema = z.object({ key: z.string(), label: z.string(), jobs: n, evidenced_jobs: n, good_kg: n, revenue: nn, variable_cost: nn, contribution: nn,
  conversion_die_cost: nn, gross: nn, overhead: nn, net: nn, estimated_jobs: n, unevidenced_jobs: n, unevidenced_kg: n,
  missing: z.array(z.object({ reason: z.string(), jobs: n })) });
export const profitPageSchema = z.object({ dimension: z.string(), from: z.string(), to: z.string(), rows: z.array(profitRowSchema), total: n, page: n,
  overhead_per_kg: nn, basis: z.string() });

export const inr = (value: number | null | undefined) => value === null || value === undefined ? "—"
  : new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(value);
export const kg = (value: number | null | undefined) => value === null || value === undefined ? "—"
  : `${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 1 }).format(value)} kg`;
export const percent = (part: number | null, whole: number | null) => part === null || whole === null || whole === 0 ? "—" : `${((part / whole) * 100).toFixed(1)} %`;
/** What the person may do with a release, by status, role and who raised it. The database rechecks every one. */
export function releaseActions(row: { status: string; mine: boolean; emergency: boolean; reviewed_at: string | null; decided_by: string | null }, role: string, name: string) {
  const finance = (FINANCE_ROLES as readonly string[]).includes(role);
  return {
    approve: finance && row.status === "requested" && !row.mine,
    reject: finance && row.status === "requested" && !row.mine,
    cancel: row.status === "requested" && (row.mine || role === "owner" || role === "admin"),
    review: finance && row.emergency && !row.reviewed_at && row.decided_by !== name,
  };
}
