import { z } from "zod";

// Phase 20 (§55): mandatory go-live gates. Shapes returned by public.acceptance_command (migration 20261216500000)
// and what each gate's recorded evidence must show. Every gate is mandatory: production release is authorised only
// when all 27 pass. Engineering decides software release; the other three tracks are factory acceptance, and the two
// are reported separately. tests/phase20-acceptance-unit.test.mjs checks that these keys match the database.

export const ACCEPTANCE_ROLES = ["owner", "admin"] as const;
export const ACCEPTANCE_PATH = "/settings/go-live";

export const TRACKS = ["engineering", "manufacturing", "finance", "factory"] as const;
export type Track = (typeof TRACKS)[number];
export const TRACK_LABEL: Record<Track, string> = {
  engineering: "Engineering", manufacturing: "Manufacturing", finance: "Finance", factory: "Factory implementation",
};

export const GATE_STATES = ["failed", "open", "awaiting_review", "passed"] as const;
export type GateState = (typeof GATE_STATES)[number];
export const GATE_STATE_LABEL: Record<GateState, string> = {
  failed: "Failed", open: "Open", awaiting_review: "Awaiting second person", passed: "Passed",
};

export const BASIS_LABEL = {
  automatic: "Measured from live records",
  evidence: "Recorded result, confirmed by a second person",
  both: "Measured and recorded",
} as const;

/** What the recorded result for each gate must point to. Measured-only gates take no recorded result. */
export const GATE_GUIDANCE = {
  eng_release_gates: "CI run for this commit with lint, typecheck, unit, PGlite, browser, build and first-load budget all green (run URL or ID).",
  eng_native_postgres: "Native PostgreSQL 17 run of npm run test:postgres for this commit, including the Phase 19 verifier and invariants.",
  eng_database_contracts: "Database-contracts CI job for this commit: replayed chain, sql/database-contracts.sql and regenerated types with no drift.",
  eng_migration_reconciliation: "Output of scripts/check-migration-ledger.mjs and check-hosted-schema-contract.mjs against hosted for this commit.",
  eng_security_review: "Security review for this commit: scripts/security/scan-repository.mjs result and the reviewed findings register.",
  eng_integrity_defects: "sql/phase19-invariants.sql run on hosted with zero violations, and the defect register showing no open critical item.",
  mfg_profile_master: "Signed profile master review: section weights, drawings and alloy per profile checked against approved drawings.",
  mfg_opening_stock: "Physical stock count sheet reconciled to the opening positions (billet, scrap, profile bundles), signed by stores and accounts.",
  mfg_genealogy: "A trace test from a dispatched bundle back to billet heat and chemistry, and forward from a heat to customers.",
  mfg_hold_recall: "A hold and recall drill: lot held, movement refused, recall list produced, release only after disposition.",
  mfg_workflows: "Production and foundry heads' acceptance of the floor workflows after the pilot (job, press, cutting, ageing, foundry heat).",
  fin_pricing_policies: "Owner-approved price list, minimum charges and price floors. In Settings > Approval authority, publish independent approval bands covering every quotation amount for both ordinary and low-margin quotes.",
  fin_opening_balances: "Trial balance and customer/vendor ledgers at cutover reconciled to the opening entries, signed by accounts.",
  fin_tally: "A month of vouchers exported and imported into Tally with the trial balance matching, or not applicable with the reason.",
  fin_payment_controls: "Test payments routed through payment releases: approval, rejection, expiry and an emergency release reviewed.",
  fin_dispatch_clearance: "Dispatches tested against credit hold, unpaid advance and quality hold: each refused until cleared.",
  fin_gst: "E-invoice and e-way bill acceptance from the GST sandbox (IRN and EWB numbers), or not applicable with the reason.",
  fac_training: "Training register: each employee, role, trainer and date, with the practice tasks completed.",
  fac_equipment: "Commissioning records for each device (weighbridge, scales, spectrometer, PLC), or not applicable if none is connected.",
  fac_qr: "QR labels printed and scanned at stores, press, packing and dispatch, each scan opening the right record.",
  fac_parallel_run: "Signed reconciliation of stock, metal and cash between the old registers and ExtrusionOS for the parallel period.",
} as const;
export type RecordedGateKey = keyof typeof GATE_GUIDANCE;

export const GATE_KEYS = [
  "eng_release_gates", "eng_native_postgres", "eng_database_contracts", "eng_migration_reconciliation", "eng_security_review", "eng_integrity_defects",
  "mfg_profile_master", "mfg_die_compatibility", "mfg_alloy_specifications", "mfg_opening_stock", "mfg_genealogy", "mfg_hold_recall", "mfg_workflows",
  "fin_pricing_policies", "fin_opening_balances", "fin_tally", "fin_payment_controls", "fin_dispatch_clearance", "fin_gst",
  "fac_accounts", "fac_walkthroughs", "fac_training", "fac_equipment", "fac_offline", "fac_qr", "fac_parallel_run", "fac_backup_drill",
] as const;
export type GateKey = (typeof GATE_KEYS)[number];

const commit = z.string().regex(/^[0-9a-f]{40}$/);
const evidenceSchema = z.object({
  id: z.string().uuid(), gate_key: z.enum(GATE_KEYS), outcome: z.enum(["passed", "failed", "not_applicable"]),
  checked_on: z.string().date(), reference: z.string(), release_ref: commit.nullable(), note: z.string().nullable(),
  previous_id: z.string().uuid().nullable(), recorded_at: z.string(), recorded_by_id: z.string().uuid(), recorded_by: z.string().nullable(),
  reviewed_at: z.string().nullable(), reviewed_by: z.string().nullable(), review_decision: z.enum(["confirmed", "disputed"]).nullable(),
  review_note: z.string().nullable(),
});
export type AcceptanceEvidence = z.infer<typeof evidenceSchema>;

const gateSchema = z.object({
  key: z.enum(GATE_KEYS), track: z.enum(TRACKS), label: z.string(), basis: z.enum(["automatic", "evidence", "both"]),
  release_bound: z.boolean(), na_allowed: z.boolean(), href: z.string().nullable(), state: z.enum(GATE_STATES),
  measured: z.enum(["ok", "fail", "unknown"]).nullable(), measured_detail: z.string().nullable(),
  evidence: evidenceSchema.nullable(), blockers: z.array(z.string()),
});
export type AcceptanceGate = z.infer<typeof gateSchema>;

const count = z.number().int().nonnegative();
export const acceptanceStatusSchema = z.object({
  gates: z.array(gateSchema),
  tracks: z.record(z.enum(TRACKS), z.object({ total: count, passed: count, failed: count, awaiting_review: count })),
  release_ref: commit.nullable(),
  engineering_passed: z.boolean(), factory_accepted: z.boolean(), release_authorised: z.boolean(),
  required_roles: z.array(z.string()), business_day: z.string().date(), read_at: z.string(),
});
export type AcceptanceStatus = z.infer<typeof acceptanceStatusSchema>;

export const acceptanceHistorySchema = z.object({ rows: z.array(evidenceSchema), total: count, page: z.number().int().positive(), read_at: z.string() });

const reference = z.string().trim().min(5).max(500).regex(/^[^\p{Cc}]+$/u, "Keep the reference on one line")
  .refine((v) => !/:\/\/[^/\s]*@|(key|token|secret|password|sig)=/i.test(v), "Name the evidence without credentials or a signed link");

export const evidenceRecordInput = z.object({
  id: z.string().uuid(), previous_id: z.string().uuid().nullable(), gate_key: z.enum(GATE_KEYS),
  outcome: z.enum(["passed", "failed", "not_applicable"]), checked_on: z.string().date(), reference,
  release_ref: commit.optional(), note: z.string().trim().max(1000).optional(),
}).strict();

export const acceptanceCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("status"), payload: z.object({}).strict() }).strict(),
  z.object({ command: z.literal("history"), payload: z.object({ gate_key: z.enum(GATE_KEYS), page: z.number().int().min(1).max(1000).optional() }).strict() }).strict(),
  z.object({ command: z.literal("evidence.record"), payload: evidenceRecordInput }).strict(),
  z.object({ command: z.literal("evidence.review"), payload: z.object({ id: z.string().uuid(), decision: z.enum(["confirmed", "disputed"]),
    note: z.string().trim().min(10).max(1000) }).strict() }).strict(),
]);
export type AcceptanceCommand = z.infer<typeof acceptanceCommandSchema>;

/** The commit this build reports, so engineering results count only for the build they verified. */
export function currentRelease(env: Record<string, string | undefined> = process.env) {
  const sha = (env.VERCEL_GIT_COMMIT_SHA ?? "").toLowerCase();
  return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

/** Gates grouped by track, the ones that block first. */
export function groupGates(gates: AcceptanceGate[]) {
  return TRACKS.map((track) => ({
    track, label: TRACK_LABEL[track],
    gates: gates.filter((g) => g.track === track).sort((a, b) => GATE_STATES.indexOf(a.state) - GATE_STATES.indexOf(b.state)),
  }));
}

/**
 * The two verdicts §55 keeps apart, plus production release. Nothing is averaged: one gate not passed blocks its verdict.
 * Software release here means only that the engineering gates pass; development completion against §56 is assessed
 * in docs/final-development/15_FINAL_RELEASE_REPORT.md.
 */
export function verdicts(status: Pick<AcceptanceStatus, "gates">) {
  const blocking = (filter: (g: AcceptanceGate) => boolean) => status.gates.filter((g) => filter(g) && g.state !== "passed");
  const engineering = blocking((g) => g.track === "engineering");
  const factory = blocking((g) => g.track !== "engineering");
  return {
    engineering: { passed: engineering.length === 0, blocking: engineering.length },
    factory: { passed: factory.length === 0, blocking: factory.length },
    release: { authorised: engineering.length === 0 && factory.length === 0, blocking: engineering.length + factory.length },
  };
}
