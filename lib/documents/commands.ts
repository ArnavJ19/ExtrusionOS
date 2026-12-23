// Everything the Reports & Documents Centre can ask the database to do. The database repeats every check that matters
// (role, state, second person); this refuses malformed requests before they leave the server.
import { z } from "zod";
import { STAFF_ROLES } from "./departments.ts";
import { DOC_CLASSES } from "./types.ts";

const id = z.string().guid(), code = z.string().regex(/^[A-Z]{2,3}-\d{2}$/), day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"), at = z.string().datetime({ offset: true, message: "Enter a date and time" });
const text = (max: number, min = 1) => z.string().trim().min(min, "Fill in every required box").max(max), reason = text(500), note = text(500), roles = z.array(z.enum(STAFF_ROLES)).max(13);
const row = z.number().int().optional();
const value = z.union([z.string().max(4000), z.number(), z.boolean(), z.null()]);
export const entrySchema = z.object({ b: z.string().max(60), r: z.string().max(200).default(""), f: z.string().max(60), v: value }).strict();
const doc = z.object({ id, row_version: row }).strict(), decision = z.object({ id, decision: z.enum(["accepted", "returned", "rejected"]), note: note.optional() }).strict();
const period = { from: day.optional(), to: day.optional(), shift: text(40).optional(), machine_id: id.optional() };

export const commandSchemas = {
  generate: z.object({ code, anchor_id: id.optional(), anchor_ids: z.array(id).min(1).max(50).optional(), ...period, again: z.boolean().optional(), assigned_to: id.optional(), due_at: at.optional() }).strict(),
  contingency: z.object({ code, quantity: z.number().int().min(1).max(50), issued_to: text(120, 2), reason }).strict(),
  issue: doc, start: doc, submit: doc.extend({ note: note.optional() }), archive: doc.extend({ note: note.optional() }), resume: doc.extend({ note: note.optional() }),
  save: z.object({ id, row_version: row, reason: reason.optional(), source: z.literal("paper").optional(), entries: z.array(entrySchema).max(3000) }).strict(),
  link: z.object({ id, row_version: row, anchor_id: id.optional(), ...period, paper_started_at: at, paper_completed_at: at, reason: reason.optional() }).strict(),
  assign: z.object({ id, row_version: row, user_id: id, due_at: at.optional() }).strict(),
  discrepancy: z.object({ id, row_version: row, on: z.boolean(), note }).strict(),
  attach: z.object({ id, path: z.string().max(130), file_name: z.string().max(160), mime_type: z.enum(["application/pdf", "image/jpeg", "image/png", "image/webp"]), size_bytes: z.number().int().positive().max(10485760) }).strict(),
  amend: z.object({ id, row_version: row, reason: text(500, 10) }).strict(), cancel: z.object({ id, row_version: row, reason }).strict(), hold: z.object({ id, row_version: row, reason }).strict(),
  verify: decision, approve: decision,
  print: z.object({ id, destination_id: id, copies: z.number().int().min(1).max(5).optional(), reason: reason.optional() }).strict(),
  print_state: z.object({ id, state: z.enum(["opened", "confirmed", "failed", "queued", "cancelled"]), note: note.optional() }).strict(),
  favourite: z.object({ code, on: z.boolean() }).strict(),
  override_request: z.object({ gate: z.string().max(40), anchor_id: id, reason: text(500, 10) }).strict(), override_decide: z.object({ id, accept: z.boolean(), note }).strict(),
  template_draft: z.object({ code, note, spec: z.record(z.string(), z.unknown()) }).strict(), template_submit: z.object({ id }).strict(),
  template_approve: z.object({ id, note, competent_name: text(120, 3).optional(), competent_qualification: text(200, 3).optional(), competent_on: day.optional() }).strict(),
  template_return: z.object({ id, note }).strict(), template_retire: z.object({ id, note }).strict(), template_copy: z.object({ id, note: note.optional() }).strict(), template_bulk_approve: z.object({ department: z.string().max(4), note }).strict(),
  type_set: z.object({ code, active: z.boolean().optional(), copies: z.number().int().min(1).max(5).optional() }).strict(),
  trigger_set: z.object({ id, enabled: z.boolean().optional(), notify_roles: roles.optional(), due_minutes: z.number().int().min(5).max(43200).nullable().optional() }).strict(),
  gate_set: z.object({ gate: z.string().max(40), code, enabled: z.boolean() }).strict(),
  destination_save: z.object({ id: id.optional(), name: text(80, 2).optional(), department: z.string().max(4).optional(), kind: z.enum(["office", "label"]).optional(), paper: text(40).optional(), location: z.string().trim().max(120).optional(), active: z.boolean().optional() }).strict(),
  schedule_save: z.object({ id: id.optional(), code: code.optional(), cadence: z.enum(["shift_end", "daily", "weekly", "monthly", "quarterly", "annual", "custom"]).optional(), every_days: z.number().int().min(2).max(366).optional(), recipient_roles: roles.optional(), active: z.boolean().optional(), next_run_on: day.optional(), run_now: z.boolean().optional() }).strict(),
  retry: z.object({ id }).strict(), dismiss: z.object({ id }).strict(),
  tolerance_propose: z.object({ stage: z.enum(["foundry", "billet", "extrusion", "ageing", "secondary", "packing", "fg", "dispatch"]), percent: z.number().min(0).max(20), effective_from: day, basis: text(500, 10) }).strict(),
  tolerance_sign: z.object({ id, as: z.enum(["technical", "management", "retire"]) }).strict(),
  standard_set: z.object({ metric: text(120, 3), applies_to: text(120, 2), standing: z.enum(["provisional", "proposed", "validated"]), value: z.number(), unit: text(30), effective_from: day, evidence: text(500, 10) }).strict(),
  standard_approve: z.object({ id }).strict()
} as const;
export type DocumentCommand = keyof typeof commandSchemas;
export type DocumentResult = { success: true; data: Record<string, unknown> } | { success: false; error: string; code?: string };

/** Search and filter values that a list page may pass on; anything else in the address bar is ignored. */
export const listParams = z.object({
  q: z.string().max(80).optional(), page: z.coerce.number().int().min(1).max(10000).catch(1), department: z.string().regex(/^[A-Z]{2,3}$/).optional().catch(undefined), class: z.enum(DOC_CLASSES).optional().catch(undefined),
  show: z.string().regex(/^[a-z]{2,20}$/).optional().catch(undefined), state: z.string().regex(/^[a-z_]{2,30}$/).optional().catch(undefined), sort: z.string().regex(/^-?[a-z]{2,20}$/).optional().catch(undefined), code: code.optional().catch(undefined),
  from: day.optional().catch(undefined), to: day.optional().catch(undefined), safety: z.enum(["true", "false"]).optional().catch(undefined)
});
export type ListParams = z.infer<typeof listParams>;
export function readListParams(raw: Record<string, string | string[] | undefined>): ListParams {
  return listParams.parse(Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === "string" && v !== "")));
}
