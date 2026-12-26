import { z } from "zod";
import type { UserRole } from "../../types/app.ts";

export const KPI_IDS = [
  "order_value", "orders_created", "active_orders", "delayed_orders", "quotes_issued", "quote_conversion",
  "planned_kg", "completed_kg", "plan_attainment", "held_jobs", "shipped_kg", "dispatch_on_time",
  "unbilled_dispatches", "shipment_evidence_gaps", "quality_pass", "quality_rework", "low_stock", "out_of_stock",
  "invoiced_gross", "invoiced_net", "collections_net", "receivables", "overdue_receivables", "overdue_invoices",
  "runtime_hours", "downtime_hours", "energy_kwh", "open_meter_runs",
] as const;
export type KpiId = typeof KPI_IDS[number];
type Domain = "sales" | "orders" | "production" | "dispatch" | "quality" | "stock" | "cash" | "machine";
export type KpiDefinition = {
  id: KpiId; label: string; domain: Domain; unit: "INR" | "kg" | "%" | "count" | "hours" | "kWh";
  scope: "period" | "current"; better: "higher" | "lower" | "neutral"; definition: string; action: string; href: string;
  trend?: boolean;
};

export const KPI_CATALOGUE: readonly KpiDefinition[] = [
  { id: "order_value", label: "Order intake", domain: "sales", unit: "INR", scope: "period", better: "higher", definition: "Value of non-cancelled, undeleted orders dated in the selected period. Bookings are separate from invoices and cash.", action: "Review accepted orders", href: "/orders/database", trend: true },
  { id: "orders_created", label: "Orders received", domain: "sales", unit: "count", scope: "period", better: "higher", definition: "Number of non-cancelled, undeleted orders dated in the selected period.", action: "Open order database", href: "/orders/database", trend: true },
  { id: "active_orders", label: "Active orders", domain: "orders", unit: "count", scope: "current", better: "neutral", definition: "Current undeleted orders outside delivered, closed and cancelled stages. This is a live balance, even for a past reporting period.", action: "Review active orders", href: "/orders" },
  { id: "delayed_orders", label: "Delayed orders", domain: "orders", unit: "count", scope: "current", better: "lower", definition: "Active orders with an expected dispatch date before today's Indian business date. Orders without a promised date are excluded.", action: "Resolve delivery blockers", href: "/orders" },
  { id: "quotes_issued", label: "Issued quotation cohort", domain: "sales", unit: "count", scope: "period", better: "neutral", definition: "Quotations dated in the period whose current state is beyond draft or internal review; deleted quotations are excluded.", action: "Follow up quotations", href: "/quotes/database", trend: true },
  { id: "quote_conversion", label: "Quotation conversion", domain: "sales", unit: "%", scope: "period", better: "higher", definition: "Currently converted quotations divided by the issued quotation cohort dated in this period. This cohort can mature later; it is not a historical conversion snapshot.", action: "Review quotation follow-up", href: "/quotes" },
  { id: "planned_kg", label: "Planned production", domain: "production", unit: "kg", scope: "period", better: "neutral", definition: "Planned kg of non-cancelled jobs whose planned date is in the period. Missing planned quantities keep the total unavailable.", action: "Review production plan", href: "/production/capacity", trend: true },
  { id: "completed_kg", label: "Completed production", domain: "production", unit: "kg", scope: "period", better: "higher", definition: "Recorded actual kg of jobs completed in the period. Throughput is separate from QC-accepted output and same-cohort plan attainment.", action: "Review production output", href: "/production/database", trend: true },
  { id: "plan_attainment", label: "Production plan attainment", domain: "production", unit: "%", scope: "period", better: "higher", definition: "Actual kg completed by the period end from jobs planned in that same period, divided by their planned kg. A zero plan has no rate.", action: "Resolve production shortfall", href: "/production/capacity" },
  { id: "held_jobs", label: "Production jobs on hold", domain: "production", unit: "count", scope: "current", better: "lower", definition: "Current jobs recorded as on hold. A reporting-date filter does not reconstruct historical holds.", action: "Review readiness and holds", href: "/production" },
  { id: "shipped_kg", label: "Shipped aluminium", domain: "dispatch", unit: "kg", scope: "period", better: "higher", definition: "Net packing-ledger kg of activated shipments physically dispatched in the period; pending, returned and damaged shipments are excluded.", action: "Review dispatch evidence", href: "/dispatches/database", trend: true },
  { id: "dispatch_on_time", label: "On-time dispatch", domain: "dispatch", unit: "%", scope: "period", better: "higher", definition: "Verified activated shipments dispatched by the order's promised date divided by verified activated shipments with a promised date. Indian business dates are used.", action: "Review dispatch delays", href: "/dispatches" },
  { id: "unbilled_dispatches", label: "Dispatched, awaiting invoice", domain: "dispatch", unit: "count", scope: "current", better: "lower", definition: "Verified activated dispatches without a live issued invoice; returned and damaged shipments are excluded. Eligibility still requires finance review.", action: "Review invoice eligibility", href: "/invoices/eligibility" },
  { id: "shipment_evidence_gaps", label: "Unresolved shipment evidence", domain: "dispatch", unit: "count", scope: "current", better: "lower", definition: "Activated dispatch records missing the actual movement timestamp or a positive packing-ledger quantity. Their shipment totals are excluded.", action: "Reconcile shipment records", href: "/dispatches" },
  { id: "quality_pass", label: "QC decision pass rate", domain: "quality", unit: "%", scope: "period", better: "higher", definition: "Approved inspection decisions divided by approved, rejected and rework decisions dated in the period. Count-based; not first-pass yield or accepted-kg recovery.", action: "Review inspection results", href: "/quality" },
  { id: "quality_rework", label: "Rework decisions", domain: "quality", unit: "count", scope: "period", better: "lower", definition: "Inspection decisions currently marked rework whose inspection date falls in the period. Later dispositions can change this cohort.", action: "Review rework follow-up", href: "/quality", trend: true },
  { id: "low_stock", label: "Items at reorder level", domain: "stock", unit: "count", scope: "current", better: "lower", definition: "Active inventory items with a positive reorder level and current stock at or below that level. Different stock units are counted, never added.", action: "Review stock and replenishment", href: "/inventory" },
  { id: "out_of_stock", label: "Items out of stock", domain: "stock", unit: "count", scope: "current", better: "lower", definition: "Active inventory items with a recorded current stock at or below zero. Missing stock observations are reported separately.", action: "Review stock shortages", href: "/inventory" },
  { id: "invoiced_gross", label: "Gross invoiced", domain: "cash", unit: "INR", scope: "period", better: "higher", definition: "Issued invoice grand totals dated in the period, including credited invoices; drafts and cancelled invoices are excluded.", action: "Review issued invoices", href: "/invoices/database", trend: true },
  { id: "invoiced_net", label: "Net billed", domain: "cash", unit: "INR", scope: "period", better: "higher", definition: "Gross issued invoice totals less issued credit notes dated in the period. This is billing, not profit or cash received.", action: "Review invoices and credits", href: "/invoices", trend: true },
  { id: "collections_net", label: "Net cash collections", domain: "cash", unit: "INR", scope: "period", better: "higher", definition: "Posted paid receipts less paid refunds dated in the period. Credit-note adjustments are excluded from cash.", action: "Review recorded receipts", href: "/payments/receipts", trend: true },
  { id: "receivables", label: "Outstanding receivables", domain: "cash", unit: "INR", scope: "current", better: "lower", definition: "Current positive balances of live generated, sent, partially paid and overdue invoices. This is not a reconstructed historical balance.", action: "Review collections", href: "/payments" },
  { id: "overdue_receivables", label: "Overdue receivables", domain: "cash", unit: "INR", scope: "current", better: "lower", definition: "Positive current open-invoice balances due before today's Indian business date. Undated invoices are excluded from overdue classification.", action: "Prioritise overdue collections", href: "/invoices" },
  { id: "overdue_invoices", label: "Overdue invoices", domain: "cash", unit: "count", scope: "current", better: "lower", definition: "Current live open invoices with a positive balance and a due date before today's Indian business date.", action: "Review overdue invoices", href: "/invoices" },
  { id: "runtime_hours", label: "Recorded machine runtime", domain: "machine", unit: "hours", scope: "period", better: "neutral", definition: "Recorded runtime hours of closed meter runs stopped in the period. No run observations means not captured; not scheduled utilisation or OEE.", action: "Review machine observations", href: "/production/usage", trend: true },
  { id: "downtime_hours", label: "Recorded machine downtime", domain: "machine", unit: "hours", scope: "period", better: "lower", definition: "Recorded paused hours of closed meter runs stopped in the period. Whole runs are assigned to their stop date; missing stops are excluded.", action: "Investigate machine waiting", href: "/production/usage", trend: true },
  { id: "energy_kwh", label: "Measured machine energy", domain: "machine", unit: "kWh", scope: "period", better: "neutral", definition: "Verified kWh of closed meter runs stopped in the period. No machine-to-job allocation or energy-per-kg inference is made.", action: "Review meter evidence", href: "/production/usage", trend: true },
  { id: "open_meter_runs", label: "Unclosed meter runs", domain: "machine", unit: "count", scope: "current", better: "lower", definition: "Current running, paused or review-required meter runs. Runtime and consumption remain incomplete until resolved.", action: "Complete meter observations", href: "/production/usage" },
];

const ROLE_DOMAINS: Partial<Record<UserRole, readonly Domain[]>> = {
  owner: ["sales", "orders", "production", "dispatch", "quality", "stock", "cash", "machine"],
  admin: ["sales", "orders", "production", "dispatch", "quality", "stock", "cash", "machine"],
  sales_manager: ["sales", "orders", "dispatch"],
  production_manager: ["orders", "production", "quality", "stock", "machine"],
  factory_manager: ["orders", "production", "dispatch", "stock", "machine"],
  inventory_manager: ["orders", "dispatch", "stock"], dispatch_manager: ["orders", "dispatch"],
  accounts: ["orders", "dispatch", "cash", "machine"], quality: ["orders", "quality"],
};
export const canUseKpiWorkspace = (role: UserRole) => Boolean(ROLE_DOMAINS[role]);
export const allowedKpis = (role: UserRole) => KPI_CATALOGUE.filter(kpi => ROLE_DOMAINS[role]?.includes(kpi.domain));

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const d = new Date(value + "T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}, "Use a valid calendar date.");
export const kpiRequestSchema = z.object({ from: dateSchema, through: dateSchema }).strict().refine(value => {
  const days = (Date.parse(value.through) - Date.parse(value.from)) / 86_400_000;
  return days >= 0 && days < 92;
}, "Choose between one and 92 reporting days.");
const nullableNumber = z.number().finite().nullable();
export const kpiMetricSchema = z.object({ value: nullableNumber, previous: nullableNumber, numerator: nullableNumber, denominator: nullableNumber, missing: z.number().int().nonnegative() }).strict();
export const kpiSnapshotSchema = z.object({
  version: z.literal("20261030"), companyId: z.string().guid(), generatedAt: z.string().datetime({ offset: true }),
  from: dateSchema, through: dateSchema, previousFrom: dateSchema, previousThrough: dateSchema, today: dateSchema,
  metrics: z.partialRecord(z.enum(KPI_IDS), kpiMetricSchema),
  series: z.array(z.object({ date: dateSchema, values: z.partialRecord(z.enum(KPI_IDS), nullableNumber) }).strict()).max(92),
  stages: z.array(z.object({ stage: z.string().max(80), count: z.number().int().nonnegative() }).strict()).max(50),
}).strict();
export type KpiSnapshot = z.infer<typeof kpiSnapshotSchema>;
export type KpiMetric = z.infer<typeof kpiMetricSchema>;

export function verifyKpiSnapshot(raw: unknown, companyId: string, role: UserRole, request: { from: string; through: string }, now = new Date()): KpiSnapshot | null {
  const result = kpiSnapshotSchema.safeParse(raw);
  if (!result.success) return null;
  const data = result.data;
  const age = now.getTime() - Date.parse(data.generatedAt);
  const days = (Date.parse(request.through) - Date.parse(request.from)) / 86_400_000 + 1;
  const previousThrough = shiftDate(request.from, -1), previousFrom = shiftDate(request.from, -days);
  const ids = new Set(allowedKpis(role).map(kpi => kpi.id));
  if (!ids.size || data.companyId !== companyId || data.from !== request.from || data.through !== request.through || age < -60_000 || age > 900_000 || data.previousFrom !== previousFrom || data.previousThrough !== previousThrough || data.series.length !== days) return null;
  if (Object.keys(data.metrics).length !== ids.size || Object.keys(data.metrics).some(key => !ids.has(key as KpiId))) return null;
  if (data.series.some((point, index) => point.date !== shiftDate(request.from, index) || Object.keys(point.values).some(key => !ids.has(key as KpiId) || !KPI_CATALOGUE.find(kpi => kpi.id === key)?.trend))) return null;
  return data;
}

export function shiftDate(value: string, days: number): string {
  return new Date(Date.parse(value + "T00:00:00Z") + days * 86_400_000).toISOString().slice(0, 10);
}
export function reportingPeriod(preset: "mtd" | "7d" | "30d" | "last_month", today: string) {
  if (preset === "last_month") {
    const through = shiftDate(today.slice(0, 7) + "-01", -1);
    return { from: through.slice(0, 7) + "-01", through };
  }
  return { from: preset === "mtd" ? today.slice(0, 7) + "-01" : shiftDate(today, preset === "7d" ? -6 : -29), through: today };
}

export type PersonalTarget = { value: number; direction: "at_least" | "at_most" };
export function targetStatus(metric: KpiMetric, target?: PersonalTarget) {
  if (metric.value === null || metric.missing > 0) return "incomplete";
  if (!target) return "no_target";
  return (target.direction === "at_least" ? metric.value >= target.value : metric.value <= target.value) ? "met" : "attention";
}
export function metricChange(definition: KpiDefinition, metric: KpiMetric) {
  if (definition.scope === "current" || metric.value === null || metric.previous === null || metric.missing) return null;
  const delta = metric.value - metric.previous;
  return { delta, kind: definition.unit === "%" ? "points" as const : "absolute" as const, favourable: definition.better === "neutral" || delta === 0 ? null : definition.better === "higher" ? delta > 0 : delta < 0 };
}

export function formatKpiValue(value: number | null, unit: KpiDefinition["unit"]): string {
  if (value === null) return "Not captured";
  const number = new Intl.NumberFormat("en-IN", { maximumFractionDigits: unit === "count" ? 0 : 2 }).format(value);
  return unit === "INR" ? `\u20B9${number}` : unit === "count" ? number : `${number}${unit === "%" ? "%" : ` ${unit}`}`;
}

export function kpiCsv(snapshot: KpiSnapshot, widgets: readonly KpiId[], name: string): string {
  const cell = (value: unknown) => {
    let text = value == null ? "" : String(value);
    if (typeof value === "string" && /^[\s]*[=+@\-]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  const rows: unknown[][] = [["Dashboard", name], ["Period from", snapshot.from], ["Period through", snapshot.through],
    ["Previous from", snapshot.previousFrom], ["Previous through", snapshot.previousThrough], ["Generated at", snapshot.generatedAt],
    ["KPI", "Unit", "Scope", "Value", "Previous", "Numerator", "Denominator", "Missing source records", "Definition"]];
  for (const id of [...new Set(widgets)]) {
    const metric = snapshot.metrics[id], definition = KPI_CATALOGUE.find(kpi => kpi.id === id);
    if (metric && definition) rows.push([definition.label, definition.unit, definition.scope === "current" ? "Current balance" : "Selected period",
      metric.value, metric.previous, metric.numerator, metric.denominator, metric.missing, definition.definition]);
  }
  return rows.map(row => row.map(cell).join(",")).join("\r\n");
}

const targetSchema = z.object({ value: z.number().finite().min(0).max(1e15), direction: z.enum(["at_least", "at_most"]) }).strict();
export const personalDashboardSchema = z.object({
  id: z.string().guid(), name: z.string().trim().min(1).max(60),
  widgets: z.array(z.enum(KPI_IDS)).min(1).max(12).refine(ids => new Set(ids).size === ids.length),
  targets: z.partialRecord(z.enum(KPI_IDS), targetSchema),
}).strict();
export type PersonalDashboard = z.infer<typeof personalDashboardSchema>;
export const dashboardPreferencesSchema = z.object({ version: z.literal(1), dashboards: z.array(personalDashboardSchema).max(8) }).strict();
export const kpiPreferenceKey = (companyId: string, userId: string) => `extrusionos:kpi:v1:${companyId}:${userId}`;
export function readPersonalDashboards(storage: Pick<Storage, "getItem"> | null, key: string, role: UserRole): PersonalDashboard[] {
  try {
    const raw = storage?.getItem(key);
    if (!raw || raw.length > 100_000) return [];
    const result = dashboardPreferencesSchema.safeParse(JSON.parse(raw));
    if (!result.success) return [];
    const ids = new Set(allowedKpis(role).map(kpi => kpi.id));
    const seen = new Set<string>();
    return result.data.dashboards.flatMap(dashboard => {
      if (seen.has(dashboard.id)) return [];
      seen.add(dashboard.id);
      const widgets = dashboard.widgets.filter(id => ids.has(id));
      const targets = Object.fromEntries(Object.entries(dashboard.targets).filter(([id]) => widgets.includes(id as KpiId)));
      return widgets.length ? [{ ...dashboard, widgets, targets }] : [];
    });
  } catch { return []; }
}
export function writePersonalDashboards(storage: Pick<Storage, "setItem"> | null, key: string, dashboards: PersonalDashboard[]): boolean {
  try {
    const value = dashboardPreferencesSchema.parse({ version: 1, dashboards });
    storage?.setItem(key, JSON.stringify(value));
    return Boolean(storage);
  } catch { return false; }
}

export const DASHBOARD_PRESETS = [
  { id: "overview", name: "Business overview", description: "Bookings, delivery, production and collections at a glance.", widgets: ["order_value", "completed_kg", "shipped_kg", "collections_net", "delayed_orders", "held_jobs", "overdue_receivables", "low_stock"] },
  { id: "production", name: "Production & machine time", description: "Compare output with its plan and investigate recorded waiting.", widgets: ["planned_kg", "completed_kg", "plan_attainment", "held_jobs", "runtime_hours", "downtime_hours", "energy_kwh", "open_meter_runs"] },
  { id: "dispatch", name: "Dispatch & delivery", description: "Track physical shipments, evidence and work awaiting billing.", widgets: ["shipped_kg", "dispatch_on_time", "delayed_orders", "unbilled_dispatches", "shipment_evidence_gaps", "active_orders"] },
  { id: "quality_stock", name: "Quality & stock", description: "Investigate rework and shortages before they interrupt an order.", widgets: ["quality_pass", "quality_rework", "low_stock", "out_of_stock", "held_jobs"] },
  { id: "sales", name: "Sales & order book", description: "Review order intake, quotation follow-up and delivery commitments.", widgets: ["order_value", "orders_created", "quotes_issued", "quote_conversion", "active_orders", "delayed_orders"] },
  { id: "cash", name: "Cash & receivables", description: "Keep bookings, billing, cash and overdue balances distinct.", widgets: ["invoiced_gross", "invoiced_net", "collections_net", "receivables", "overdue_receivables", "overdue_invoices", "unbilled_dispatches"] },
] satisfies { id: string; name: string; description: string; widgets: KpiId[] }[];
