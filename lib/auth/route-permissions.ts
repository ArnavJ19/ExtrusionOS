import type { UserRole } from "@/types/app";
import { canAccessMobileApp, canAccessMobileDestination } from "./role-experience.ts";
import { businessWorkflowForPath, isBusinessWorkflowPath } from "../navigation/business-workflows.ts";
import { canReadHubView, canUseHubAction } from "../navigation/hub-permissions.ts";

export const protectedPrefixes = [
  "/ai",
  "/analytics",
  "/automation",
  "/audit-logs",
  "/barcode",
  "/command-center",
  "/communications",
  "/compliance",
  "/crm",
  "/customers",
  "/dashboard",
  "/dealer-inventory",
  "/dealer-orders",
  "/dealers",
  "/die-intelligence",
  "/dies",
  "/dispatches",
  "/discrepancies",
  "/documents",
  "/energy",
  "/events",
  "/expenses",
  "/exports",
  "/floor",
  "/foundry",
  "/insights",
  "/inventory",
  "/invoices",
  "/maintenance",
  "/machines",
  "/mobile",
  "/notifications",
  "/ims",
  "/orders",
  "/packaging",
  "/payments",
  "/portal",
  "/production",
  "/profiles",
  "/profitability",
  "/quality",
  "/quotes",
  "/report-builder",
  "/reports",
  "/safety",
  "/scan",
  "/search",
  "/workspace",
  "/settings",
  "/shipments",
  "/systems-configurator",
  "/tasks",
  "/tenders",
  "/vendors",
];

type RoleRule = {
  prefix: string;
  roles: UserRole[];
};

const roleRules: RoleRule[] = [
  // A dealer's inventory system: what a login sees there follows its dealer and role, checked in the database.
  { prefix: "/dealers", roles: ["owner", "admin"] },
  { prefix: "/ims", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality", "viewer", "dealer_admin", "dealer_staff"] },
  { prefix: "/dealer-inventory/short-lengths", roles: ["owner", "admin", "sales_manager", "sales", "inventory_manager", "factory_manager", "production_manager", "accounts", "dealer_admin", "dealer_staff"] },
  { prefix: "/payments/collections", roles: ["owner", "admin", "accounts"] },
  // Events and communication (FS-13/48/78/86/127; roles mirror lib/comms/commands.ts and public.fs_comms).
  { prefix: "/events", roles: ["owner", "admin", "factory_manager"] },
  { prefix: "/notifications/review", roles: ["owner", "admin"] },
  { prefix: "/notifications/preferences", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "quality", "inventory_manager", "dispatch_manager", "dispatch", "sales_manager", "sales", "accounts", "viewer"] },
  { prefix: "/notifications/deliveries", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "quality", "inventory_manager", "dispatch_manager", "dispatch", "sales_manager", "sales", "accounts", "viewer"] },
  { prefix: "/communications/business", roles: ["owner", "admin", "sales_manager", "sales", "accounts"] },
  { prefix: "/reports/scheduled", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "quality", "inventory_manager", "dispatch_manager", "dispatch", "sales_manager", "sales", "accounts", "viewer"] },
  // Shop floor operation and safety (FS-33/34/35/59/60/87; roles mirror lib/floor/shop-floor.ts and public.ap_floor).
  { prefix: "/floor/labels", roles: ["owner", "admin", "factory_manager", "production_manager"] },
  { prefix: "/floor/sync", roles: ["owner", "admin", "factory_manager", "production_manager"] },
  { prefix: "/floor/adoption", roles: ["owner", "admin", "factory_manager", "production_manager"] },
  { prefix: "/floor", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "quality", "inventory_manager", "dispatch_manager", "dispatch", "sales_manager", "sales", "accounts", "viewer"] },
  { prefix: "/safety/new", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "quality", "inventory_manager", "dispatch_manager", "dispatch", "sales_manager", "sales", "accounts"] },
  { prefix: "/safety/permits/new", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "quality", "inventory_manager", "dispatch_manager", "dispatch", "sales_manager", "sales", "accounts"] },
  { prefix: "/safety/ppe", roles: ["owner", "admin", "factory_manager", "production_manager", "inventory_manager", "quality"] },
  { prefix: "/safety", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "quality", "inventory_manager", "dispatch_manager", "dispatch", "sales_manager", "sales", "accounts", "viewer"] },
  // FABLE_SUGGESTIONS Phase 4 screens (roles mirror lib/intelligence/commands; each database gateway re-checks them).
  { prefix: "/insights/otif", roles: ["owner", "admin", "sales_manager", "accounts", "factory_manager", "production_manager", "dispatch_manager"] },
  { prefix: "/insights/order-book", roles: ["owner", "admin", "sales_manager", "accounts", "factory_manager"] },
  { prefix: "/insights/metal-exposure", roles: ["owner", "admin", "accounts"] },
  { prefix: "/insights/cockpit", roles: ["owner", "admin"] },
  // Phase 12 §37–38: the intelligence framework and recommendations are for all staff; the database withholds money-bearing
  // recommendations from roles that do not read money (roles mirror private.olo_reader_roles()).
  { prefix: "/insights/intelligence", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "dispatch_manager", "dispatch", "accounts",
    "quality", "viewer", "factory_manager", "inventory_manager"] },
  // Cost, KPIs and management reporting (FS-12/74/123; roles mirror lib/fs-costing/commands and public.fs_costing / public.fs_mis).
  { prefix: "/insights/costing", roles: ["owner", "admin", "accounts"] },
  { prefix: "/insights/mis", roles: ["owner", "admin", "accounts"] },
  // FS-77: the KPI dictionary with values (finance KPIs are withheld by the database for other roles).
  { prefix: "/insights/kpis", roles: ["owner", "admin", "accounts", "sales_manager", "factory_manager", "production_manager", "quality", "dispatch_manager"] },
  // Phase 18: the canonical KPI dictionary; the same roles as KPI_ROLE_DEPARTMENTS in lib/kpi/dictionary.ts.
  { prefix: "/insights/kpis/dictionary", roles: ["owner", "admin", "accounts", "sales_manager", "factory_manager", "production_manager", "quality", "dispatch_manager", "inventory_manager"] },
  { prefix: "/production/material-plan", roles: ["owner", "admin", "factory_manager", "inventory_manager", "accounts", "production_manager"] },
  { prefix: "/production/promise", roles: ["owner", "admin", "sales_manager", "sales", "factory_manager", "production_manager"] },
  { prefix: "/production/press-planning", roles: ["owner", "admin", "factory_manager", "production_manager", "production", "quality", "inventory_manager"] },
  { prefix: "/production/wall", roles: ["owner", "admin", "factory_manager", "production_manager", "production", "quality", "viewer", "dispatch_manager", "sales_manager"] },
  { prefix: "/dies/life", roles: ["owner", "admin", "production_manager", "factory_manager", "production", "quality", "sales_manager", "accounts"] },
  { prefix: "/profiles/development", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "factory_manager", "quality", "production"] },
  { prefix: "/dashboard/kpis", roles: ["owner", "admin", "sales_manager", "production_manager", "factory_manager", "inventory_manager", "dispatch_manager", "accounts", "quality"] },
  { prefix: "/dispatches/loads", roles: ["owner", "admin", "factory_manager", "dispatch_manager", "dispatch", "production_manager", "production", "sales_manager", "sales"] },
  // Autopilot batch 7: AP-057 price checks, AP-064 delay notices, AP-079 statements, AP-003 automation quality.
  { prefix: "/vendors/purchasing/prices", roles: ["owner", "admin", "accounts", "inventory_manager", "factory_manager"] },
  { prefix: "/orders/delay-notices", roles: ["owner", "admin", "sales_manager", "sales", "factory_manager", "dispatch_manager"] },
  { prefix: "/payments/statements", roles: ["owner", "admin", "accounts"] },
  { prefix: "/settings/automation-quality", roles: ["owner", "admin", "factory_manager"] },
  // Order lifecycle orchestration (migration 20261120100000). The database rechecks every role.
  { prefix: "/settings/orchestration", roles: ["owner", "admin", "factory_manager", "production_manager"] },
  { prefix: "/production/order-book", roles: ["owner", "admin", "factory_manager", "production_manager", "production", "inventory_manager", "quality", "sales_manager", "viewer"] },
  { prefix: "/dies/preparation", roles: ["owner", "admin", "factory_manager", "production_manager", "production", "quality", "viewer"] },
  { prefix: "/tasks/orchestration", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality", "viewer"] },
  { prefix: "/quality/containment", roles: ["owner", "admin", "quality", "factory_manager", "production_manager", "production", "viewer"] },
  { prefix: "/quality/trace", roles: ["owner", "admin", "quality", "factory_manager", "production_manager", "production", "inventory_manager", "dispatch_manager", "accounts"] },
  { prefix: "/quality/reversals", roles: ["owner", "admin", "quality", "factory_manager", "production_manager", "production", "viewer"] },
  // Phase 5: the ageing team (production) and packaging (dispatch manager) follow what final QC released.
  { prefix: "/quality/final-qc", roles: ["owner", "admin", "quality", "factory_manager", "production_manager", "production", "dispatch_manager", "viewer"] },
  // Phase 6: the bundle register and trace serve QA (recalls), stores and accounts too; finished-goods receipt is
  // done by dispatch and stores; packaging release is read by QA and planning.
  { prefix: "/packaging/bundles", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "quality", "accounts", "viewer"] },
  { prefix: "/packaging/fg-transfers", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "viewer"] },
  { prefix: "/packaging/release", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "quality", "viewer"] },
  { prefix: "/foundry/remelt", roles: ["owner", "admin", "factory_manager", "production_manager", "production", "inventory_manager", "quality", "dispatch_manager", "viewer"] },
  { prefix: "/orders/lifecycle", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality", "viewer"] },
  // Phase 7: delivery monitoring serves dispatch, sales (customer follow-up), QA and accounts; complaints are worked by
  // every internal department; payment follow-up shows amounts, so finance only; the closure board is read by all staff.
  { prefix: "/dispatches/deliveries", roles: ["owner", "admin", "factory_manager", "inventory_manager", "dispatch_manager", "dispatch", "sales_manager", "sales", "accounts", "quality", "viewer"] },
  { prefix: "/quality/complaints", roles: ["owner", "admin", "quality", "factory_manager", "production_manager", "production", "sales_manager", "sales", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "viewer"] },
  { prefix: "/payments/follow-up", roles: ["owner", "admin", "accounts"] },
  { prefix: "/orders/closure", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality", "viewer"] },
  // Phase 8: the exception register is read by every internal department; each acts on its own records.
  { prefix: "/orders/exceptions", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality", "viewer"] },
  { prefix: "/vendors/purchasing", roles: ["owner", "admin", "accounts", "inventory_manager"] },
  { prefix: "/tasks/changes", roles: ["owner", "admin", "sales_manager", "production_manager", "factory_manager", "inventory_manager", "dispatch_manager", "quality", "accounts"] },
  { prefix: "/customers/portal-responses", roles: ["owner", "admin", "sales_manager", "sales"] },
  { prefix: "/customers/service", roles: ["owner", "admin", "sales_manager", "sales", "accounts", "quality"] },
  { prefix: "/production/usage", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "accounts"] },
  { prefix: "/production/metal-balance", roles: ["owner", "admin", "factory_manager", "production_manager", "production", "inventory_manager", "quality", "accounts", "dispatch_manager", "dispatch", "viewer"] },
  { prefix: "/production/metal-trace", roles: ["owner", "admin", "factory_manager", "production_manager", "production", "inventory_manager", "quality", "accounts", "dispatch_manager", "dispatch", "viewer"] },
  { prefix: "/production/cutting/rules", roles: ["owner", "admin", "production_manager", "quality"] },
  // AP-013: the scrap yard (stores) records monthly weighings against derived scrap.
  { prefix: "/production/scrap-standards", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "inventory_manager"] },
  // AP-016: QC records in-process samples; supervisors see sampling compliance on their jobs.
  { prefix: "/quality/samples", roles: ["owner", "admin", "quality", "factory_manager", "production_manager", "production"] },
  // Autopilot batch 8: mill certificates are read by stores and the plant head as well as quality; control charts by the plant and quality.
  { prefix: "/quality/certificates", roles: ["owner", "admin", "quality", "factory_manager", "production_manager", "inventory_manager"] },
  { prefix: "/quality/spc", roles: ["owner", "admin", "quality", "factory_manager", "production_manager"] },
  { prefix: "/vendors/comparisons", roles: ["owner", "admin", "accounts"] },
  // Phase 11 §35/§36: payment releases (public.commercial_control_command re-checks the finance roles).
  { prefix: "/vendors/payment-releases", roles: ["owner", "admin", "accounts"] },
  // Autopilot batch 3 (order-to-cash): credit holds, draft jobs, invoice drafts, GST rules, bank matching, reminders.
  { prefix: "/orders/credit", roles: ["owner", "admin", "accounts", "sales_manager", "sales"] },
  { prefix: "/production/drafts", roles: ["owner", "admin", "production_manager", "factory_manager", "sales_manager"] },
  { prefix: "/invoices/drafts", roles: ["owner", "admin", "accounts"] },
  // FS-24: dispatch follows e-way bills here; returns stay with accounts. FS-58: borrowed job-work metal.
  { prefix: "/invoices/gst-queue", roles: ["owner", "admin", "accounts", "dispatch_manager", "dispatch"] },
  { prefix: "/invoices/gst-returns", roles: ["owner", "admin", "accounts"] },
  { prefix: "/inventory/customer-metal/borrows/new", roles: ["owner", "admin", "inventory_manager", "factory_manager", "production_manager"] },
  { prefix: "/inventory/customer-metal", roles: ["owner", "admin", "inventory_manager", "factory_manager", "production_manager", "accounts", "quality"] },
  { prefix: "/invoices/tax-rules", roles: ["owner", "admin", "accounts"] },
  { prefix: "/payments/bank", roles: ["owner", "admin", "accounts"] },
  { prefix: "/payments/reminders", roles: ["owner", "admin", "accounts"] },
  { prefix: "/settings/data/duplicates", roles: ["owner", "admin", "accounts", "sales_manager"] },
  // Autopilot batch 4 (dispatch and compliance): loading by scan, gate, labels, ready list, packing, e-way bills, freight, Tally.
  { prefix: "/dispatches/loading", roles: ["owner", "admin", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager"] },
  { prefix: "/dispatches/gate", roles: ["owner", "admin", "factory_manager", "dispatch_manager", "dispatch", "accounts", "inventory_manager"] },
  { prefix: "/dispatches/labels", roles: ["owner", "admin", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager"] },
  { prefix: "/dispatches/ready", roles: ["owner", "admin", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "sales_manager", "sales", "accounts", "production_manager"] },
  { prefix: "/dispatches/packing", roles: ["owner", "admin", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "sales_manager", "quality", "production_manager"] },
  { prefix: "/dispatches/eway", roles: ["owner", "admin", "accounts", "dispatch_manager", "dispatch"] },
  { prefix: "/dispatches/freight", roles: ["owner", "admin", "dispatch_manager", "dispatch", "factory_manager", "sales_manager", "sales", "accounts"] },
  { prefix: "/invoices/tally", roles: ["owner", "admin", "accounts"] },
  // Autopilot batch 5: floor prices are internal to sales and the owner.
  { prefix: "/quotes/floors", roles: ["owner", "admin", "sales_manager", "sales"] },
  // Autopilot batch 9: rate cards and WhatsApp enquiries (sales), scrap sales (foundry, stores, accounts), weight-difference
  // notes, the cash forecast (owner and accounts), shift registers (production), bundle weights (dispatch and quality).
  { prefix: "/quotes/rate-cards", roles: ["owner", "admin", "sales_manager", "sales", "accounts"] },
  { prefix: "/quotes/enquiries", roles: ["owner", "admin", "sales_manager", "sales"] },
  { prefix: "/foundry/scrap-sales", roles: ["owner", "admin", "accounts", "factory_manager", "inventory_manager", "production_manager"] },
  // Foundry scrap receiving: the floor receives, accounts add the bill (receipts and requests are shared; metal bills are accounts only).
  { prefix: "/foundry/scrap/receive", roles: ["owner", "admin", "production_manager", "production", "factory_manager"] },
  { prefix: "/foundry/scrap/types", roles: ["owner", "admin", "production_manager", "production", "factory_manager"] },
  { prefix: "/foundry/scrap/receipts", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "accounts"] },
  { prefix: "/foundry/scrap/requests", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "accounts"] },
  { prefix: "/foundry/metal-finance", roles: ["owner", "admin", "accounts"] },
  { prefix: "/invoices/weight-notes", roles: ["owner", "admin", "accounts", "sales_manager", "sales", "dispatch_manager"] },
  { prefix: "/payments/cash-forecast", roles: ["owner", "admin", "accounts"] },
  { prefix: "/production/registers", roles: ["owner", "admin", "factory_manager", "production_manager", "production"] },
  { prefix: "/dispatches/bundles/weights", roles: ["owner", "admin", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "quality"] },
  // Autopilot batch 10: press meter readings, press crew, coating runs, combined cut patterns, make-to-stock runs and
  // equivalent-profile shortages.
  { prefix: "/energy/press-meters", roles: ["owner", "admin", "factory_manager", "production_manager", "production", "accounts"] },
  { prefix: "/production/crew", roles: ["owner", "admin", "factory_manager", "production_manager", "production", "quality"] },
  { prefix: "/production/finishing/coating-runs", roles: ["owner", "admin", "factory_manager", "production_manager", "production", "quality", "dispatch_manager"] },
  { prefix: "/production/cutting/combine", roles: ["owner", "admin", "factory_manager", "production_manager", "production"] },
  { prefix: "/production/capacity/stock-runs", roles: ["owner", "admin", "factory_manager", "production_manager", "sales_manager", "inventory_manager"] },
  { prefix: "/orders/equivalents", roles: ["owner", "admin", "sales_manager", "sales", "quality", "production_manager", "factory_manager", "inventory_manager"] },
  { prefix: "/settings/access", roles: ["owner", "admin"] },
  // AP-007: stores, accounts and the plant head load and sign off their own opening sections.
  { prefix: "/settings/data/cutover", roles: ["owner", "admin", "accounts", "inventory_manager", "factory_manager", "production_manager", "sales_manager"] },
  { prefix: "/settings", roles: ["owner", "admin"] },
  // Phase 13 §40–42: My workspace for every staff role (each workspace rechecks the role); the control tower for management;
  // workspace assignment for owner and admin.
  { prefix: "/workspace", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality", "viewer"] },
  { prefix: "/insights/control-tower", roles: ["owner", "admin", "factory_manager"] },
  { prefix: "/settings/workspaces", roles: ["owner", "admin"] },
  { prefix: "/dashboard", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality", "viewer", "dealer_admin", "dealer_staff"] },
  { prefix: "/audit-logs", roles: ["owner", "admin", "viewer"] },
  { prefix: "/command-center", roles: ["owner", "admin"] },
  { prefix: "/automation", roles: ["owner", "admin"] },
  { prefix: "/barcode", roles: ["owner", "admin", "production_manager", "dispatch_manager"] },
  { prefix: "/energy", roles: ["owner", "admin", "production_manager"] },
  { prefix: "/maintenance", roles: ["owner", "admin", "production_manager"] },
  // Phase 12 §39: AI governance (public.intelligence_command re-checks owner/admin).
  { prefix: "/ai/governance", roles: ["owner", "admin"] },
  { prefix: "/ai/factory-assistant", roles: ["owner", "admin", "sales_manager", "sales", "accounts", "factory_manager", "production_manager", "quality"] },
  { prefix: "/ai", roles: ["owner", "admin", "sales_manager", "sales"] },
  { prefix: "/crm", roles: ["owner", "admin", "sales_manager", "sales"] },
  { prefix: "/communications", roles: ["owner", "admin", "sales_manager", "sales"] },
  { prefix: "/reports", roles: ["owner", "admin", "sales_manager", "accounts"] },
  // AP-044: one Insights entry point; each linked report keeps its own access rule.
  { prefix: "/insights", roles: ["owner", "admin", "sales_manager", "accounts"] },
  { prefix: "/analytics", roles: ["owner", "admin", "sales_manager", "accounts"] },
  { prefix: "/report-builder", roles: ["owner", "admin", "sales_manager", "accounts"] },
  { prefix: "/profitability", roles: ["owner", "admin", "accounts"] },
  { prefix: "/compliance/renewals", roles: ["owner", "admin", "quality", "sales_manager", "sales", "accounts", "production_manager",
    "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "viewer"] },
  { prefix: "/compliance", roles: ["owner", "admin", "quality"] },
  { prefix: "/tenders", roles: ["owner", "admin", "sales_manager"] },
  { prefix: "/exports", roles: ["owner", "admin", "sales_manager", "dispatch_manager"] },
  { prefix: "/die-intelligence", roles: ["owner", "admin", "production_manager", "quality"] },
  { prefix: "/expenses", roles: ["owner", "admin", "accounts", "viewer"] },
  { prefix: "/invoices", roles: ["owner", "admin", "accounts", "viewer"] },
  { prefix: "/payments", roles: ["owner", "admin", "accounts", "viewer"] },
  { prefix: "/documents/intelligence", roles: ["owner", "admin", "sales_manager", "production_manager", "quality"] },
  { prefix: "/documents", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality", "viewer"] },
  { prefix: "/customers/projects", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "factory_manager", "dispatch_manager", "dispatch", "accounts", "viewer"] },
  { prefix: "/customers", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "factory_manager", "dispatch_manager", "accounts", "viewer"] },
  { prefix: "/profiles", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "inventory_manager", "quality", "viewer"] },
  { prefix: "/dies", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "quality", "viewer"] },
  { prefix: "/quotes", roles: ["owner", "admin", "sales_manager", "sales", "accounts", "viewer"] },
  { prefix: "/systems-configurator", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "inventory_manager", "accounts", "viewer"] },
  { prefix: "/machines", roles: ["owner", "admin", "production_manager", "production", "viewer"] },
  { prefix: "/tasks", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality", "viewer", "dealer_admin", "dealer_staff"] },
  { prefix: "/orders", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality", "viewer"] },
  { prefix: "/production/handover", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "quality", "dispatch_manager", "viewer"] },
  { prefix: "/production", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "viewer"] },
  { prefix: "/foundry/reconciliation", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "quality", "inventory_manager", "accounts", "viewer"] },
  { prefix: "/foundry/instruments", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "quality", "inventory_manager", "dispatch_manager", "dispatch"] },
  { prefix: "/foundry/scrap", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "quality", "inventory_manager", "viewer"] },
  { prefix: "/foundry", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "quality", "inventory_manager", "viewer"] },
  { prefix: "/packaging", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "viewer"] },
  { prefix: "/quality/alloy-specifications", roles: ["owner", "admin", "quality", "factory_manager", "production_manager", "production", "inventory_manager"] },
  { prefix: "/quality", roles: ["owner", "admin", "production_manager", "quality", "viewer"] },
  { prefix: "/inventory/stock-balances", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "inventory_manager", "dispatch_manager", "dispatch", "dealer_admin", "dealer_staff"] },
  { prefix: "/inventory/billet-reconciliation", roles: ["owner", "admin", "inventory_manager", "factory_manager", "production_manager", "quality"] },
  { prefix: "/inventory", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "dispatch_manager", "inventory_manager", "viewer", "dealer_admin", "dealer_staff"] },
  { prefix: "/dealer-inventory", roles: ["owner", "admin", "sales_manager", "factory_manager", "inventory_manager", "viewer", "dealer_admin", "dealer_staff"] },
  { prefix: "/vendors", roles: ["owner", "admin", "sales_manager", "production_manager", "accounts", "viewer"] },
  { prefix: "/shipments", roles: ["owner", "admin", "sales_manager", "sales", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "viewer"] },
  { prefix: "/dispatches", roles: ["owner", "admin", "sales_manager", "sales", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "viewer"] },
  { prefix: "/dealer-orders", roles: ["owner", "admin", "sales_manager", "sales", "factory_manager", "inventory_manager", "dealer_admin", "dealer_staff"] },
  { prefix: "/discrepancies", roles: ["owner", "admin", "factory_manager", "inventory_manager", "dealer_admin", "dealer_staff"] },
  { prefix: "/notifications", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality", "viewer", "dealer_admin", "dealer_staff"] },
  { prefix: "/search", roles: ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality", "viewer", "dealer_admin", "dealer_staff"] },
  { prefix: "/portal", roles: ["owner", "admin", "dealer_admin", "dealer_staff"] },
];

const dealerAllowedPrefixes = [
  "/ims",
  "/dashboard",
  "/tasks",
  "/inventory",
  "/dealer-inventory",
  "/dealer-orders",
  "/discrepancies",
  "/portal",
  "/notifications",
  "/search",
];

function startsWithPrefix(pathname: string, prefix: string) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function matchingRule(pathname: string) {
  return [...roleRules]
    .sort((a, b) => b.prefix.length - a.prefix.length)
    .find((rule) => startsWithPrefix(pathname, rule.prefix));
}

function dealerRouteAllowed(pathname: string) {
  return dealerAllowedPrefixes.some((prefix) => startsWithPrefix(pathname, prefix));
}

export function isProtectedPath(pathname: string) {
  return protectedPrefixes.some((prefix) => startsWithPrefix(pathname, prefix));
}

export function hasRouteAccess(pathname: string, role: UserRole) {
  if (isBusinessWorkflowPath(pathname)) {
    if (role === "dealer_admin" || role === "dealer_staff") return false;
    const workflow = businessWorkflowForPath(pathname);
    if (!workflow) return true;
    return pathname.endsWith("/new")
      ? workflow.actions.some(action => canUseHubAction(workflow.hub, role, action))
      : canReadHubView(workflow.hub, role, workflow.view);
  }
  if (role === "factory_manager" && /^\/quality\/(new|[a-f0-9-]{36}(\/edit)?)$/i.test(pathname)) return true;
  if (/^\/dispatches\/[^/]+\/returns$/.test(pathname)) return ["owner", "admin", "quality", "inventory_manager", "dispatch_manager", "accounts"].includes(role);
  if (startsWithPrefix(pathname, "/mobile/jobs")) return canAccessMobileDestination(role, "jobs");
  if (startsWithPrefix(pathname, "/mobile/scan")) return canAccessMobileDestination(role, "scan");
  if (startsWithPrefix(pathname, "/mobile/dispatch")) return canAccessMobileDestination(role, "dispatch");
  if (startsWithPrefix(pathname, "/mobile/quality")) return canAccessMobileDestination(role, "quality");
  if (startsWithPrefix(pathname, "/mobile/tasks")) return canAccessMobileDestination(role, "tasks");
  if (startsWithPrefix(pathname, "/mobile")) return canAccessMobileApp(role);
  if (startsWithPrefix(pathname, "/scan")) return canAccessMobileDestination(role, "scan");

  if (role === "dealer_admin" || role === "dealer_staff") {
    if (!dealerRouteAllowed(pathname)) return false;
    const dealerRule = matchingRule(pathname);
    return dealerRule ? dealerRule.roles.includes(role) : true;
  }
  const rule = matchingRule(pathname);
  if (!rule) return false;
  return rule.roles.includes(role);
}
