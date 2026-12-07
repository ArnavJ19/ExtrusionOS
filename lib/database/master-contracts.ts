import { z } from "zod";

const uuid = z.string().guid();
const count = z.number().int().nonnegative();
const page = z.coerce.number().int().min(1).max(10000).catch(1);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const masterType = z.enum(["customers", "vendors", "aluminium_profiles", "dies"]);
export type MasterType = z.infer<typeof masterType>;
export const masterFilter = z.object({
  master: masterType.catch("customers"),
  q: z.string().trim().max(80).catch(""),
  page,
  reviewPage: page,
  scope: z.enum(["all", "incomplete"]).catch("incomplete")
});

const worklistItem = z.object({
  id: uuid, label: z.string(), reference: z.string().nullable(), missing: z.array(z.string()),
  completeness: z.number().int().min(0).max(100)
});
export const masterWorklist = z.object({
  items: z.array(worklistItem).max(10), total: count, active: count, incomplete: count
});
export type MasterWorklist = z.infer<typeof masterWorklist>;

export const governedMasterFields = z.enum(["gst_number", "section_weight_kg_per_m", "allowed_alloys"]);
export type GovernedMasterField = z.infer<typeof governedMasterFields>;
const reviewedMasterField = z.enum([...governedMasterFields.options, "credit_limit"]);
export const masterFieldLabels: Record<z.infer<typeof reviewedMasterField>, string> = {
  gst_number: "GSTIN",
  section_weight_kg_per_m: "Section weight (kg/m)",
  allowed_alloys: "Allowed alloys",
  credit_limit: "Customer credit limit"
};

const creditTerms = z.object({ credit_limit: z.number().nonnegative(), credit_days: count.nullable(), grace_days: count });
const masterValue = z.union([z.string(), z.number().finite(), z.array(z.string()), creditTerms, z.null()]);
export type MasterReviewValue = z.infer<typeof masterValue>;
const reason = z.string().trim().min(10, "Enter a reason of at least 10 characters.").max(500);
export const masterChange = z.discriminatedUnion("field", [
  z.object({
    master_id: uuid, field: z.literal("gst_number"),
    value: z.string().trim().max(30).transform(value => value.replace(/\s+/g, "").toUpperCase() || null)
      .refine(value => value === null || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/.test(value), "Enter a valid GSTIN."),
    reason
  }),
  z.object({
    master_id: uuid, field: z.literal("section_weight_kg_per_m"),
    value: z.string().trim().regex(/^\d{1,5}(\.\d{1,4})?$/, "Enter a section weight with up to four decimal places.")
      .transform(Number).pipe(z.number().min(0.0001).max(10000)),
    reason
  }),
  z.object({
    master_id: uuid, field: z.literal("allowed_alloys"),
    value: z.string().max(650).transform(value => [...new Set(value.split(",").map(alloy => alloy.trim().toUpperCase()).filter(Boolean))])
      .pipe(z.array(z.string().regex(/^[A-Z0-9 -]{2,20}$/, "Enter comma-separated alloy codes.")).max(30)),
    reason
  })
]);
export const masterDecision = z.object({ id: uuid, command: z.enum(["approve", "reject"]) });
const reviewStatus = z.enum(["pending", "approved", "rejected"]);
export const masterChangeReceipt = z.object({ id: uuid, status: reviewStatus });
export const masterReviews = z.object({
  items: z.array(z.object({
    id: uuid, master_id: uuid, master_name: z.string(), field: reviewedMasterField,
    previous_value: masterValue, proposed_value: masterValue, reason: z.string(), status: reviewStatus,
    requested_by: uuid, requested_at: z.string(), reviewed_by: uuid.nullable(), reviewed_at: z.string().nullable()
  })).max(10)
});
export type MasterReview = z.infer<typeof masterReviews>["items"][number];

export const referenceHealth = z.array(z.object({
  table: z.string(), column: z.string(), parent: z.string().nullable(), constraint: z.string(),
  validated: z.boolean(), unresolved: count,
  examples: z.array(z.object({ id: uuid, missing_parent_id: uuid }))
})).min(17);

export const businessCalendar = z.object({
  today: date, time_zone: z.literal("Asia/Kolkata"),
  shift: z.object({ code: z.string(), shift_date: date, starts_at: z.string(), ends_at: z.string() }).nullable(),
  financial_year: z.object({ start_year: count, label: z.string(), starts_on: date, ends_on: date })
});
