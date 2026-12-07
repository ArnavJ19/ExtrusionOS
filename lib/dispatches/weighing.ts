import { z } from "zod";

export const DOCUMENT_WEIGH_ROLES = ["owner", "admin", "factory_manager", "inventory_manager", "dispatch_manager", "dispatch", "accounts"];
export const DOCUMENT_WEIGH_APPROVERS = DOCUMENT_WEIGH_ROLES.slice(0, 5);

export const documentWeighingSchema = z.union([
  z.object({ state: z.literal("missing") }),
  z.object({
    state: z.enum(["open", "paired", "finalized"]),
    session_id: z.string().guid(),
    session_number: z.string(),
    vehicle: z.string(),
    net_kg: z.number().nullable(),
    expected_kg: z.number().nullable(),
    difference_kg: z.number().nullable(),
    tolerance_kg: z.number(),
    manual: z.boolean(),
    approved: z.boolean(),
    version: z.string(),
  }),
]);
export type DocumentWeighing = z.infer<typeof documentWeighingSchema>;
