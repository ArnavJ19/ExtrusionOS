import { z } from "zod";

// Phase 16 (§51): the shapes returned by public.operations_health_command. The signal keys mirror
// private.p16_health in migration 20261216200000; tests/phase16-performance-unit.test.mjs keeps them in step.
export const HEALTH_SIGNAL_KEYS = [
  "db_connections", "db_long_queries", "db_size",
  "jobs_failed", "jobs_stale", "jobs_silent",
  "event_backlog", "event_failed", "event_emit_errors",
  "notification_backlog", "notification_failed", "message_backlog",
  "integration_failures", "devices_silent",
  "offline_conflicts", "handoff_reconciliation", "inventory_integrity",
  "app_errors", "failed_transactions", "rpc_slow", "incidents_open",
] as const;
export const HEALTH_AREAS = ["database", "jobs", "events", "delivery", "integrations", "reconciliation", "errors", "performance", "incidents"] as const;
export const HEALTH_STATES = ["fail", "warn", "unknown", "ok"] as const;
export const PERFORMANCE_CHECK_KEYS = ["policy_initplan", "business_fk_indexes"] as const;
export const INCIDENT_SEVERITIES = ["minor", "major", "critical"] as const;
export const INCIDENT_STATUSES = ["open", "mitigated", "resolved"] as const;
export const OPERATIONS_HEALTH_ROLES = ["owner", "admin"] as const;

export const AREA_LABEL: Record<(typeof HEALTH_AREAS)[number], string> = {
  database: "Database", jobs: "Scheduled jobs", events: "Events", delivery: "Notifications and messages", integrations: "Integrations and devices",
  reconciliation: "Reconciliation", errors: "Errors", performance: "Performance", incidents: "Incidents",
};

const state = z.enum(HEALTH_STATES);
export const healthSignalSchema = z.object({
  key: z.enum(HEALTH_SIGNAL_KEYS), area: z.enum(HEALTH_AREAS), label: z.string(), state,
  value: z.number().nullable(), detail: z.string(), href: z.string().nullable(),
}).strict();

export const operationsHealthSchema = z.object({
  signals: z.array(healthSignalSchema),
  checks: z.array(z.object({ key: z.enum(PERFORMANCE_CHECK_KEYS), state: z.enum(["pass", "fail"]), count: z.number().int(), detail: z.string(), objects: z.array(z.string()) }).strict()),
  thresholds: z.record(z.string(), z.number()),
  read_at: z.string(),
}).strict();

export const rpcLatencySchema = z.object({
  available: z.boolean(),
  rows: z.array(z.object({ rpc: z.string(), calls: z.number(), mean_ms: z.number(), max_ms: z.number(), stddev_ms: z.number(), total_ms: z.number() }).strict()),
  total: z.number().int(), page: z.number().int(),
  stats_reset: z.string().nullable().optional(), slow_ms: z.number().optional(), read_at: z.string(),
}).strict();

export const incidentSchema = z.object({
  id: z.string().uuid(), title: z.string(), severity: z.enum(INCIDENT_SEVERITIES), status: z.enum(INCIDENT_STATUSES),
  signal_key: z.string().nullable(), impact: z.string().nullable(), opened_at: z.string(), opened_by: z.string().nullable(),
  mitigated_at: z.string().nullable(), mitigation: z.string().nullable(), resolved_at: z.string().nullable(),
  resolution: z.string().nullable(), resolved_by: z.string().nullable(),
}).strict();
export const incidentListSchema = z.object({ rows: z.array(incidentSchema), total: z.number().int(), page: z.number().int(), read_at: z.string() }).strict();

const page = z.number().int().min(1).max(1000).optional();
export const INCIDENT_SORTS = ["newest", "oldest", "severity"] as const;
export const operationsHealthCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("health"), payload: z.object({}).strict() }).strict(),
  z.object({ command: z.literal("rpc_latency"), payload: z.object({ page }).strict() }).strict(),
  z.object({ command: z.literal("incidents"), payload: z.object({ page, status: z.enum([...INCIDENT_STATUSES, "active"]).optional(),
    search: z.string().trim().max(80).optional(), sort: z.enum(INCIDENT_SORTS).optional() }).strict() }).strict(),
  z.object({ command: z.literal("incident.open"), payload: z.object({
    title: z.string().trim().min(3).max(160), severity: z.enum(INCIDENT_SEVERITIES),
    signal_key: z.enum(HEALTH_SIGNAL_KEYS).optional(), impact: z.string().trim().max(1000).optional(),
  }).strict() }).strict(),
  z.object({ command: z.literal("incident.mitigate"), payload: z.object({ id: z.string().uuid(), note: z.string().trim().min(5).max(1000) }).strict() }).strict(),
  z.object({ command: z.literal("incident.resolve"), payload: z.object({ id: z.string().uuid(), note: z.string().trim().min(10).max(2000) }).strict() }).strict(),
]);
export type OperationsHealthCommand = z.infer<typeof operationsHealthCommandSchema>;

/** Worst first, so the page answers "what needs attention" before showing what is fine. */
export function orderSignals<T extends { state: (typeof HEALTH_STATES)[number] }>(signals: T[]) {
  return [...signals].sort((a, b) => HEALTH_STATES.indexOf(a.state) - HEALTH_STATES.indexOf(b.state));
}
