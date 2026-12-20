// Phase 13 §40–41: role-specific operational workspaces over the existing My Work, task, approval, recommendation and
// navigation infrastructure. A workspace adds no permission: every destination is still filtered by role, route access
// and feature flag, and every figure is read by the database under the reader's own role. The database mirror is
// private.p13_workspaces() (tests/phase13-workspaces.test.mjs keeps the two equal).
import { z } from "zod";

export const WORKSPACE_KEYS = ["owner", "management", "factory_manager", "production_planner", "sales_manager", "sales_executive", "accounts", "procurement",
  "foundry_manager", "foundry_operator", "tool_room", "press_operator", "quality_inspector", "ageing_operator", "cutting_operator", "maintenance", "packaging",
  "stores", "dispatch", "dealer", "retail", "customer"] as const;
export type WorkspaceKey = (typeof WORKSPACE_KEYS)[number];

type Destination = { href: string; label: string };
export type Workspace = {
  key: WorkspaceKey;
  label: string;
  purpose: string;
  /** Roles that may open the workspace. Owner and admin may open every internal workspace for oversight. */
  roles: readonly string[];
  /** Roles for which this is the default workspace when the owner has assigned none. */
  defaultFor: readonly string[];
  /** Order-lifecycle departments whose open exceptions count as this workspace's blocked work. */
  departments: readonly string[];
  /** Phase 12 intelligence domains whose recommendations are this workspace's attention list. */
  domains: readonly string[];
  /** The shop-floor station this workspace drives, when it is a station workspace. */
  station: string | null;
  /** "portal": served by the dealer/customer portal, never by the staff app. */
  surface: "app" | "portal";
  destinations: readonly Destination[];
};

const STAFF = ["owner", "admin"] as const;

export const WORKSPACES: readonly Workspace[] = [
  { key: "owner", label: "Owner", purpose: "Approvals that only the owner gives, money at risk and the factory's position today.",
    roles: ["owner"], defaultFor: ["owner"], departments: ["finance", "factory_management"], domains: ["management", "financial", "metal", "commercial"], station: null, surface: "app",
    destinations: [{ href: "/insights/control-tower", label: "Control tower" }, { href: "/tasks/approvals", label: "Approvals" }, { href: "/insights/metal-exposure", label: "Metal exposure" },
      { href: "/payments/cash-forecast", label: "Cash forecast" }, { href: "/insights/intelligence/recommendations", label: "Recommendations" }] },
  { key: "management", label: "Management", purpose: "Control tower, exceptions and approvals across every department.",
    roles: [...STAFF], defaultFor: ["admin"], departments: ["factory_management", "finance", "sales"], domains: ["management", "planning", "production", "quality", "financial"], station: null, surface: "app",
    destinations: [{ href: "/insights/control-tower", label: "Control tower" }, { href: "/command-center", label: "Command center" }, { href: "/orders/exceptions", label: "Order exceptions" },
      { href: "/tasks/approvals", label: "Approvals" }, { href: "/insights/intelligence", label: "Operational intelligence" }] },
  { key: "factory_manager", label: "Factory manager", purpose: "Presses, holds, shortages and late lines on the floor today.",
    roles: [...STAFF, "factory_manager"], defaultFor: ["factory_manager"], departments: ["factory_management", "production", "foundry", "quality", "packaging"], domains: ["production", "planning", "quality", "maintenance", "die"], station: null, surface: "app",
    destinations: [{ href: "/insights/control-tower", label: "Control tower" }, { href: "/production", label: "Production" }, { href: "/orders/at-risk", label: "Orders at risk" },
      { href: "/production/wall", label: "Press wall" }, { href: "/maintenance", label: "Maintenance and breakdowns" }, { href: "/floor", label: "Shop floor" }] },
  { key: "production_planner", label: "Production planner", purpose: "The schedule, material readiness and promise dates.",
    roles: [...STAFF, "production_manager", "factory_manager"], defaultFor: ["production_manager"], departments: ["production_planning", "production"], domains: ["planning", "production", "die", "inventory"], station: null, surface: "app",
    destinations: [{ href: "/production/aps", label: "Planning (APS)" }, { href: "/production/press-planning", label: "Press planning" }, { href: "/production/preparation", label: "Preparation" },
      { href: "/production/material-plan", label: "Material plan" }, { href: "/production/promise", label: "Promise dates" }, { href: "/dies", label: "Dies" }] },
  { key: "sales_manager", label: "Sales manager", purpose: "Quotations to approve, orders at risk and customer follow-up.",
    roles: [...STAFF, "sales_manager"], defaultFor: ["sales_manager"], departments: ["sales"], domains: ["sales", "customer", "commercial"], station: null, surface: "app",
    destinations: [{ href: "/quotes", label: "Quotations" }, { href: "/orders", label: "Orders" }, { href: "/orders/at-risk", label: "Orders at risk" }, { href: "/crm", label: "CRM" },
      { href: "/quotes/followups", label: "Follow-ups" }] },
  { key: "sales_executive", label: "Sales executive", purpose: "Your enquiries, quotations and customers to follow up.",
    roles: [...STAFF, "sales_manager", "sales"], defaultFor: ["sales"], departments: ["sales"], domains: ["sales", "customer"], station: null, surface: "app",
    destinations: [{ href: "/quotes/new", label: "New quotation" }, { href: "/quotes/enquiries", label: "Enquiries" }, { href: "/quotes/followups", label: "Follow-ups" }, { href: "/customers", label: "Customers" }] },
  { key: "accounts", label: "Accounts", purpose: "Collections, promises, payment releases and period close.",
    roles: [...STAFF, "accounts"], defaultFor: ["accounts"], departments: ["finance"], domains: ["financial", "commercial", "metal"], station: null, surface: "app",
    destinations: [{ href: "/payments/collections", label: "Collections" }, { href: "/invoices", label: "Invoices" }, { href: "/vendors/payment-releases", label: "Payment releases" },
      { href: "/payments/cash-forecast", label: "Cash forecast" }, { href: "/invoices/periods", label: "Periods" }] },
  { key: "procurement", label: "Procurement", purpose: "Purchase requests, supplier deliveries and reorder points.",
    roles: [...STAFF, "inventory_manager", "accounts", "factory_manager", "production_manager"], defaultFor: [], departments: ["procurement"], domains: ["procurement", "inventory"], station: null, surface: "app",
    destinations: [{ href: "/vendors/purchasing", label: "Purchasing" }, { href: "/vendors/comparisons", label: "Supplier comparison" }, { href: "/inventory/reorder", label: "Reorder" }, { href: "/vendors", label: "Vendors" }] },
  { key: "foundry_manager", label: "Foundry manager", purpose: "Heats, chemistry, charge planning and billet supply.",
    roles: [...STAFF, "production_manager", "factory_manager"], defaultFor: [], departments: ["foundry", "billet_inventory"], domains: ["foundry", "metal"], station: "furnace", surface: "app",
    destinations: [{ href: "/foundry", label: "Foundry" }, { href: "/foundry/charge-advisor", label: "Charge advisor" }, { href: "/foundry/billets", label: "Billets" }, { href: "/foundry/reconciliation", label: "Reconciliation" }] },
  { key: "foundry_operator", label: "Foundry operator", purpose: "The furnace station: heats, samples and billets cast.",
    roles: [...STAFF, "production_manager", "production", "factory_manager"], defaultFor: [], departments: ["foundry"], domains: ["foundry"], station: "furnace", surface: "app",
    destinations: [{ href: "/floor/furnace", label: "Furnace station" }, { href: "/foundry/billets", label: "Billets" }] },
  { key: "tool_room", label: "Tool room", purpose: "Die preparation, corrections, nitriding and die availability.",
    roles: [...STAFF, "production_manager", "production", "factory_manager", "quality"], defaultFor: [], departments: ["production"], domains: ["die"], station: null, surface: "app",
    destinations: [{ href: "/dies", label: "Dies" }, { href: "/dies/preparation", label: "Die preparation" }, { href: "/dies/conditions", label: "Die conditions" }, { href: "/dies/life", label: "Die life" }] },
  { key: "press_operator", label: "Press operator", purpose: "Your press: the job, its target, progress, billets and stops.",
    roles: [...STAFF, "production_manager", "production", "factory_manager"], defaultFor: ["production"], departments: ["production"], domains: ["production"], station: "press", surface: "app",
    destinations: [{ href: "/floor/press", label: "Press station" }, { href: "/production/workstation", label: "Workstation" }, { href: "/production/handover", label: "Shift handover" }] },
  { key: "quality_inspector", label: "Quality inspector", purpose: "Inspections, holds, releases and NCRs waiting on quality.",
    roles: [...STAFF, "quality", "factory_manager"], defaultFor: ["quality"], departments: ["quality"], domains: ["quality"], station: "qc_bench", surface: "app",
    destinations: [{ href: "/floor/qc_bench", label: "QC bench" }, { href: "/quality/release", label: "Release" }, { href: "/quality/containment", label: "Containment" }, { href: "/quality/ncrs", label: "NCRs" }, { href: "/quality/final-qc", label: "Final QC" }] },
  { key: "ageing_operator", label: "Ageing operator", purpose: "The ageing oven: loads, cycles and hardness checks.",
    roles: [...STAFF, "production_manager", "production", "factory_manager"], defaultFor: [], departments: ["production"], domains: ["production"], station: "ageing", surface: "app",
    destinations: [{ href: "/floor/ageing", label: "Ageing station" }, { href: "/production/handover", label: "Shift handover" }] },
  { key: "cutting_operator", label: "Cutting operator", purpose: "The saw: cut plans, lengths and offcuts.",
    roles: [...STAFF, "production_manager", "production", "factory_manager"], defaultFor: [], departments: ["production"], domains: ["production"], station: "saw", surface: "app",
    destinations: [{ href: "/floor/saw", label: "Saw station" }, { href: "/production/cutting/combine", label: "Combine cuts" }, { href: "/production/cutting/rules", label: "Cutting rules" }] },
  { key: "maintenance", label: "Maintenance", purpose: "Breakdowns, work orders and machine reliability.",
    roles: [...STAFF, "production_manager", "production", "factory_manager"], defaultFor: [], departments: ["production", "factory_management"], domains: ["maintenance", "energy"], station: null, surface: "app",
    destinations: [{ href: "/maintenance", label: "Maintenance and breakdowns" }, { href: "/maintenance/work-orders", label: "Work orders" }, { href: "/maintenance/reliability", label: "Reliability" }] },
  { key: "packaging", label: "Packaging", purpose: "Packing, bundles and release to finished goods.",
    roles: [...STAFF, "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch"], defaultFor: [], departments: ["packaging"], domains: ["production", "inventory"], station: "packing", surface: "app",
    destinations: [{ href: "/floor/packing", label: "Packing station" }, { href: "/packaging", label: "Packaging" }, { href: "/packaging/bundles", label: "Bundles" }, { href: "/packaging/release", label: "Release" }] },
  { key: "stores", label: "Stores", purpose: "Receipts, issues, counts and stock positions.",
    roles: [...STAFF, "inventory_manager", "factory_manager"], defaultFor: ["inventory_manager"], departments: ["billet_inventory", "procurement"], domains: ["inventory", "procurement"], station: "stores", surface: "app",
    destinations: [{ href: "/floor/stores", label: "Stores station" }, { href: "/inventory", label: "Inventory" }, { href: "/inventory/cycle-counts", label: "Cycle counts" }, { href: "/inventory/authority/integrity", label: "Stock integrity" }] },
  { key: "dispatch", label: "Dispatch", purpose: "Loads ready to go, vehicles at the gate and proof of delivery.",
    roles: [...STAFF, "dispatch_manager", "dispatch", "factory_manager"], defaultFor: ["dispatch_manager", "dispatch"], departments: ["dispatch"], domains: ["customer", "inventory"], station: "gate", surface: "app",
    destinations: [{ href: "/dispatches/ready", label: "Ready to dispatch" }, { href: "/dispatches/loading", label: "Loading" }, { href: "/dispatches/gate", label: "Gate" }, { href: "/dispatches/deliveries", label: "Deliveries" }] },
  { key: "dealer", label: "Dealer", purpose: "Orders, stock and quotations for a dealer, in the dealer portal.",
    roles: ["dealer_admin", "dealer_staff"], defaultFor: ["dealer_admin", "dealer_staff"], departments: [], domains: [], station: null, surface: "portal",
    destinations: [{ href: "/portal/dashboard", label: "Dealer portal" }] },
  { key: "retail", label: "Retail counter", purpose: "Counter sales and single-piece stock at the retail counter.",
    roles: [...STAFF, "inventory_manager", "sales_manager", "sales", "accounts"], defaultFor: [], departments: ["sales"], domains: ["inventory", "sales"], station: null, surface: "app",
    destinations: [{ href: "/inventory/retail", label: "Retail counters" }, { href: "/quotes/counter-sales", label: "Counter sales" }] },
  { key: "customer", label: "Customer", purpose: "Order status, documents and self-service for customers, in the customer portal.",
    roles: [], defaultFor: [], departments: [], domains: [], station: null, surface: "portal",
    destinations: [{ href: "/portal/self-service", label: "Customer portal" }] }
];

export const WORKSPACE_BY_KEY = Object.fromEntries(WORKSPACES.map((w) => [w.key, w])) as Record<WorkspaceKey, Workspace>;

/** The workspaces a role may open (staff app only). */
export function workspacesForRole(role: string): Workspace[] {
  return WORKSPACES.filter((w) => w.surface === "app" && w.roles.includes(role));
}

/** The default workspace: the owner's assignment when there is one the role may open, else the role default. */
export function defaultWorkspace(role: string, assigned: readonly string[] = []): Workspace | null {
  for (const key of assigned) {
    const w = WORKSPACE_BY_KEY[key as WorkspaceKey];
    if (w && w.surface === "app" && w.roles.includes(role)) return w;
  }
  return WORKSPACES.find((w) => w.defaultFor.includes(role)) ?? null;
}


export const metricSchema = z.object({
  key: z.string(), label: z.string(), area: z.string(), unit: z.string(),
  state: z.enum(["measured", "zero", "missing", "unavailable", "restricted"]),
  value: z.number().nullable(), detail: z.string().nullable(), basis: z.string(), href: z.string().startsWith("/"), as_of: z.string().nullable()
});
export type ControlTowerMetric = z.infer<typeof metricSchema>;
export const controlTowerSchema = z.object({ read_at: z.string(), metrics: z.array(metricSchema), restricted: z.boolean() });


const item = z.object({ title: z.string(), detail: z.string().nullable(), href: z.string().startsWith("/"), due: z.string().nullable(), severity: z.string().nullable() });
const section = z.object({ count: z.number().nullable(), state: z.enum(["ok", "unavailable"]), items: z.array(item), href: z.string().startsWith("/") });
export const attentionSchema = z.object({
  workspace: z.enum(WORKSPACE_KEYS), read_at: z.string(), restricted: z.boolean(),
  attention: section, assigned: section, blocked: section, overdue: section, evidence: section, approvals: section,
  next_action: item.nullable()
});
export type WorkspaceAttention = z.infer<typeof attentionSchema>;
export const mineSchema = z.object({ role: z.string(), assigned: z.array(z.enum(WORKSPACE_KEYS)), default: z.enum(WORKSPACE_KEYS).nullable() });
export const assignmentsSchema = z.object({
  rows: z.array(z.object({ user_id: z.string(), full_name: z.string().nullable(), role: z.string(), department: z.string().nullable(), workspaces: z.array(z.enum(WORKSPACE_KEYS)) })),
  total: z.number(), page: z.number()
});

const uuid = z.string().guid("Choose a person");
export const workspaceCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("mine") }).strict(),
  z.object({ command: z.literal("attention"), workspace: z.enum(WORKSPACE_KEYS) }).strict(),
  z.object({ command: z.literal("control_tower") }).strict(),
  z.object({ command: z.literal("assignments"), page: z.coerce.number().int().min(1).max(1000).optional(), search: z.string().trim().max(80).optional() }).strict(),
  z.object({ command: z.literal("assign"), user_id: uuid, workspace: z.enum(WORKSPACE_KEYS), reason: z.string().trim().min(5, "Give a reason of at least 5 characters").max(300) }).strict(),
  z.object({ command: z.literal("unassign"), user_id: uuid, workspace: z.enum(WORKSPACE_KEYS), reason: z.string().trim().min(5, "Give a reason of at least 5 characters").max(300) }).strict()
]);
export const WORKSPACE_READS = new Set(["mine", "attention", "control_tower", "assignments"]);
export const WORKSPACE_ADMINS = ["owner", "admin"] as const;
export const CONTROL_TOWER_ROLES = ["owner", "admin", "factory_manager"] as const;

const STATE_LABEL: Record<ControlTowerMetric["state"], string> = {
  measured: "Measured", zero: "Measured zero", missing: "Not recorded", unavailable: "Unavailable", restricted: "Finance roles only"
};
export const metricStateLabel = (state: ControlTowerMetric["state"]) => STATE_LABEL[state];

/** A metric as text: measured zero, data not recorded and an unavailable source never read the same. */
export function formatMetric(m: Pick<ControlTowerMetric, "state" | "value" | "unit">): string {
  if (m.state === "missing") return "Not recorded";
  if (m.state === "unavailable") return "Unavailable";
  if (m.state === "restricted") return "Finance roles only";
  const v = m.value ?? 0;
  if (m.unit === "INR") return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(v);
  if (m.unit === "%") return `${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 1 }).format(v)} %`;
  if (m.unit === "kg") return `${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(v)} kg`;
  return new Intl.NumberFormat("en-IN", { maximumFractionDigits: 1 }).format(v) + (m.unit === "count" ? "" : ` ${m.unit}`);
}
