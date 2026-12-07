import { z } from "zod";
const uuid = z.string().guid();
export const masterEntitySchema = z.enum(["customers", "vendors", "aluminium_profiles"]);
const page = z.number().int().min(1).max(10000).default(1);
export const masterCleanupSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("duplicates.list"), entity_type: masterEntitySchema, search: z.string().max(80).default(""), page }).strict(),
  z.object({ command: z.literal("masters.list"), entity_type: masterEntitySchema, search: z.string().max(80).default(""), page }).strict(),
  z.object({ command: z.literal("reviews.list"), page }).strict(),
  z.object({ command: z.literal("review.preview"), entity_type: masterEntitySchema, source_id: uuid, target_id: uuid }).strict(),
  z.object({ command: z.literal("review.propose"), entity_type: masterEntitySchema, source_id: uuid, target_id: uuid, id: uuid, fingerprint: z.string().regex(/^[a-f0-9]{32}$/), reason: z.string().trim().min(8).max(1000) }).strict(),
  z.object({ command: z.literal("review.approve"), entity_type: masterEntitySchema, id: uuid }).strict(),
]);
export type MasterCleanupInput = z.input<typeof masterCleanupSchema>;
export const masterComparisonSchema = z.object({
  kind: z.literal("preview"), source: z.record(z.string(), z.unknown()), target: z.record(z.string(), z.unknown()),
  fingerprint: z.string().regex(/^[a-f0-9]{32}$/), history_policy: z.string(), dependencies: z.record(z.string(), z.number().nonnegative()).optional()
});
const identityPair = z.object({ source_id: uuid, target_id: uuid, source_name: z.string(), target_name: z.string() });
export const masterDuplicatesSchema = identityPair.extend({ match_basis: z.string().optional() });
export const consolidationReviewSchema = identityPair.extend({
  id: uuid, entity_type: masterEntitySchema, reason: z.string(), status: z.enum(["proposed", "consolidated"]),
  proposed_by: uuid, reviewed_by: uuid.nullable()
});
export const masterCleanupResult = z.discriminatedUnion("kind", [
  masterComparisonSchema,
  z.object({ kind: z.literal("saved"), id: uuid }),
  z.object({ kind: z.literal("masters"), items: z.array(z.object({ id: uuid, name: z.string() })).max(10) }),
  z.object({ kind: z.literal("reviews"), items: z.array(consolidationReviewSchema).max(10) }),
  z.object({ kind: z.literal("duplicates"), items: z.array(masterDuplicatesSchema).max(10), has_more: z.boolean().optional() })
]);
export type MasterComparison = z.infer<typeof masterComparisonSchema>;
export type MasterDuplicate = z.infer<typeof masterDuplicatesSchema>;
export type ConsolidationReview = z.infer<typeof consolidationReviewSchema>;
