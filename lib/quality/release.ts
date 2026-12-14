import { z } from "zod";

/** Phase 8 §24–26: material-release decision, restrictions and concessions, descendants, engineering documents, analytics. */
const uuid = z.string().guid();
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");

export const MATERIAL_KINDS = ["heat", "supplier_lot", "legacy_lot", "charge_lot", "scrap", "billet", "job", "finishing", "packaging", "stock", "packed",
  "transformation", "treatment", "return"] as const;
export const RESTRICTION_KINDS = ["customer", "drawing_revision", "supplier_lot", "material_identity"] as const;
export const RESTRICTION_SUBJECTS = ["heat", "supplier_lot", "legacy_lot", "charge_lot", "scrap", "billet", "job", "finishing", "packaging", "stock",
  "supplier", "drawing_revision"] as const;
export const DOCUMENT_KINDS = ["control_plan", "pfmea", "msa", "ppap", "first_article"] as const;

export const RESTRICTION_LABEL: Record<(typeof RESTRICTION_KINDS)[number], string> = {
  customer: "Not for one customer", drawing_revision: "Drawing revision", supplier_lot: "Supplier material", material_identity: "Material identity",
};
export const DOCUMENT_LABEL: Record<(typeof DOCUMENT_KINDS)[number], string> = {
  control_plan: "Control plan", pfmea: "PFMEA", msa: "Measurement system analysis", ppap: "PPAP", first_article: "First-article inspection",
};
export const HOLD_LABEL: Record<string, string> = {
  recall: "Recall", chemistry: "Chemistry / laboratory", inspection: "In-process inspection", containment: "Containment", finishing: "Finishing receipt",
  final_inspection: "Final inspection", nonconformance: "Open NCR", rework: "Rework", heat_treatment: "Heat treatment",
  restriction_customer: "Customer restriction", restriction_drawing_revision: "Drawing-revision restriction", restriction_supplier_lot: "Supplier restriction",
  restriction_material_identity: "Identity restriction",
};

/** Which restriction kinds a subject may carry (mirrors the table checks). */
export function restrictionFits(kind: (typeof RESTRICTION_KINDS)[number], subject: (typeof RESTRICTION_SUBJECTS)[number]) {
  if (kind === "drawing_revision") return subject === "drawing_revision";
  if (subject === "drawing_revision") return false;
  if (kind === "supplier_lot") return ["supplier_lot", "legacy_lot", "charge_lot", "scrap", "supplier"].includes(subject);
  return subject !== "supplier";
}

export const qualityReleaseCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("decision"), kind: z.enum(MATERIAL_KINDS), id: uuid, customer_id: uuid.optional() }).strict(),
  z.object({ command: z.literal("descendants"), kind: z.enum(MATERIAL_KINDS), id: uuid }).strict(),
  z.object({ command: z.literal("restriction.list"), state: z.enum(["open", "all"]).optional(), page: z.coerce.number().int().min(1).max(1000).optional() }).strict(),
  z.object({ command: z.literal("restriction.open"), restriction_kind: z.enum(RESTRICTION_KINDS), subject_kind: z.enum(RESTRICTION_SUBJECTS), subject_id: uuid,
    customer_id: uuid.optional(), reason: text(8, 1000) }).strict()
    .refine((r) => restrictionFits(r.restriction_kind, r.subject_kind), "This restriction does not apply to that kind of record")
    .refine((r) => (r.restriction_kind === "customer") === Boolean(r.customer_id), "Choose the customer only for a customer restriction"),
  z.object({ command: z.literal("restriction.lift"), id: uuid, note: text(8, 1000) }).strict(),
  z.object({ command: z.literal("concession.request"), restriction_id: uuid, customer_id: uuid, reason: text(8, 1000), valid_until: isoDate }).strict(),
  z.object({ command: z.literal("concession.approve"), id: uuid, note: text(5, 500) }).strict(),
  z.object({ command: z.literal("concession.revoke"), id: uuid, note: text(8, 500) }).strict(),
  z.object({ command: z.literal("concession.list"), restriction_id: uuid.optional() }).strict(),
  z.object({ command: z.literal("analytics"), from: isoDate, to: isoDate }).strict(),
  z.object({ command: z.literal("document.list"), kind: z.enum(DOCUMENT_KINDS).optional(), status: z.enum(["draft", "approved", "superseded"]).optional(),
    page: z.coerce.number().int().min(1).max(1000).optional() }).strict(),
  z.object({ command: z.literal("document.prepare"), document_kind: z.enum(DOCUMENT_KINDS),
    document_number: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9/._-]{2,59}$/, "Use 3–60 letters, digits, / . _ or -"),
    revision: z.string().trim().regex(/^[A-Za-z0-9._-]{1,20}$/, "Use up to 20 letters, digits, . _ or -"), title: text(5, 200),
    profile_id: uuid.optional(), customer_id: uuid.optional(), customer_required: z.boolean().optional(), reference: text(5, 300) }).strict()
    .refine((d) => !d.customer_required || Boolean(d.customer_id), "Choose the customer who requires it"),
  z.object({ command: z.literal("document.approve"), id: uuid, note: text(5, 500) }).strict(),
]);
export type QualityReleaseCommand = z.infer<typeof qualityReleaseCommandSchema>;
export const QUALITY_RELEASE_READS = new Set(["decision", "descendants", "restriction.list", "concession.list", "analytics", "document.list"]);

const hold = z.object({ code: z.string(), kind: z.string(), id: z.string(), reason: z.string(), restriction_id: z.string().optional() });
export const decisionSchema = z.object({
  kind: z.string(), id: z.string(), customer_id: z.string().nullable(), released: z.boolean(), holds: z.array(hold), advisories: z.array(hold),
  concessions: z.array(z.object({ restriction_id: z.string(), concession_id: z.string(), reason: z.string() })), lineage_records: z.coerce.number(),
  evaluated_at: z.string(),
});
export type ReleaseDecision = z.infer<typeof decisionSchema>;

export const descendantsSchema = z.object({
  root: z.object({ kind: z.string(), id: z.string() }), total: z.coerce.number(),
  nodes: z.array(z.object({ kind: z.string(), id: z.string(), label: z.string().nullable(), status: z.string().nullable(), hold_count: z.coerce.number().nullable() })),
  dispatches: z.array(z.object({ id: z.string(), number: z.string().nullable(), status: z.string().nullable(), customer: z.string().nullable() })),
  customers: z.array(z.string()),
});

export const restrictionPageSchema = z.object({
  total: z.coerce.number(), page: z.coerce.number(),
  rows: z.array(z.object({ id: z.string(), restriction_kind: z.enum(RESTRICTION_KINDS), subject_kind: z.string(), subject_id: z.string(), reason: z.string(),
    opened_at: z.string(), lifted_at: z.string().nullable(), lift_note: z.string().nullable(), subject_label: z.string().nullable(), customer: z.string().nullable(),
    opened_by: z.string().nullable(), active_concessions: z.coerce.number(), pending_concessions: z.coerce.number() })),
});
export const concessionListSchema = z.array(z.object({
  id: z.string(), restriction_id: z.string(), reason: z.string(), valid_until: z.string(), requested_at: z.string(), approved_at: z.string().nullable(),
  revoked_at: z.string().nullable(), approval_note: z.string().nullable(), revoke_note: z.string().nullable(), customer: z.string(), requested_by: z.string(),
  approved_by: z.string().nullable(), requested_by_id: z.string(), state: z.enum(["pending", "active", "expired", "revoked"]),
}));
export const documentPageSchema = z.object({
  total: z.coerce.number(), page: z.coerce.number(),
  rows: z.array(z.object({ id: z.string(), document_kind: z.enum(DOCUMENT_KINDS), document_number: z.string(), revision: z.string(), title: z.string(),
    reference: z.string(), status: z.enum(["draft", "approved", "superseded"]), customer_required: z.boolean(), prepared_at: z.string(), approved_at: z.string().nullable(),
    approval_note: z.string().nullable(), superseded_at: z.string().nullable(), prepared_by_id: z.string(), profile: z.string().nullable(),
    customer: z.string().nullable(), prepared_by: z.string(), approved_by: z.string().nullable() })),
});
export const analyticsSchema = z.object({
  from: z.string(), to: z.string(),
  first_pass: z.object({ inspected_jobs: z.coerce.number(), first_pass_jobs: z.coerce.number(), rate: z.coerce.number().nullable(), sufficient: z.boolean() }),
  scrap_pareto: z.array(z.object({ category: z.string(), kg: z.coerce.number() })),
  ncr_by_source: z.array(z.object({ category: z.string(), count: z.coerce.number() })),
});
export type QualityAnalytics = z.infer<typeof analyticsSchema>;

/** Minimum first-inspected jobs before first-pass yield is presented as a rate. */
export const FIRST_PASS_MIN_JOBS = 20;

/** Pareto rows: share and cumulative share of the total, largest first; the "vital few" reach 80 % of the total. */
export function pareto<T extends { category: string }>(rows: T[], value: (r: T) => number) {
  const sorted = [...rows].filter((r) => value(r) > 0).sort((a, b) => value(b) - value(a) || a.category.localeCompare(b.category));
  const total = sorted.reduce((s, r) => s + value(r), 0);
  let running = 0;
  return sorted.map((r) => {
    const before = running;
    running += value(r);
    return { category: r.category, value: value(r), share: total ? (100 * value(r)) / total : 0, cumulative: total ? (100 * running) / total : 0,
      vital: total > 0 && before < 0.8 * total };
  });
}

/** How first-pass yield may be shown: as a rate only with enough jobs, otherwise as counts with the reason. */
export function firstPassView(f: QualityAnalytics["first_pass"]) {
  if (f.inspected_jobs === 0) return { show: "none" as const, text: "No job had its first final inspection in this period." };
  if (!f.sufficient || f.inspected_jobs < FIRST_PASS_MIN_JOBS)
    return { show: "counts" as const, text: `${f.first_pass_jobs} of ${f.inspected_jobs} jobs passed first time. A rate needs at least ${FIRST_PASS_MIN_JOBS} jobs.` };
  return { show: "rate" as const, text: `${f.rate}% first-pass yield (${f.first_pass_jobs} of ${f.inspected_jobs} jobs).` };
}

/** One line for the decision: what blocks, what is waived, what is only advised. */
export function decisionSummary(d: ReleaseDecision) {
  if (!d.released) return `Held: ${d.holds.length} ${d.holds.length === 1 ? "hold applies" : "holds apply"}.`;
  const parts = ["Released: no hold applies"];
  if (d.concessions.length) parts.push(`${d.concessions.length} restriction${d.concessions.length === 1 ? "" : "s"} waived by concession`);
  if (d.advisories.length) parts.push(`${d.advisories.length} advisor${d.advisories.length === 1 ? "y" : "ies"} to review`);
  return `${parts.join("; ")}.`;
}
