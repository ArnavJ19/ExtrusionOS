import { z } from "zod";
import { REQUIRED_API_FUNCTIONS } from "../deployment/schema-contract.ts";

// Phase 17 (§52): business continuity. The shapes returned by public.continuity_command (migration 20261216300000),
// the approved recovery objectives and the §52 capability register with the code or procedure that holds each item.
// tests/phase17-continuity-unit.test.mjs checks that every evidence path exists and the keys match the database.

export const CONTINUITY_ROLES = ["owner", "admin"] as const;

/** Approved by the owner on 28 Dec 2026: at most one day of data lost, back the same working day. Not met until a reviewed drill measures them. */
export const RECOVERY_OBJECTIVES = { rpo_minutes: 1440, rto_minutes: 480 } as const;

export const BACKUP_KINDS = ["database", "files"] as const;
/** Where a copy is kept: the synced company Drive folder, a pen drive or external disk, or anywhere else. */
export const BACKUP_MEDIUMS = ["cloud_folder", "removable", "other"] as const;
export const BACKUP_MEDIUM_LABEL: Record<(typeof BACKUP_MEDIUMS)[number], string> = { cloud_folder: "Google Drive", removable: "Pen drive or external disk", other: "Another place" };
export const BACKUP_ENCRYPTION = ["aes-256-gcm", "provider_managed"] as const;
export const DRILL_KINDS = ["database_restore", "files_restore", "deployment_rollback", "manual_factory", "offline_outage"] as const;
export const DRILL_OUTCOMES = ["passed", "partial", "failed"] as const;
export const REVIEW_DECISIONS = ["confirmed", "disputed"] as const;
export const CONTINUITY_SIGNAL_KEYS = [
  "objectives", "database_backup", "files_backup", "removable_copy", "database_restore_drill", "files_restore_drill",
  "rollback_drill", "manual_factory_drill", "offline_outage_drill", "drills_unreviewed", "offline_conflicts",
  "shared_device_sessions", "schema_compatibility",
] as const;
export const CONTINUITY_STATES = ["fail", "warn", "unknown", "ok"] as const;

export const BACKUP_KIND_LABEL: Record<(typeof BACKUP_KINDS)[number], string> = { database: "Database", files: "Private files" };
export const DRILL_KIND_LABEL: Record<(typeof DRILL_KINDS)[number], string> = {
  database_restore: "Database restore", files_restore: "Private-file restore", deployment_rollback: "Deployment rollback",
  manual_factory: "Manual factory recovery", offline_outage: "Network outage on the floor",
};
/** Restores need the backup they restored and the newest record present afterwards, to measure the data lost. */
export const RESTORE_KINDS = ["database_restore", "files_restore"] as const;

// RPCs this build of the application calls on every main path. The continuity page asks the database which of them
// are missing, so a deployment ahead of its migrations (or a rollback behind them) shows before staff hit it.
export const COMPATIBILITY_FUNCTIONS = [
  ...REQUIRED_API_FUNCTIONS,
  "operations_health_command", "continuity_command", "acceptance_command", "physical_bundle_command", "workstation_command", "workspace_command",
  "get_staff_session_profile", "record_staff_login_failure",
] as const;

export type CapabilityState = "implemented" | "procedure" | "external";
export type ContinuityCapability = { key: string; label: string; state: CapabilityState; detail: string; evidence: string[] };

// §52, item by item. "implemented" is enforced by code that runs; "procedure" is a documented step a person runs
// (and records as a drill); "external" depends on the hosting plan or infrastructure outside the repository.
export const CONTINUITY_CAPABILITIES: ContinuityCapability[] = [
  { key: "offline_capture", label: "Offline operator capture", state: "implemented",
    detail: "Press, loading, QC sample, bundle, checklist and incident screens save entries on the device when the connection drops.",
    evidence: ["components/modules/offline/offline-core.tsx", "components/modules/offline/offline-queue.tsx"] },
  { key: "durable_queue", label: "Durable local queues", state: "implemented",
    detail: "Entries are kept in IndexedDB per employee and survive a reload; the panel says when the browser cannot keep them.",
    evidence: ["lib/offline/queue.ts"] },
  { key: "retry_safe_sync", label: "Retry-safe synchronization", state: "implemented",
    detail: "Every entry carries its request ID from creation; the server records the ID with the effect in one transaction, so a retry posts nothing twice.",
    evidence: ["supabase/migrations/20261114100000_autopilot_batch_6.sql", "lib/actions/physical-bundles.ts"] },
  { key: "conflict_detection", label: "Conflict detection", state: "implemented",
    detail: "A queued entry the server refuses becomes a conflict the employee resolves; open conflicts are a health signal.",
    evidence: ["components/modules/offline/offline-core.tsx", "supabase/migrations/20261216200000_phase16_performance_observability.sql"] },
  { key: "session_expiry", label: "Session expiry handling", state: "implemented",
    detail: "An expired sign-in keeps queued entries on the device and asks the employee to sign in again; entries are sent afterwards.",
    evidence: ["proxy.ts", "components/modules/offline/offline-core.tsx"] },
  { key: "shared_device", label: "Shared-device security", state: "implemented",
    detail: "Floor stations sign operators in by PIN or badge for 15 minutes at a time; queued entries belong to one employee and are never sent or shown under another sign-in.",
    evidence: ["supabase/migrations/20261128100000_fs_shop_floor_safety.sql", "lib/offline/queue.ts"] },
  { key: "recovery_reconciliation", label: "Recovery reconciliation", state: "implemented",
    detail: "After an outage: offline conflicts, unrecorded events, hand-off quantity discrepancies and the inventory integrity scan list what needs a decision.",
    evidence: ["supabase/migrations/20261213500000_phase3_event_backbone.sql", "supabase/migrations/20261215400000_phase10_inventory_authority.sql"] },
  { key: "encrypted_backup", label: "Encrypted database backup", state: "procedure",
    detail: "Once set up on an office computer, a nightly task encrypts the database (AES-256-GCM), copies it to Google Drive, checks the copy and records it here.",
    evidence: ["scripts/dr/nightly.mjs", "scripts/dr/office/setup.ps1", "scripts/dr/backup-database.mjs", "scripts/dr/archive.mjs"] },
  { key: "file_backup", label: "Separate private-file backup", state: "procedure",
    detail: "The same nightly task copies every storage bucket into its own encrypted folder with a per-object checksum manifest.",
    evidence: ["scripts/dr/nightly.mjs", "scripts/dr/backup-storage.mjs"] },
  { key: "off_provider", label: "Off-provider backup procedures", state: "procedure",
    detail: "The encrypted copies are kept in the company's Google Drive and, once a week, on the owner's pen drive. The app reminds the owner each week and warns when a night was missed.",
    evidence: ["scripts/dr/pen-drive.mjs", "supabase/migrations/20261228100000_office_backup.sql", "docs/final-development/12_DISASTER_RECOVERY_RUNBOOK.md"] },
  { key: "restore_testing", label: "Restore testing", state: "procedure",
    detail: "scripts/dr/restore-drill.mjs restores an archive into a disposable database, runs the checks and prints the receipt; a second person confirms the drill here.",
    evidence: ["scripts/dr/restore-drill.mjs"] },
  { key: "deployment_rollback", label: "Deployment rollback", state: "procedure",
    detail: "Roll the application back by promoting the previous Vercel deployment; the database moves forward only, with a corrective migration.",
    evidence: ["docs/final-development/11_MIGRATION_AND_DEPLOYMENT_PLAN.md"] },
  { key: "compatibility_checks", label: "Database compatibility checks", state: "implemented",
    detail: "Before a deploy: migration ledger and schema contract scripts. While running: this page lists any function the deployed build needs that the database lacks.",
    evidence: ["scripts/check-migration-ledger.mjs", "scripts/check-hosted-schema-contract.mjs", "lib/deployment/schema-contract.ts"] },
  { key: "manual_recovery", label: "Manual factory recovery procedures", state: "procedure",
    detail: "Paper registers for press, dispatch and gate while the system is down, and the order in which they are entered afterwards.",
    evidence: ["docs/final-development/12_DISASTER_RECOVERY_RUNBOOK.md"] },
  { key: "provider_backups", label: "Provider backups and point-in-time recovery", state: "external",
    detail: "The hosted project is on Supabase's Free plan (checked 15 Dec 2026): no provider backup to restore and no point-in-time recovery, and it pauses when idle. Losing less than one day of data would need the Pro plan with point-in-time recovery.",
    evidence: ["docs/final-development/12_DISASTER_RECOVERY_RUNBOOK.md"] },
];

const state = z.enum(CONTINUITY_STATES);
const iso = z.string();
export const continuitySignalSchema = z.object({
  key: z.enum(CONTINUITY_SIGNAL_KEYS), label: z.string(), state, value: z.number().nullable(), detail: z.string(), href: z.string().nullable(),
}).strict();

export const backupSchema = z.object({
  id: z.string().uuid(), kind: z.enum(BACKUP_KINDS), taken_at: iso, location_label: z.string(), off_provider: z.boolean(),
  encryption: z.enum(BACKUP_ENCRYPTION), sha256: z.string().nullable(), size_bytes: z.number().nullable(), object_count: z.number().nullable(),
  tool: z.string().nullable(), note: z.string().nullable(), recorded_at: iso, recorded_by: z.string().nullable(),
  medium: z.enum(BACKUP_MEDIUMS), recorded_via: z.enum(["person", "office_computer"]),
}).strict();

export const drillSchema = z.object({
  id: z.string().uuid(), kind: z.enum(DRILL_KINDS), backup_id: z.string().uuid().nullable(), failure_at: iso, recovered_data_at: iso.nullable(),
  started_at: iso, finished_at: iso, rpo_minutes: z.number().nullable(), rto_minutes: z.number(), outcome: z.enum(DRILL_OUTCOMES),
  checks: z.array(z.object({ name: z.string(), passed: z.boolean() }).strict()), notes: z.string().nullable(),
  recorded_at: iso, recorded_by: z.string().nullable(), recorded_by_id: z.string().uuid(),
  reviewed_at: iso.nullable(), reviewed_by: z.string().nullable(), review_decision: z.enum(REVIEW_DECISIONS).nullable(), review_note: z.string().nullable(),
  meets_objectives: z.boolean(),
}).strict();

export const continuityStatusSchema = z.object({
  objectives: z.object({ rpo_minutes: z.number(), rto_minutes: z.number(), status: z.enum(["proposed", "approved"]), demonstrated: z.boolean(),
    demonstrated_by: z.string().uuid().nullable() }).strict(),
  signals: z.array(continuitySignalSchema),
  compatibility: z.object({ checked: z.number().int(), missing: z.array(z.string()) }).strict(),
  read_at: iso,
}).strict();

export const backupListSchema = z.object({ rows: z.array(backupSchema), total: z.number().int(), page: z.number().int(), read_at: iso }).strict();
export const drillListSchema = z.object({ rows: z.array(drillSchema), total: z.number().int(), page: z.number().int(), read_at: iso }).strict();

const page = z.number().int().min(1).max(1000).optional();
const when = z.string().datetime({ offset: true });
const label = z.string().trim().min(3).max(200).refine(v => !/:\/\/[^/\s]*@|(?:key|token|secret|password|sig)=/i.test(v),
  "Name the place, not its credentials or a signed link.");
const functionName = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/);

export const backupRecordInput = z.object({
  kind: z.enum(BACKUP_KINDS), taken_at: when, location_label: label, off_provider: z.boolean(), encryption: z.enum(BACKUP_ENCRYPTION),
  sha256: z.string().regex(/^[0-9a-f]{64}$/, "Paste the 64-character SHA-256 from the backup receipt.").optional(),
  size_bytes: z.number().int().positive().optional(), object_count: z.number().int().nonnegative().optional(),
  tool: z.string().trim().min(2).max(80).optional(), note: z.string().trim().max(1000).optional(), medium: z.enum(BACKUP_MEDIUMS).optional(),
}).strict().refine(v => !v.off_provider || (v.encryption === "aes-256-gcm" && Boolean(v.sha256)),
  { message: "An off-provider copy must be encrypted by the backup script and carry its SHA-256.", path: ["encryption"] });

export const drillRecordInput = z.object({
  kind: z.enum(DRILL_KINDS), backup_id: z.string().uuid().optional(), failure_at: when, recovered_data_at: when.optional(),
  started_at: when, finished_at: when, outcome: z.enum(DRILL_OUTCOMES),
  checks: z.array(z.object({ name: z.string().trim().min(3).max(120), passed: z.boolean() }).strict()).min(1).max(30),
  notes: z.string().trim().max(2000).optional(),
}).strict();

const search = z.string().trim().max(80).optional();
export const BACKUP_SORTS = ["newest", "oldest", "largest"] as const;
export const DRILL_SORTS = ["newest", "oldest", "slowest"] as const;
export const continuityCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("status"), payload: z.object({ required_functions: z.array(functionName).max(300).optional() }).strict() }).strict(),
  z.object({ command: z.literal("backups"), payload: z.object({ page, kind: z.enum(BACKUP_KINDS).optional(), search, limit: z.number().int().min(1).max(50).optional(),
    sort: z.enum(BACKUP_SORTS).optional() }).strict() }).strict(),
  z.object({ command: z.literal("drills"), payload: z.object({ page, kind: z.enum(DRILL_KINDS).optional(), search, sort: z.enum(DRILL_SORTS).optional() }).strict() }).strict(),
  z.object({ command: z.literal("backup.record"), payload: backupRecordInput }).strict(),
  z.object({ command: z.literal("drill.record"), payload: drillRecordInput }).strict(),
  z.object({ command: z.literal("drill.review"), payload: z.object({ id: z.string().uuid(), decision: z.enum(REVIEW_DECISIONS), note: z.string().trim().min(10).max(1000) }).strict() }).strict(),
]);
export type ContinuityCommand = z.infer<typeof continuityCommandSchema>;

/** Minutes between two instants, to one decimal, as the database computes RPO and RTO. */
export function minutesBetween(from: string, to: string) {
  return Math.round(((Date.parse(to) - Date.parse(from)) / 60000) * 10) / 10;
}

/** A drill demonstrates the objectives only when it passed, a second person confirmed it, and both measures are within target. */
export function drillMeetsObjectives(drill: { kind: string; outcome: string; review_decision: string | null; rpo_minutes: number | null; rto_minutes: number },
  objectives: { rpo_minutes: number; rto_minutes: number } = RECOVERY_OBJECTIVES) {
  return drill.kind === "database_restore" && drill.outcome === "passed" && drill.review_decision === "confirmed"
    && drill.rpo_minutes !== null && drill.rpo_minutes <= objectives.rpo_minutes && drill.rto_minutes <= objectives.rto_minutes;
}

export function orderContinuitySignals<T extends { state: (typeof CONTINUITY_STATES)[number] }>(signals: T[]) {
  return [...signals].sort((a, b) => CONTINUITY_STATES.indexOf(a.state) - CONTINUITY_STATES.indexOf(b.state));
}
