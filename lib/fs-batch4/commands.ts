// FABLE_SUGGESTIONS batch 4: command schemas for the database gateways public.fs_kpi (FS-77/FS-132), fs_history (FS-79),
// fs_monitoring (FS-07), fs_security (FS-51), fs_weight_basis (FS-65) and fs_authority (FS-75). The database re-checks
// every command and takes the company, the actor and the role from the session; these schemas only refuse malformed
// input early and list the roles each screen is for.
import { z } from "zod";
import { authorityCommands } from "../workflow/approval-authority.ts";
export { approverRolesFor, authorityCommands } from "../workflow/approval-authority.ts";

const uuid = z.string().guid();
const page = z.number().int().min(1).max(1000).optional();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const clean = (value: string) => !/[\u0000-\u001f\u007f]/.test(value);
const text = (min: number, max: number, label: string) => z.string().trim().min(min, `${label}: at least ${min} characters`).max(max, `${label}: at most ${max} characters`).refine(clean, `${label}: remove control characters`);

export const KPI_READERS = ["owner", "admin", "accounts", "sales_manager", "factory_manager", "production_manager", "quality", "dispatch_manager"] as const;
export const FINANCE_KPI_ROLES = ["owner", "admin", "accounts"] as const;
export const kpiCommands = {
  values: z.object({ from: day.optional(), to: day.optional() }).strict(),
};

/** The record types with a history tab, and the roles that may open each (the same roles as the record's page). */
export const HISTORY_ENTITIES = {
  order: "orders", quote: "quotes", invoice: "invoices", payment: "payments", dispatch: "dispatches", inventory_item: "inventory_items",
  die: "dies", customer: "customers", profile: "aluminium_profiles", production_job: "production_jobs", vendor: "vendors", machine: "machines",
} as const;
export type HistoryEntity = keyof typeof HISTORY_ENTITIES;
const entity = z.enum(Object.keys(HISTORY_ENTITIES) as [HistoryEntity, ...HistoryEntity[]]);
/** Cost, margin, profit, supplier rates and internal notes: shown only to these roles (the SQL twin is in fs_history). */
export const HISTORY_COST_ROLES = ["owner", "admin", "accounts", "sales_manager"] as const;
export const historyCommands = {
  record: z.object({ entity_type: entity, entity_id: uuid, page }).strict(),
};

export const monitoringCommands = {
  report: z.object({ route: z.string().max(300), name: z.string().max(80).optional(), message: z.string().max(2000), digest: z.string().max(80).optional(), release: z.string().max(80).optional() }).strict(),
  health: z.object({ page }).strict(),
};

export const securityCommands = {
  login_history: z.object({ page }).strict(),
};

export const WEIGHT_BASES = { actual_weighed: "Actual weighed kg", theoretical: "Theoretical kg (pieces × length × kg/m)" } as const;
export type WeightBasis = keyof typeof WEIGHT_BASES;
const basis = z.enum(Object.keys(WEIGHT_BASES) as [WeightBasis, ...WeightBasis[]]);
export const WEIGHT_POLICY_READERS = ["owner", "admin", "accounts", "sales_manager", "dispatch_manager", "factory_manager"] as const;
/** Roles that see theoretical against actual weight on a dispatch (the same list as fs_weight_basis dispatch_weights). */
export const WEIGHT_DISPATCH_ROLES = ["owner", "admin", "accounts", "sales_manager", "sales", "dispatch_manager", "dispatch", "factory_manager", "inventory_manager", "viewer"] as const;
export const weightCommands = {
  policy: z.object({}).strict(),
  save_policy: z.object({ invoice_basis: basis.nullable(), default_tolerance_percent: z.number().finite().min(0).max(25, "At most 25%").nullable(), reason: text(5, 300, "Reason") }).strict(),
  save_customer: z.object({ customer_id: uuid, invoice_basis: basis.nullable(), reason: text(5, 300, "Reason") }).strict(),
  dispatch_weights: z.object({ dispatch_id: uuid }).strict(),
};

export const BATCH4_COMMANDS = {
  fs_kpi: kpiCommands, fs_history: historyCommands, fs_monitoring: monitoringCommands, fs_security: securityCommands, fs_weight_basis: weightCommands, fs_authority: authorityCommands,
} as const;
export type Batch4Gateway = keyof typeof BATCH4_COMMANDS;
export const BATCH4_READS = new Set(["values", "record", "health", "login_history", "policy", "dispatch_weights", "overview", "report", "awaiting", "report_error"]);
export const BATCH4_PATHS: Record<Batch4Gateway, string[]> = {
  fs_kpi: [], fs_history: [], fs_monitoring: [], fs_security: [],
  fs_weight_basis: ["/settings/weight-basis"], fs_authority: ["/settings/authority", "/tasks/approvals"],
};
