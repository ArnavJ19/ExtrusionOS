import { z } from "zod";

// Phase 15 (§46, §48): the shapes returned by public.governance_command (migration 20261216100000). The checks and the
// consequential-table catalogue live in SQL; this module only mirrors their keys so pages and tests agree with them.

export const SECURITY_CHECK_KEYS = [
  "rls_enabled", "anon_relation_privileges", "authenticated_table_privileges", "definer_search_path", "signed_out_functions",
  "private_definer_signed_out", "permissive_policies", "view_boundaries", "audit_append_only", "consequential_traceability",
] as const;
export const CHECK_STATES = ["pass", "review", "fail"] as const;
export const AUDIT_DOMAINS = ["manufacturing", "inventory", "approval", "financial"] as const;
export const PROTECTIONS = ["append_only", "history", "gap", "missing"] as const;

export const PROTECTION_LABEL: Record<(typeof PROTECTIONS)[number], string> = {
  append_only: "Append-only (corrections are new records)",
  history: "Every change kept with previous and new values",
  gap: "Not traceable",
  missing: "Table not found",
};

export const securityChecksSchema = z.object({
  checks: z.array(z.object({
    key: z.enum(SECURITY_CHECK_KEYS),
    area: z.enum(["database", "audit"]),
    label: z.string(),
    state: z.enum(CHECK_STATES),
    count: z.number().int().nonnegative(),
    objects: z.array(z.unknown()).max(25),
    detail: z.string(),
  }).strict()),
  read_at: z.string(),
}).strict();

export const auditCoverageSchema = z.object({
  protections: z.partialRecord(z.enum(PROTECTIONS), z.number().int().nonnegative()),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  rows: z.array(z.object({
    domain: z.enum(AUDIT_DOMAINS),
    table: z.string(),
    protection: z.enum(PROTECTIONS),
    guards: z.array(z.string()),
    history: z.array(z.string()),
    direct_update: z.boolean(),
    direct_delete: z.boolean(),
    actor: z.string().nullable(),
    reason: z.string().nullable(),
    event_time: z.string().nullable(),
    recorded_time: z.string().nullable(),
  }).strict()).max(10),
  read_at: z.string(),
}).strict();

export const governanceCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("security_checks") }).strict(),
  z.object({
    command: z.literal("audit_coverage"),
    page: z.number().int().min(1).max(1000).optional(),
    domain: z.enum(AUDIT_DOMAINS).optional(),
    protection: z.enum(PROTECTIONS).optional(),
    search: z.string().trim().max(80).optional(),
  }).strict(),
]);

export type GovernanceCommand = z.infer<typeof governanceCommandSchema>;
export const GOVERNANCE_ROLES = ["owner", "admin"] as const;
