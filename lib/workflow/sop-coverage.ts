import { z } from "zod";

// Phase 4 §13.1: department coverage of operating procedures (migration 20261213800000).
export const COVERAGE_STATUS_LABEL: Record<string, string> = {
  covered: "Covered: released instructions and execution rules",
  instructions_only: "Instructions released, no execution rules",
  draft: "Draft only",
  missing: "No procedure"
};
export const coverageCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("coverage.list") }).strict(),
  z.object({ command: z.literal("area.set"), procedure_id: z.string().guid(), area: z.string().regex(/^[a-z_]{2,40}$/).nullable() }).strict()
]);
export const coverageSchema = z.object({
  can_manage: z.boolean(),
  areas: z.array(z.object({
    code: z.string(), label: z.string(), status: z.enum(["covered", "instructions_only", "draft", "missing"]),
    procedures: z.array(z.object({ id: z.string(), title: z.string(), owner_name: z.string().nullable(), released: z.boolean(), execution_plan: z.boolean(), review_overdue: z.boolean().nullable() }))
  })),
  unassigned: z.array(z.object({ id: z.string(), title: z.string() }))
});
export type Coverage = z.infer<typeof coverageSchema>;
