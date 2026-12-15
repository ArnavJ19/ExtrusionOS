import { z } from "zod";

/** Phase 12 §37–39: one operational intelligence framework, deterministic recommendations, AI governance. */
const optional = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((value) => (value === "" || value === null ? undefined : value), schema.optional());
const page = optional(z.coerce.number().int().min(1).max(1000));

export const INTELLIGENCE_READERS = ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "dispatch_manager", "dispatch", "accounts",
  "quality", "viewer", "factory_manager", "inventory_manager"] as const;
export const GOVERNANCE_ROLES = ["owner", "admin"] as const;

export const INTELLIGENCE_DOMAINS = ["sales", "customer", "commercial", "metal", "planning", "foundry", "production", "quality", "die", "inventory", "procurement",
  "financial", "maintenance", "energy", "management"] as const;
export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export const RECOMMENDATION_KINDS = ["orders_likely_delayed", "material_shortages", "unprotected_metal_exposure", "low_margin_quotations", "abnormal_recovery",
  "excessive_scrap", "abnormal_energy", "die_failure_rate", "unusual_downtime", "repeated_quality_failures", "stock_discrepancies", "idle_capacity",
  "stagnant_inventory", "overdue_receivables", "broken_payment_promises", "supplier_delivery_risk", "customer_dissatisfaction", "unresolved_handoffs"] as const;
/** Recommendations that carry money; the database returns them only to owner, admin and accounts. */
export const MONEY_KINDS = ["unprotected_metal_exposure", "low_margin_quotations", "overdue_receivables", "broken_payment_promises"] as const;

const int = (min: number, max: number, label: string) => z.coerce.number({ error: `Enter ${label}` }).int(`${label} must be a whole number`).min(min, `${label}: ${min} to ${max}`).max(max, `${label}: ${min} to ${max}`);
const dec = (min: number, max: number, label: string) => z.coerce.number({ error: `Enter ${label}` }).min(min, `${label}: ${min} to ${max}`).max(max, `${label}: ${min} to ${max}`);
export const thresholdFields = {
  delay_horizon_days: int(0, 14, "Delay horizon (days)"),
  recovery_drop_points: dec(1, 30, "Recovery drop (points)"),
  rejection_percent: dec(1, 50, "Rejected weight (%)"),
  energy_ratio: dec(1.05, 5, "Energy ratio"),
  downtime_ratio: dec(1.1, 10, "Downtime ratio"),
  downtime_min_minutes: int(15, 10080, "Minimum downtime (minutes)"),
  die_failures_90d: int(1, 20, "Die failures in 90 days"),
  ncr_repeat: int(2, 20, "Repeated NCRs"),
  stagnant_days: int(15, 720, "Stagnant after (days)"),
  supplier_open_days: int(1, 120, "Supplier open (days)"),
  idle_horizon_days: int(1, 14, "Idle horizon (days)"),
  overdue_grace_days: int(0, 90, "Overdue grace (days)"),
};
export const THRESHOLD_LABEL: Record<keyof typeof thresholdFields, { label: string; help: string }> = {
  delay_horizon_days: { label: "Delay horizon (days)", help: "Orders due within this many days and not dispatched are flagged." },
  recovery_drop_points: { label: "Recovery drop (points)", help: "A press is flagged when 14-day recovery falls this far below its earlier level." },
  rejection_percent: { label: "Rejected weight (%)", help: "A completed job is flagged when rejected kg exceeds this share of its output." },
  energy_ratio: { label: "Energy ratio", help: "Energy per kg this week against the earlier level." },
  downtime_ratio: { label: "Downtime ratio", help: "This week's stopped minutes against the weekly average of the 4 weeks before." },
  downtime_min_minutes: { label: "Minimum downtime (minutes)", help: "Weeks with less downtime than this are not flagged." },
  die_failures_90d: { label: "Die failures in 90 days", help: "A die with at least this many failures, and more recently than before, is flagged." },
  ncr_repeat: { label: "Repeated NCRs", help: "A profile with at least this many NCRs in 60 days is flagged." },
  stagnant_days: { label: "Stagnant after (days)", help: "Available finished bundles older than this are flagged." },
  supplier_open_days: { label: "Supplier open (days)", help: "Open purchase orders not fully received after this many days are flagged." },
  idle_horizon_days: { label: "Idle horizon (days)", help: "A press with nothing planned from today to this many days ahead is flagged." },
  overdue_grace_days: { label: "Overdue grace (days)", help: "Invoices are counted overdue this many days after their due date." },
};

export const intelligenceCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("framework") }).strict(),
  z.object({ command: z.literal("signals"), domain: optional(z.enum(INTELLIGENCE_DOMAINS)), severity: optional(z.enum(SEVERITIES)),
    kind: optional(z.enum(RECOMMENDATION_KINDS)), page }).strict(),
  z.object({ command: z.literal("governance") }).strict(),
  z.object({ command: z.literal("settings") }).strict(),
  z.object({ command: z.literal("settings.save"), ...thresholdFields,
    reason: z.string().trim().min(5, "Reason must be at least 5 characters").max(300, "Reason must be at most 300 characters") }).strict(),
]);
export type IntelligenceCommand = z.infer<typeof intelligenceCommandSchema>;
export const INTELLIGENCE_READS = new Set(["framework", "signals", "governance", "settings"]);

const n = z.coerce.number();
export const frameworkSchema = z.object({
  read_at: z.string(),
  domains: z.array(z.object({
    domain: z.enum(INTELLIGENCE_DOMAINS), label: z.string(),
    detectors: z.array(z.object({ kind: z.enum(RECOMMENDATION_KINDS), title: z.string(), restricted: z.boolean(), count: n.nullable() })),
    jobs: z.array(z.object({ job_key: z.string(), label: z.string().nullable(), schedule: z.string(), last_status: z.string().nullable(),
      last_finished_at: z.string().nullable(), fresh: z.boolean().nullable() })),
    open_proposals: n, open_exceptions: n,
  })),
});
export const recommendationSchema = z.object({
  kind: z.enum(RECOMMENDATION_KINDS), domain: z.enum(INTELLIGENCE_DOMAINS), title: z.string(), subject: z.string(), severity: z.enum(SEVERITIES),
  condition: z.string(), sources: z.array(z.object({ type: z.string(), id: z.string(), label: z.string().nullable(), href: z.string() })),
  impact: z.string(), impact_value: n.nullable(), action: z.string(), department: z.string(), respond_within_hours: n, respond_by: z.string(),
  authorization: z.string(), confidence: z.enum(["high", "medium", "low"]), uncertainty: z.string(), verification: z.string(), href: z.string(),
  observed_at: z.string().nullable(),
});
export const signalsPageSchema = z.object({ rows: z.array(recommendationSchema), total: n, page: n, read_at: z.string(),
  severity_counts: z.record(z.string(), n), restricted: z.boolean(), basis: z.string() });
export const governanceSchema = z.object({
  read_at: z.string(),
  provider: z.object({ ai_enabled: z.boolean(), allow_external_ai: z.boolean(), ai_provider: z.string().nullable() }),
  assistant: z.object({ requests_30d: n, failed_30d: n, external_30d: n, quotation_assistant_30d: n, last_at: z.string().nullable(),
    by_mode: z.array(z.object({ mode: z.string(), provider: z.string(), status: z.string(), count: n })) }),
  proposals: z.object({ open: n, accepted_30d: n, rejected_30d: n, expired_or_stale_30d: n, decided_without_person: n }),
  jobs: z.object({ runs_7d: n, failed_7d: n, last_at: z.string().nullable() }),
  protected_decisions: z.array(z.object({ decision: z.string(), control: z.string(), in_place: z.boolean() })),
  safeguards: z.array(z.string()),
});
export const thresholdsSchema = z.object({ ...Object.fromEntries(Object.keys(thresholdFields).map((k) => [k, n])) as Record<keyof typeof thresholdFields, typeof n>,
  configured: z.boolean() });

export const SEVERITY_LABEL: Record<(typeof SEVERITIES)[number], string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };
export const DEPARTMENT_LABEL = (value: string) => value.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** How old a read is, for the freshness line on every intelligence page. */
export function freshness(readAt: string, now = new Date()) {
  const seconds = Math.max(0, Math.round((now.getTime() - new Date(readAt).getTime()) / 1000));
  return seconds < 60 ? "just now" : seconds < 3600 ? `${Math.round(seconds / 60)} min ago` : `${Math.round(seconds / 3600)} h ago`;
}
/** A response time in plain words. */
export function respondWithin(hours: number) {
  return hours < 24 ? `${hours} h` : hours % 24 === 0 ? `${hours / 24} day${hours === 24 ? "" : "s"}` : `${hours} h`;
}
