import { z } from "zod";

export const alloyElementSchema = z.object({
  element: z.string().trim().regex(/^([A-Z][a-z]?|OthersTotal)$/, "Use an element symbol such as Si or Mg"),
  min: z.number().finite().min(0).max(100),
  max: z.number().finite().min(0).max(100)
}).refine(value => value.min <= value.max, { message: "Minimum must not exceed maximum", path: ["max"] });

export const alloySpecDraftSchema = z.object({
  alloy: z.string().trim().min(2).max(80).transform(value => value.toUpperCase()),
  source_reference: z.string().trim().min(10).max(1000),
  elements: z.array(alloyElementSchema).min(1).max(64)
}).superRefine((value, ctx) => {
  const names = value.elements.map(row => row.element);
  if (new Set(names).size !== names.length) ctx.addIssue({ code: "custom", path: ["elements"], message: "Each element must appear once" });
  if (value.elements.reduce((sum, row) => sum + row.min, 0) > 100) ctx.addIssue({ code: "custom", path: ["elements"], message: "Minimum percentages cannot total more than 100" });
});

export const alloyLimitsSchema = z.record(z.string().regex(/^([A-Z][a-z]?|OthersTotal)$/),
  z.object({ min: z.number().finite().min(0).max(100), max: z.number().finite().min(0).max(100) }).refine(range => range.min <= range.max))
  .refine(limits => Object.keys(limits).length > 0 && Object.keys(limits).length <= 64 && Object.values(limits).reduce((sum, range) => sum + range.min, 0) <= 100);
export const approvedAlloySpecSchema = z.object({
  id: z.string(), alloy: z.string(), revision: z.number().int().positive(), source_reference: z.string(),
  limits: alloyLimitsSchema, status: z.literal("approved"), approved_by: z.string(), approved_at: z.string()
});
export type ApprovedAlloySpecification = z.infer<typeof approvedAlloySpecSchema>;

export function evaluateAlloyChemistry(limits: ApprovedAlloySpecification["limits"], readings: Record<string, number>) {
  const values = Object.values(readings);
  if (!values.length || values.some(value => !Number.isFinite(value) || value < 0 || value > 100)
    || values.reduce((sum, value) => sum + value, 0) <= 0 || values.reduce((sum, value) => sum + value, 0) > 100) {
    return { result: "invalid" as const, problems: ["Readings must be percentages with a total above zero and at most 100"] };
  }
  const problems: string[] = [];
  for (const [element, range] of Object.entries(limits)) {
    if (!Object.hasOwn(readings, element)) problems.push(`Missing reading: ${element}`);
    else if (readings[element] < range.min || readings[element] > range.max) problems.push(`${element}: outside ${range.min} to ${range.max}%`);
  }
  for (const element of Object.keys(readings)) if (!Object.hasOwn(limits, element)) problems.push(`No approved limit: ${element}`);
  return { result: problems.length ? "fail" as const : "pass" as const, problems };
}
